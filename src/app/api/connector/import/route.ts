import { incompatible } from "@/shared/identifiers";
import { radarEvidence } from "@/server/papers/radar-evidence";
import { InvalidInput, multipartBody, parse } from "@/server/http";
import { httpUrl, paperImportInput } from "@/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { repository } from "@/server/db";
import { papers, radarItems } from "@/server/db/schema";
import type { PaperInput } from "@/shared";
import {
  computeUniqueKey,
  extractArxivId,
  normalizeDoi,
} from "@/server/connectors/dedupe";
import {
  importPaperPdf,
  MAX_PDF_BYTES,
  PdfTooLarge,
  PdfConflict,
  sha256Hex,
  storeAndParsePaperPdf,
} from "@/server/pipeline/pdf";
import { connectorHeaders, connectorOptions, rejectedOrigin } from "../cors";

const maxMultipartBytes = MAX_PDF_BYTES + 256 * 1024;
const metadataSchema = z.object({
  paperId: z.string().trim().min(1).max(128).optional(),
  doi: z.string().trim().max(1024).transform((value, ctx) => {
    const doi = normalizeDoi(value);
    if (value && !doi) {
      ctx.addIssue({ code: "custom", message: "DOI 无效" });
      return z.NEVER;
    }
    return doi;
  }),
  title: z.string().trim().max(2048).optional(),
  sourceUrl: z.union([httpUrl, z.literal("")]).transform((value, ctx) => {
    if (!value) return undefined;
    const url = new URL(value);
    if (url.username || url.password) {
      ctx.addIssue({ code: "custom", message: "原文网址无效" });
      return z.NEVER;
    }
    return url.href;
  }),
});

function normalizeTitle(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

export function OPTIONS(request: Request) {
  return connectorOptions(request, "POST");
}

export async function POST(request: Request) {
  const { allowed, headers } = connectorHeaders(request, "POST");
  if (!allowed) return rejectedOrigin(headers);
  const fail = (status: number, message: string) =>
    Response.json({ ok: false, message }, { status, headers });

  const contentType = request.headers.get("content-type");
  if (
    !request.body ||
    contentType?.split(";")[0]?.trim() !== "multipart/form-data"
  ) {
    return fail(400, "请上传 PDF 文件");
  }

  try {
    const form = await multipartBody(request, maxMultipartBytes);
    const file = form.get("file");
    if (!(file instanceof File) || !file.size)
      return fail(400, "请上传 PDF 文件");
    if (file.size > MAX_PDF_BYTES) throw new PdfTooLarge();
    const metadata = metadataSchema.safeParse({
      paperId: form.get("paperId") ?? undefined,
      doi: form.get("doi") ?? "",
      title: form.get("title") ?? undefined,
      sourceUrl: form.get("sourceUrl") ?? "",
    });
    if (!metadata.success) return fail(400, "论文信息无效");
    const { paperId, doi, title, sourceUrl } = metadata.data;
    const bytes = Buffer.from(await file.arrayBuffer());
    const repo = repository();
    let existing = paperId ? repo.getPaper(paperId) : undefined;
    let matched = existing ? "paperId" : "created";
    const saved = existing
      ? []
      : repo.db
          .select({
            id: papers.id,
            doi: papers.doi,
            arxivId: papers.arxivId,
            title: papers.title,
            uniqueKey: papers.uniqueKey,
            radarItemId: papers.radarItemId,
          })
          .from(papers)
          .all();

    if (!existing && doi) {
      const matches = saved.filter((paper) => normalizeDoi(paper.doi) === doi);
      if (matches.length > 1)
        return fail(409, "有多篇论文使用此 DOI，请指定要添加的论文");
      if (matches[0]) {
        existing = repo.getPaper(matches[0].id);
        matched = "doi";
      }
    }

    const radarMatches =
      !existing && doi
        ? repo.db
            .select()
            .from(radarItems)
            .all()
            .filter((item) => normalizeDoi(item.doi) === doi)
        : [];
    if (radarMatches.length > 1) return fail(409, "雷达中有多篇论文使用此 DOI");
    const radar = radarMatches[0];
    if (radar) {
      const linked = saved.find((paper) => paper.radarItemId === radar.id);
      const keyCollision = saved.find(
        (paper) => paper.uniqueKey === radar.uniqueKey,
      );
      if (keyCollision && keyCollision.id !== linked?.id) {
        return fail(409, "雷达论文与已有记录冲突，请指定要添加的论文");
      }
      if (linked) existing = repo.getPaper(linked.id);
      matched = "radar";
    }

    if (!existing && !radar && title && !doi && !extractArxivId(sourceUrl)) {
      const normalized = normalizeTitle(title);
      const matches = saved.filter(
        (paper) => normalizeTitle(paper.title) === normalized,
      );
      const only = matches.length === 1 ? matches[0] : undefined;
      if (only && !only.doi && !only.arxivId) {
        existing = repo.getPaper(only.id);
        matched = "title";
      }
    }

    const newTitle =
      title ||
      file.name
        .replace(/\.pdf$/i, "")
        .trim()
        .slice(0, 2048) ||
      "未命名论文";
    const arxivId = extractArxivId(doi) ?? extractArxivId(sourceUrl);
    if ((existing && incompatible(existing, { doi, arxivId })) || (radar && incompatible(radar, { doi, arxivId })))
      return fail(409, "标识与已有论文冲突，请核对版本");
    const candidate: PaperInput & { radarItemId?: string } = radar
      ? {
          uniqueKey: radar.uniqueKey,
          radarItemId: radar.id,
          directionIds: radar.matchedDirectionIds,
          title: radar.title,
          authors: radar.authors,
          abstract: radar.abstract,
          publishedAt: radar.publishedAt,
          doi: doi ?? null,
          arxivId: radar.arxivId,
          externalUrl: radar.externalUrl,
          oaPdfUrl: radar.oaPdfUrl,
          citationCount: radar.citationCount,
          metadata: { publicationEvidence: radarEvidence(repo.db, radar.id) },
        }
      : {
          // Exact title matching above is intentionally stricter than the library's
          // deduplication key. Keep distinct files separate when titles are ambiguous.
          uniqueKey: doi
            ? computeUniqueKey({ doi })
            : `title:connector-${sha256Hex(Buffer.from(JSON.stringify([normalizeTitle(newTitle), sourceUrl, sha256Hex(bytes)])))}`,
          title: newTitle,
          authors: [],
          abstract: null,
          publishedAt: null,
          doi: doi ?? null,
          arxivId: arxivId ?? null,
          externalUrl:
            sourceUrl ??
            (doi
              ? `https://doi.org/${doi}`
              : `https://folio.local/papers/${encodeURIComponent(file.name)}`),
          oaPdfUrl: null,
          citationCount: null,
          metadata: { source: "connector", originalFileName: file.name },
        };
    if (
      !existing &&
      doi &&
      !radar &&
      saved.some((paper) => paper.uniqueKey === candidate.uniqueKey)
    ) {
      return fail(409, "DOI 与已有记录冲突，请指定要添加的论文");
    }
    const { radarItemId, ...draft } = candidate;
    const validated = parse(paperImportInput, draft);
    const radarId = radarItemId ?? (matched === "doi" ? existing?.radarItemId ?? undefined : undefined);
    const result = existing
      ? await storeAndParsePaperPdf(repo, existing.id, bytes, {
          radarId,
          expectedDoi: doi,
          preservePdf: true,
          verifyDownload: matched !== "paperId" && existing.pdfPath ? "connector" : undefined,
        })
      : await importPaperPdf(repo, { ...validated, ...(radarItemId && { radarItemId }) },
          new Blob([bytes]).stream(), { radarId, verifyExisting: true });

    const readerUrl = `/reader/${encodeURIComponent(result.paper.id)}`;
    for (const path of ["/library", "/triage", "/settings", readerUrl])
      revalidatePath(path);
    return Response.json(
      {
        ok: true,
        matched:
          !existing && !radar && !result.created
            ? "file"
            : matched,
        paperId: result.paper.id,
        title: result.paper.title,
        pagesCount: result.parsed.pageCount,
        readerUrl,
      },
      { headers },
    );
  } catch (error) {
    if (error instanceof PdfConflict) return fail(409, error.message);
    if (error instanceof InvalidInput) return fail(error.status, error.message);
    if (error instanceof PdfTooLarge) return fail(413, error.message);
    if (
      error instanceof Error &&
      /已更新或移除|SQLITE_CONSTRAINT/.test(String(error.cause ?? error))
    ) {
      return fail(409, "论文记录已更新，请重试");
    }
    return fail(400, "无法读取 PDF，请检查文件是否完整");
  }
}
