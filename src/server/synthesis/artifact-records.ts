import { randomUUID } from "node:crypto";
import { researchArtifactSchema, type ResearchArtifact } from "@/shared/steward-v7";
import type { Repository } from "../db";
import { mainNote } from "../db/note-write";
import type { ToolSource } from "./artifacts";

// Never return a rendered evidence snapshot from the synchronous store.
const select = `SELECT id,kind,title,summary,
  CASE WHEN kind='comparison_matrix' AND (
    EXISTS(SELECT 1 FROM artifact_editions WHERE artifact_id=a.id)
    OR EXISTS(SELECT 1 FROM artifact_evidence WHERE artifact_id=a.id)
    OR json_type(structured_json,'$.rows') IS NOT NULL
  ) THEN NULL ELSE markdown END AS markdown,paper_ids_json AS papers,pinned,created_at AS createdAt FROM research_artifacts a`;
function parse(row: unknown) {
  const { papers, pinned, ...artifact } = row as ResearchArtifact & { papers: string };
  return {
    table: artifact.markdown === null,
    item: researchArtifactSchema.parse({
      ...artifact,
      markdown: artifact.markdown ?? "",
      paperIds: JSON.parse(papers),
      pinned: !!pinned,
    }),
  };
}
export function artifactRecord(repo: Repository, id: string) {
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
    const refs: ToolSource[] = references ?? item.paperIds.map((paperId) => ({ paperId }));
    refs.forEach(({ paperId, page }, i) =>
      source.run(item.id, i, paperId, page ?? null, mainNote(repo.db, paperId)?.revision ?? null),
    );
    return item;
  })();
}
export function csvCell(v: string) {
  return '"' + (/^[\s\u0000-\u001f]*[=+\-@]/.test(v) ? "'" : "") + v.replaceAll('"', '""') + '"';
}
