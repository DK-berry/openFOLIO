import { outputContext } from "@/i18n/server/request";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { researchArtifactSchema, type ResearchArtifact } from "@/shared/steward-v7";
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
    return [
      { paperId, page, version: page ? String(paper.metadata.pdfSha256) : undefined },
    ];
  });
}

const select =
  "SELECT id,kind,title,summary,markdown,paper_ids_json AS papers,pinned,created_at AS createdAt FROM research_artifacts";
function parse(row: unknown) {
  const { papers, pinned, ...artifact } = row as ResearchArtifact & { papers: string };
  return researchArtifactSchema.parse({
    ...artifact,
    paperIds: JSON.parse(papers),
    pinned: !!pinned,
  });
}
export function artifactById(repo: Repository, id: string) {
  const row = repo.client.prepare(select + " WHERE id=?").get(id);
  if (row) return parse(row);
}
export function createArtifact(
  repo: Repository,
  data: Pick<ResearchArtifact, "kind" | "title" | "summary" | "markdown" | "paperIds">,
  origin: { runId?: string; callId?: string; automationRunId?: string } = {},
  references?: ToolSource[],
) {
  const db = repo.client;
  const item = researchArtifactSchema.parse({
    ...data,
    paperIds: [...new Set(data.paperIds)],
    id: randomUUID(),
    createdAt: new Date().toISOString(),
  });
  return db.transaction(() => {
    db.prepare(
      `INSERT INTO research_artifacts(id,kind,title,summary,markdown,paper_ids_json,run_id,call_id,automation_run_id,provenance_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      item.id,
      item.kind,
      item.title,
      item.summary,
      item.markdown,
      JSON.stringify(item.paperIds),
      origin.runId ?? null,
      origin.callId ?? null,
      origin.automationRunId ?? null,
      JSON.stringify(origin),
      item.createdAt,
      item.createdAt,
    );
    if (references?.length)
      db.prepare("UPDATE research_artifacts SET structured_json=? WHERE id=?").run(
        JSON.stringify({ references }),
        item.id,
      );
    const source = db.prepare(
      "INSERT INTO research_artifact_sources(artifact_id,ordinal,paper_id,page,revision) VALUES(?,?,?,?,?)",
    );
    const refs: ToolSource[] =
      references ?? item.paperIds.map((paperId) => ({ paperId }));
    refs.forEach(({ paperId, page }, i) =>
      source.run(
        item.id,
        i,
        paperId,
        page ?? null,
        mainNote(repo.db, paperId)?.revision ?? null,
      ),
    );
    return item;
  })();
}
export const list = (r: Request) =>
  libraryEndpoint(r, (repo) => ({
    items: repo.client
      .prepare(select + " ORDER BY pinned DESC,created_at DESC,id")
      .all()
      .map(parse),
  }));
export const get = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => artifactById(repo, await getId(c)));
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
    const old = artifactById(repo, id);
    if (!old) return;
    repo.client
      .prepare(
        "UPDATE research_artifacts SET pinned=?,title=?,revision=revision+1,updated_at=? WHERE id=?",
      )
      .run(
        Number(v.pinned ?? old.pinned),
        v.title ?? old.title,
        new Date().toISOString(),
        id,
      );
    return artifactById(repo, id);
  });
export const remove = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const id = await getId(c);
    if (repo.client.prepare("DELETE FROM research_artifacts WHERE id=?").run(id).changes)
      return { ok: true };
  });
export function csvCell(v: string) {
  return (
    '"' +
    (/^[\s\u0000-\u001f]*[=+\-@]/.test(v) ? "'" : "") +
    v.replaceAll('"', '""') +
    '"'
  );
}
export const download = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const output = outputContext(r);
    const item = artifactById(repo, await getId(c));
    if (!item) return;
    const format = z
      .enum(["md", "csv"])
      .parse(new URL(r.url).searchParams.get("format") ?? "md");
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
          output.locale === "en-US" ? ["Title", "Summary", "Body", "Paper IDs"] : ["标题", "摘要", "正文", "文献编号"],
          [item.title, item.summary, item.markdown, item.paperIds.join(" ")],
        ];
    return new Response(
      format === "md"
        ? "# " + item.title + "\n\n" + item.markdown + "\n"
        : "\uFEFF" + csv.map((row) => row.map(csvCell).join(",")).join("\r\n"),
      {
        headers: {
          "Content-Language": output.locale,
          "Content-Type":
            (format === "md" ? "text/markdown" : "text/csv") + "; charset=utf-8",
          "Content-Disposition":
            'attachment; filename="research-artifact.' + format + '"',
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
    return db
      .transaction(() => {
        const item = artifactById(repo, id);
        if (!item || !repo.getPaper(paperId)) return;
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
          { markdown, expectedRevision: expectedRevision ?? current?.revision ?? 0 },
          "main",
        );
        if (result.kind !== "written")
          throw new InvalidInput("笔记已变更", undefined, 409);
        db.prepare("INSERT INTO artifact_note_receipts VALUES(?,?,?,?)").run(
          receipt,
          id,
          paperId,
          result.note.id,
        );
        return { ok: true, noteId: result.note.id };
      })
      .immediate();
  });
