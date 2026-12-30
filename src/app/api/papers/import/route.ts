import { checkBrowserLibrary } from "@/server/library-session";
import { cleanAcademicTitle, cleanAcademicAbstract } from "@/shared/abstract-structure";
import { deletePaper } from "@/server/db/delete-paper";
import { resolvePaper } from "@/server/papers/identity";
import { lookupDoiMetadata } from "@/server/papers/crossref-lookup";
import { offerChanges } from "@/server/papers/review";
import { arxivRelation, type Evidence } from "@/shared/publication-status";
import { z } from "zod";
import { body, failure, InvalidInput, multipartBody, parse, respond } from "@/server/http";
import { repository } from "@/server/db";
import { PdfInspectionError } from "@/server/pipeline/pdf-worker";

import {
  computeUniqueKey,
  extractArxivId,
  normalizeArxivId,
  normalizeDoi,
} from "@/server/connectors/dedupe";
import {
  importPaperPdf,
  MAX_PDF_BYTES,
  PdfTooLarge,
  PdfConflict,
} from "@/server/pipeline/pdf";
import { httpUrl, id as idSchema, paperImportInput, year } from "@/shared";
import { storedPaper } from "@/server/db/publication-links";

const jsonImportSchema = z
  .strictObject({
    identifier: z.string().trim().min(1).max(2048).optional(),
    title: z.string().trim().min(1).max(4096).optional(),
    authors: z.array(z.string().trim().min(1).max(256)).max(100).optional(),
    abstract: z.string().trim().max(20000).optional(),
    doi: z.string().trim().min(1).max(512).optional(),
    arxivId: z.string().trim().min(1).max(128).optional(),
    externalUrl: httpUrl.optional(),
    oaPdfUrl: httpUrl.optional(),
    publishedAt: z
      .union([z.iso.date(), z.iso.datetime({ offset: true })])
      .optional(),
    year: year.optional(),
    venueName: z.string().trim().min(1).max(4096).optional(),
    lookupRemote: z.boolean().optional(),
  })
  .refine(
    (v) =>
      Boolean(v.identifier || v.doi || v.arxivId || v.externalUrl || v.title),
    "请提供 DOI、arXiv ID、链接或论文标题",
  );

const importResponseSchema = z.strictObject({
  paper: storedPaper,
  created: z.boolean(),
  parsedPagesCount: z.int().nonnegative(),
});

type ResolvedMetadata = {
  evidence?: Evidence[];
  title?: string;
  authors?: string[];
  abstract?: string | null;
  publishedAt?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  externalUrl?: string;
  oaPdfUrl?: string | null;
  citationCount?: number | null;
};

function looksLikeDoi(raw: string): boolean {
  const norm = normalizeDoi(raw);
  return Boolean(norm && /^10\.\d{4,9}\/\S+$/i.test(norm));
}

function validHttpUrl(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const parsed = httpUrl.safeParse(trimmed);
  return parsed.success ? parsed.data : undefined;
}

async function lookupArxivMetadata(
  arxivId: string,
): Promise<ResolvedMetadata | null> {
  try {
    const res = await fetch(
      `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`,
      {
        headers: { "User-Agent": "Folio/1.0" },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!res.ok) return null;
    const xml = await res.text();
    const entryMatch = /<entry>([\s\S]*?)<\/entry>/i.exec(xml);
    if (!entryMatch?.[1]) return null;
    const entry = entryMatch[1];
    if (extractArxivId(/<id>([^<]+)<\/id>/i.exec(entry)?.[1]) !== arxivId) return null;
    const journalDoi = normalizeDoi(/<arxiv:doi[^>]*>([^<]+)<\/arxiv:doi>/i.exec(entry)?.[1]);
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(entry);
    const summaryMatch = /<summary[^>]*>([\s\S]*?)<\/summary>/i.exec(entry);
    const publishedMatch = /<published[^>]*>(\d{4}-\d{2}-\d{2})/i.exec(entry);
    const authors = [...entry.matchAll(/<name[^>]*>([\s\S]*?)<\/name>/gi)]
      .map((m) => cleanAcademicTitle(m[1] ?? ""))
      .filter(Boolean);
    const title = titleMatch?.[1] ? cleanAcademicTitle(titleMatch[1]) : undefined;
    if (!title) return null;
    return {
      title,
      evidence: journalDoi ? [arxivRelation(arxivId, journalDoi)] : [],
      authors,
      abstract: summaryMatch?.[1] ? cleanAcademicAbstract(summaryMatch[1]) : null,
      publishedAt: publishedMatch?.[1] ?? null,
      arxivId,
      externalUrl: `https://arxiv.org/abs/${arxivId}`,
      oaPdfUrl: `https://arxiv.org/pdf/${arxivId}.pdf`,
    };
  } catch {
    return null;
  }
}

function parseAuthorsField(raw: string | null): string[] {
  if (!raw?.trim()) return [];
  return raw
    .split(/[,，;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function titleFromFilename(fileName: string): string {
  return (
    fileName
      .replace(/\.pdf$/i, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "未命名本地论文"
  );
}

export async function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  const repo = repository();
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim();

  try {
    if (contentType === "multipart/form-data") {
      // Bound multipart framing and metadata as well as the PDF part.
      const form = await multipartBody(request, MAX_PDF_BYTES + 256 * 1024);
      const fileEntry = form.get("file");
      if (!(fileEntry instanceof File)) {
        return failure(400, "INVALID_INPUT", "请上传 PDF 文件");
      }
      if (fileEntry.size > MAX_PDF_BYTES) throw new PdfTooLarge();

      const rawTitle = String(form.get("title") ?? "").trim();
      const title = rawTitle || titleFromFilename(fileEntry.name);
      const authors = parseAuthorsField(
        typeof form.get("authors") === "string"
          ? String(form.get("authors"))
          : null,
      );
      const doi = normalizeDoi(
        typeof form.get("doi") === "string" ? String(form.get("doi")) : null,
      );
      const arxivId =
        normalizeArxivId(
          typeof form.get("arxivId") === "string"
            ? String(form.get("arxivId"))
            : null,
        ) ?? extractArxivId(doi);
      if ((form.get("doi") && !doi) || (form.get("arxivId") && !normalizeArxivId(String(form.get("arxivId")))))
        throw new InvalidInput("DOI 或 arXiv ID 无效");
      const externalUrl =
        validHttpUrl(
          typeof form.get("externalUrl") === "string"
            ? String(form.get("externalUrl"))
            : null,
        ) ??
        (doi
          ? `https://doi.org/${doi}`
          : arxivId
            ? `https://arxiv.org/abs/${arxivId}`
            : `https://folio.local/papers/${encodeURIComponent(fileEntry.name)}`);
      const abstract =
        typeof form.get("abstract") === "string" &&
        String(form.get("abstract")).trim()
          ? String(form.get("abstract")).trim()
          : null;
      const uniqueKey = computeUniqueKey({ doi, arxivId, title });

      const {
        paper: updated,
        parsed,
        created,
      } = await importPaperPdf(
        repo,
        parse(paperImportInput, {
          uniqueKey,
          title: cleanAcademicTitle(title) || title,
          authors,
          abstract: abstract ? cleanAcademicAbstract(abstract) || null : null,
          publishedAt: null,
          doi: doi ?? null,
          arxivId: arxivId ?? null,
          externalUrl,
          oaPdfUrl: arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : null,
          citationCount: null,
          metadata: { source: "upload", originalFileName: fileEntry.name },
        }),
        fileEntry.stream(),
      );

      const existing = !created && repo.getPaper(updated.id);
      return Response.json(
        importResponseSchema.parse({
          paper: !existing ? updated : offerChanges(repo.db, existing, {
            title: rawTitle ? cleanAcademicTitle(rawTitle) : undefined,
            authors,
            abstract: abstract ? cleanAcademicAbstract(abstract) : null,
          }, "导入"),
          created,
          parsedPagesCount: parsed.pageCount,
        }),
        { status: created ? 201 : 200 },
      );
    }

    if (contentType !== "application/json") {
      return failure(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "请使用 JSON 或 multipart/form-data 提交导入请求",
      );
    }

    const input = await body(request, jsonImportSchema);

    let doi = input.doi ? normalizeDoi(input.doi) : undefined;
    let arxivId = input.arxivId
      ? normalizeArxivId(input.arxivId)
      : undefined;
    if ((input.doi && !doi) || (input.arxivId && !arxivId))
      throw new InvalidInput("DOI 或 arXiv ID 无效");
    let externalUrl = input.externalUrl;

    if (input.identifier) {
      const idText = input.identifier.trim();
      const extractedArxiv = extractArxivId(idText);
      if (extractedArxiv) {
        if (arxivId && arxivId !== extractedArxiv) throw new InvalidInput("arXiv 编号冲突");
        arxivId ??= extractedArxiv;
      } else if (looksLikeDoi(idText)) {
        if (doi && doi !== normalizeDoi(idText)) throw new InvalidInput("DOI 冲突");
        doi ??= normalizeDoi(idText);
      } else {
        const parsedUrl = validHttpUrl(idText);
        if (/^(?:doi:|arxiv:|10\.\d+\/|https?:\/\/(?:[a-z]+\.)?doi\.org\/)/i.test(idText))
          throw new InvalidInput("DOI 或 arXiv ID 无效");
        if (parsedUrl && /^https?:\/\/(?:(?:www|export)\.)?arxiv\.org\/(?:abs|pdf|html)\//i.test(parsedUrl))
          throw new InvalidInput("arXiv ID 无效");
        if (parsedUrl) {
          externalUrl ??= parsedUrl;
        } else {
          return failure(
            400,
            "INVALID_INPUT",
            "无法识别该输入，请输入有效的 DOI、arXiv ID 或 HTTP(S) 链接",
          );
        }
      }
    }

    let remote: ResolvedMetadata | null = null;
    const shouldLookup = input.lookupRemote !== false;
    if (shouldLookup && arxivId && !doi) {
      remote = await lookupArxivMetadata(arxivId);
    } else if (shouldLookup && doi) {
      remote = await lookupDoiMetadata(doi);
    }

    const finalDoi = doi ?? remote?.doi ?? (!arxivId ? normalizeDoi(externalUrl) : null) ?? null;
    const finalArxivId = arxivId ?? remote?.arxivId ?? (!finalDoi ? extractArxivId(externalUrl) : null) ?? null;
    const finalExternalUrl =
      externalUrl ??
      remote?.externalUrl ??
      (finalDoi
        ? `https://doi.org/${finalDoi}`
        : finalArxivId
          ? `https://arxiv.org/abs/${finalArxivId}`
          : undefined);

    if (!finalExternalUrl) {
      return failure(
        400,
        "INVALID_INPUT",
        "缺少有效的原文链接，请补充链接、DOI 或 arXiv ID",
      );
    }

    const finalTitle =
      input.title ??
      remote?.title ??
      (finalArxivId
        ? `arXiv:${finalArxivId}`
        : finalDoi
          ? `DOI:${finalDoi}`
          : finalExternalUrl);

    const finalAuthors = input.authors?.length
      ? input.authors
      : (remote?.authors ?? []);
    const finalAbstract = input.abstract ?? remote?.abstract ?? null;
    const finalPublishedAt = input.publishedAt ?? remote?.publishedAt ?? null;
    const finalOaPdfUrl =
      input.oaPdfUrl ??
      remote?.oaPdfUrl ??
      (finalArxivId ? `https://arxiv.org/pdf/${finalArxivId}.pdf` : null);

    const uniqueKey = computeUniqueKey({
      doi: finalDoi,
      arxivId: finalArxivId,
      title: finalTitle,
    });

    const { paper: existing, key } = resolvePaper(repo.db, {
      uniqueKey, doi: finalDoi, arxivId: finalArxivId, title: finalTitle, externalUrl: finalExternalUrl,
    });
    if (existing) {
      let reviewed = existing;
      if (remote) reviewed = offerChanges(repo.db, existing, remote, finalDoi ? "Crossref" : "arXiv", remote.evidence);
      reviewed = offerChanges(repo.db, reviewed, input, "导入");
      return Response.json(
        importResponseSchema.parse({
          paper: reviewed,
          created: false,
          parsedPagesCount:
            typeof existing.metadata.pageCount === "number"
              ? existing.metadata.pageCount
              : 0,
        }),
        { status: 200 },
      );
    }

    const inserted = repo.addPaper(parse(paperImportInput, {
      uniqueKey: key,
      title: cleanAcademicTitle(finalTitle) || finalTitle,
      authors: finalAuthors,
      abstract: finalAbstract ? cleanAcademicAbstract(finalAbstract) || null : null,
      publishedAt: finalPublishedAt ?? (input.year ? `${input.year}-01-01` : null),
      doi: finalDoi,
      arxivId: finalArxivId,
      externalUrl: finalExternalUrl,
      oaPdfUrl: finalOaPdfUrl,
      citationCount: remote?.citationCount ?? null,
      metadata: {
        source: "manual_import",
        ...(!finalPublishedAt && input.year && { publicationYear: input.year }),
        ...(input.venueName && { venueName: input.venueName }),
        ...(remote?.evidence?.length && { publicationEvidence: remote.evidence }),
        importedVia: finalArxivId ? "arxiv" : finalDoi ? "doi" : "url",
      },
    }));

    return Response.json(
      importResponseSchema.parse({
        paper: inserted,
        created: true,
        parsedPagesCount: 0,
      }),
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof PdfConflict) return failure(409, "CONFLICT", error.message);
    if (error instanceof PdfTooLarge)
      return failure(413, "INVALID_INPUT", error.message);
    if (error instanceof PdfInspectionError)
      return failure(400, "INVALID_INPUT", error.message);
    if (error instanceof InvalidInput)
      return failure(error.status, "INVALID_INPUT", error.message, error.issues);
    return failure(
      400,
      "INVALID_INPUT",
      "导入论文失败，请检查论文信息和 PDF 文件",
    );
  }
}

const deleteQuerySchema = z.strictObject({
  id: idSchema,
});

export async function DELETE(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  let paperId: string;
  try {
    const params = Object.fromEntries(new URL(request.url).searchParams);
    paperId = parse(deleteQuerySchema, params).id;
  } catch {
    return failure(400, "INVALID_INPUT", "缺少有效的论文 ID");
  }

  return respond(storedPaper, (repo) => deletePaper(repo, paperId));
}
