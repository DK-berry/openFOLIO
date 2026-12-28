import { outputContext } from "@/i18n/server/request";
import { artifactRecord, createArtifact, csvCell } from "./artifact-records";
import { tableById, exportArtifact } from "../research/work/artifacts";
import { revision } from "../research/work/evidence";
import { hash } from "../research/work/store";
export { createArtifact, csvCell };
import { z } from "zod";
import type { ResearchArtifact } from "@/shared/steward-v7";
import type { Repository } from "../db";
import { writePaperNote, mainNote } from "../db/note-write";
import { libraryEndpoint, body, getId, type Context, InvalidInput } from "../v7-http";

export type ToolSource = { paperId: string; page?: number; version?: string };

// These tools have distinct output schemas. Capture the complete ordered
// source set before applying the twenty-row display limit.
export function toolSources(repo: Repository, name: string, data: unknown): ToolSource[] {
  const value = z.record(z.string(), z.unknown()).safeParse(data).data;
  const rows =
    name === "compare_papers"
      ? value?.items
      : name === "extract_research_matrix"
        ? value?.paperIds
        : name === "run_evidence_synthesis"
          ? value?.citations
          : undefined;
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  return rows.flatMap((raw) => {
    const row = z
      .object({
        id: z.string().optional(),
        paperId: z.string().optional(),
        page: z.int().positive().nullish(),
      })
      .safeParse(raw).data;
    const paperId =
      name === "compare_papers"
        ? row?.id
        : name === "extract_research_matrix" && typeof raw === "string"
          ? raw
          : row?.paperId;
    if (!paperId) return [];
    const paper = repo.getPaper(paperId);
    if (!paper) return [];
    const page =
      name === "run_evidence_synthesis" &&
      row?.page &&
      paper.pdfStatus === "ready" &&
      typeof paper.metadata.pdfSha256 === "string" &&
      typeof paper.metadata.pageCount === "number" &&
      row.page <= paper.metadata.pageCount
        ? row.page
        : undefined;
    const key = JSON.stringify([paperId, page]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ paperId, page, version: page ? String(paper.metadata.pdfSha256) : undefined }];
  });
}

async function project(repo: Repository, id: string, r?: Request) {
  const record = artifactRecord(repo, id);
  if (!record) return;
  const { item } = record;
  const output = outputContext(r);
  const storedRevision = repo.client
    .prepare("SELECT revision FROM research_artifacts WHERE id=?")
    .pluck()
    .get(id) as number | undefined;
  if (!record.table) {
    const paperRevisions = [...new Set(item.paperIds)]
      .sort()
      .map((paperId) => [paperId, revision(repo.getPaper(paperId))]);
    const fingerprint = hash([
      "artifact-v1",
      item.id,
      storedRevision ?? 0,
      item.title,
      item.markdown,
      paperRevisions,
    ]);
    return { item, fingerprint };
  }
  const guards: Array<() => void> = [];
  const table = await tableById(repo, id, output, (check) => guards.push(check));
  if (!table || table.legacyMarkdownOnly || !guards.length)
    throw new InvalidInput("证据表已失效", undefined, 409);
  const en = output.locale === "en-US";
  item.markdown = table.markdown ?? "";
  item.summary = en
    ? `Checked ${table.rows.length} papers, ${table.gapCount} evidence gaps`
    : "已核对 " + table.rows.length + " 篇文献，" + table.gapCount + " 个证据缺口";
  const paperRevisions = [...new Set([...item.paperIds, ...table.rows.map((row) => row.paperId)])]
    .sort()
    .map((paperId) => [paperId, revision(repo.getPaper(paperId))]);
  const fingerprint = hash([
    "artifact-table-v1",
    item.id,
    storedRevision ?? 0,
    table.edition,
    item.title,
    item.markdown,
    table.sources.map((s) => [s.ordinal, s.paperId, s.status, s.page ?? null, s.quote ?? null]),
    paperRevisions,
  ]);
  guards[0]();
  return { item, table, check: guards[0], fingerprint };
}
export async function artifactById(repo: Repository, id: string, r?: Request) {
  return (await project(repo, id, r))?.item;
}
export const list = (r: Request) =>
  libraryEndpoint(r, async (repo) => {
    const ids = repo.client
      .prepare("SELECT id FROM research_artifacts ORDER BY pinned DESC,created_at DESC,id")
      .pluck()
      .all() as string[];
    const items: ResearchArtifact[] = [],
      guards: Array<() => void> = [];
    for (const id of ids) {
      const view = await project(repo, id, r);
      if (!view) continue;
      items.push(view.item);
      if (view.check) guards.push(view.check);
    }
    for (const check of guards) check();
    return { items };
  });
export const get = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const view = await project(repo, await getId(c), r);
    if (!view) return;
    const etag = `"${view.fingerprint}"`;
    const headers = {
      "Cache-Control": "no-store",
      ETag: etag,
      "X-OpenFOLIO-Artifact-Fingerprint": view.fingerprint,
    };
    const ifMatch = r.headers.get("if-match")?.trim();
    if (ifMatch && ifMatch !== "*" && ifMatch !== etag && ifMatch !== view.fingerprint) {
      return Response.json(
        {
          error: {
            code: "CONFLICT",
            message: "来源已更改，请刷新并核对当前内容后重试",
          },
        },
        {
          status: 412,
          headers: { ...headers, "X-OpenFOLIO-Reason": "SOURCE_CHANGED" },
        },
      );
    }
    return Response.json(view.item, { status: 200, headers });
  });
export const patch = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const id = await getId(c),
      v = await body(
        r,
        z.strictObject({
          title: z.string().trim().min(1).max(200).optional(),
          pinned: z.boolean().optional(),
        }),
      );
    const old = artifactRecord(repo, id)?.item;
    if (!old) return;
    repo.client
      .prepare(
        "UPDATE research_artifacts SET pinned=?,title=?,revision=revision+1,updated_at=? WHERE id=?",
      )
      .run(Number(v.pinned ?? old.pinned), v.title ?? old.title, new Date().toISOString(), id);
    return artifactById(repo, id, r);
  });
export const remove = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const id = await getId(c);
    if (repo.client.prepare("DELETE FROM research_artifacts WHERE id=?").run(id).changes)
      return { ok: true };
  });
export const download = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const output = outputContext(r);
    const view = await project(repo, await getId(c), r);
    if (!view) return;
    const { item, table } = view;
    const format = z.enum(["md", "csv"]).parse(new URL(r.url).searchParams.get("format") ?? "md");
    const rows = item.markdown
      .split("\n")
      .filter((line) => line.startsWith("|") && !/^\|[\s|:\-]+\|$/.test(line))
      .map((line) =>
        line
          .slice(1, -1)
          .split(/(?<!\\)\|/)
          .map((v) => v.trim().replaceAll("\\|", "|")),
      );
    const csv = rows.length
      ? rows
      : [
          output.locale === "en-US"
            ? ["Title", "Summary", "Body", "Paper IDs"]
            : ["标题", "摘要", "正文", "文献编号"],
          [item.title, item.summary, item.markdown, item.paperIds.join(" ")],
        ];
    return new Response(
      table
        ? exportArtifact(table, format === "md" ? "markdown" : "csv", output)
        : format === "md"
          ? "# " + item.title + "\n\n" + item.markdown + "\n"
          : "\uFEFF" + csv.map((row) => row.map(csvCell).join(",")).join("\r\n"),
      {
        headers: {
          "Content-Language": output.locale,
          "Content-Type": (format === "md" ? "text/markdown" : "text/csv") + "; charset=utf-8",
          "Content-Disposition": 'attachment; filename="research-artifact.' + format + '"',
          "Cache-Control": "no-store",
        },
      },
    );
  });
export const saveNote = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const id = await getId(c),
      { paperId, expectedRevision } = await body(
        r,
        z.strictObject({
          paperId: z.string().max(128),
          expectedRevision: z.int().nonnegative().optional(),
        }),
      );
    const db = repo.client;
    const revision = () =>
      db.prepare("SELECT revision FROM research_artifacts WHERE id=?").pluck().get(id);
    const seen = revision();
    const noteRevision = mainNote(repo.db, paperId)?.revision ?? 0;
    const view = await project(repo, id, r);
    if (!view) return;
    const { item, table } = view;
    function check() {
      view?.check?.();
      // Saving a note is not the work item's delivery decision. A table
      // with gaps must still be the edition released by its owning item.
      if (
        table?.gapCount &&
        !db
          .prepare("SELECT 1 FROM work_items WHERE id=? AND artifact_id=? AND state='delivered'")
          .get(table.seriesId, id)
      )
        throw new InvalidInput("请先确认交付缺口", undefined, 409);
    }
    // Do not copy a partially withdrawn result into a permanent note.
    if (table?.rows.some((row) => Object.values(row.cells).some((c) => c.status === "stale")))
      throw new InvalidInput("来源已更改，请重新核对", undefined, 409);
    return db
      .transaction(() => {
        if (!repo.getPaper(paperId)) return;
        if (seen !== revision()) throw new InvalidInput("交付物已变更", undefined, 409);
        check();
        const receipt = id + ":" + paperId;
        const saved = db
          .prepare("SELECT note_id AS noteId FROM artifact_note_receipts WHERE id=?")
          .get(receipt);
        if (saved) return { ok: true, ...saved };
        const current = mainNote(repo.db, paperId);
        const markdown = [current?.markdown, "## " + item.title, item.markdown]
          .filter(Boolean)
          .join("\n\n");
        if (markdown.length > 200000) throw new InvalidInput("笔记长度超限");
        const result = writePaperNote(
          repo,
          paperId,
          { markdown, expectedRevision: expectedRevision ?? noteRevision },
          "main",
        );
        if (result.kind !== "written") throw new InvalidInput("笔记已变更", undefined, 409);
        db.prepare("INSERT INTO artifact_note_receipts VALUES(?,?,?,?)").run(
          receipt,
          id,
          paperId,
          result.note.id,
        );
        check();
        return { ok: true, noteId: result.note.id };
      })
      .immediate();
  });
