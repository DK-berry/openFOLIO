import { AsyncLocalStorage } from "node:async_hooks";
import { attributionOf } from "../research/work/body-excerpts";
import { asc, eq } from "drizzle-orm";
import type { Repository } from "../db";
import { highlights, revisionedNotes } from "../db/schema";
import { InvalidInput } from "../http";
import { exportArtifact, tableById } from "../research/work/artifacts";
import { material, revision } from "../research/work/evidence";
import { hash } from "../research/work/store";

// Propagate dependencies across nested synthesis/matrix tools without
// exposing callbacks in their serializable result or sharing them across turns.
export const toolSourceChecks = new AsyncLocalStorage<Array<() => void>>();

export type EvidenceStatus = "personal" | "bound" | "stale" | "needs_review";
type Note = typeof revisionedNotes.$inferSelect;
type Receipt = {
  id: string;
  title: string;
  noteId: string;
  kind: string;
  structured: string | null;
};
type Passage = { page: number; quote: string };

export function changed(): never {
  throw new InvalidInput("来源或笔记已更改，请重新核对", undefined, 409);
}

// Recheck after every asynchronous boundary that can release or persist evidence.
// Include source links, not just the attachment: a receipt can outlive its proof.
function inputs(repo: Repository, paperId: string) {
  const notes = repo.db
    .select()
    .from(revisionedNotes)
    .where(eq(revisionedNotes.paperId, paperId))
    .orderBy(asc(revisionedNotes.id))
    .all();
  const marks = repo.db
    .select()
    .from(highlights)
    .where(eq(highlights.paperId, paperId))
    .orderBy(asc(highlights.page), asc(highlights.id))
    .all();
  const receipts = repo.client
    .prepare(
      `
 SELECT r.note_id noteId,a.id,a.title,a.kind,a.structured_json structured,a.revision,a.markdown,d.edition,d.input_digest
 FROM artifact_note_receipts r JOIN research_artifacts a ON a.id=r.artifact_id
 LEFT JOIN artifact_editions d ON d.artifact_id=a.id
 WHERE r.paper_id=? ORDER BY r.id`,
    )
    .all(paperId) as Receipt[];
  const sources = repo.client
    .prepare(
      `
 SELECT e.*,s.paper_id linked,s.page,s.revision FROM artifact_note_receipts r
 JOIN artifact_evidence e ON e.artifact_id=r.artifact_id
 LEFT JOIN research_artifact_sources s ON s.artifact_id=e.artifact_id AND s.ordinal=e.ordinal
 WHERE r.paper_id=? ORDER BY e.artifact_id,e.ordinal`,
    )
    .all(paperId);
  const paper = repo.getPaper(paperId);
  const stamp = hash([revision(paper), notes, marks, receipts, sources]);
  return { notes, marks, receipts, paper, stamp };
}
export function sourceStamp(repo: Repository, id: string) {
  return inputs(repo, id).stamp;
}

// saveNote appends a level-two title and a Markdown export (title + grid).
// Scope an exclusion to that block in that receipt's note. A detached grid
// after a cascading artifact deletion is still not a personal observation.
function grids(markdown: string) {
  return [
    ...markdown.matchAll(
      /^## ([^\n]+)\n\n# [^\n]*\n\n\| [^\n]*\|\n\|(?:---\|)+\n(?:\| [^\n]*\|(?:\n|$))+/gmu,
    ),
  ];
}
async function projectNote(repo: Repository, note: Note, receipts: Receipt[]) {
  let status: EvidenceStatus = "personal";
  const passages: Passage[] = [];
  const blocks = grids(note.markdown);
  const parts: string[] = [];
  let offset = 0;
  const unmatched = new Set(receipts);
  for (const block of blocks) {
    parts.push(note.markdown.slice(offset, block.index));
    offset = block.index + block[0].length;
    const candidates = receipts.filter(
      (r) => r.title === block[1] && r.kind === "comparison_matrix",
    );
    const receipt = candidates.length === 1 ? candidates[0] : undefined;
    if (!receipt || blocks.filter((b) => b[1] === block[1]).length !== 1) {
      status = "needs_review";
      continue;
    }
    unmatched.delete(receipt);
    const table = await tableById(repo, receipt.id).catch(() => undefined);
    if (
      !table ||
      table.legacyMarkdownOnly ||
      !table.sources.length ||
      table.rows.some((r) => r.paperId !== note.paperId) ||
      table.sources.some((s) => s.paperId !== note.paperId || s.status !== "verified") ||
      table.rows.some((r) =>
        Object.values(r.cells).some((c) => c.status !== "verified" || c.userEdited),
      )
    ) {
      status = "stale";
      continue;
    }
    const same = (["zh-CN", "en-US"] as const).some((locale) => {
      const en = locale === "en-US";
      const copy = {
        ...table,
        columns: table.columns.map((c) =>
          table.defaultEvidenceColumn && c.id === "evidence"
            ? { ...c, label: en ? "Source evidence" : "原文证据" }
            : c,
        ),
      };
      return (
        block[0].trimEnd() ===
        (
          "## " +
          receipt.title +
          "\n\n" +
          exportArtifact(copy, "markdown", { locale, promptVersion: 1 })
        ).trimEnd()
      );
    });
    if (!same) {
      status = "needs_review";
      continue;
    }
    parts.push(block[0]);
    if (status === "personal") status = "bound";
    for (const s of table.sources)
      if (s.page && s.quote) passages.push({ page: s.page, quote: s.quote });
  }
  parts.push(note.markdown.slice(offset));
  // Legacy receipts have no byte range. If a block was edited beyond
  // recognition, never guess which line was manually entered.
  const ambiguous = unmatched.size > 0;
  const markdown = ambiguous ? "" : parts.join("\n").trim();
  return {
    ...note,
    markdown,
    evidenceStatus: ambiguous ? ("needs_review" as const) : status,
    passages: ambiguous ? [] : passages,
  };
}

export async function sourceView(repo: Repository, paperId: string, includeText = false) {
  const { paper, notes, marks, receipts, stamp } = inputs(repo, paperId);
  function check() {
    if (!repo.isOpen() || sourceStamp(repo, paperId) !== stamp) changed();
  }
  const projected: Awaited<ReturnType<typeof projectNote>>[] = [];
  for (const note of notes)
    projected.push(
      await projectNote(
        repo,
        note,
        receipts.filter((r) => r.noteId === note.id),
      ),
    );
  const stale = projected.some((n) => n.evidenceStatus === "stale");
  const uncertain = projected.some((n) => n.evidenceStatus === "needs_review");
  const passages = projected.flatMap((n) => n.passages);
  const verified: typeof marks = [];
  const snippets: Passage[] = [];
  // Never rebuild an invalidated note from the same paper's cached parse.
  if (!stale && !uncertain && paper && (marks.length || includeText)) {
    const doc = await material(paper);
    for (const m of marks.slice(0, 30)) {
      if (
        m.text.trim() &&
        attributionOf(m.text) === "current" &&
        (await doc.supportsPage(m.page, m.text))
      )
        verified.push(m);
    }
    if (includeText) {
      for (const [page, quotes] of doc.body()) {
        if (page > 3 || snippets.length >= 12) break;
        for (const quote of [...quotes].slice(0, 12)) {
          if (snippets.length >= 12) break;
          if (attributionOf(quote) === "current" && (await doc.supportsPage(page, quote)))
            snippets.push({ page, quote });
        }
      }
    }
  }
  check();
  toolSourceChecks.getStore()?.push(check);
  const status: EvidenceStatus = stale
    ? "stale"
    : uncertain
      ? "needs_review"
      : passages.length || verified.length || snippets.length
        ? "bound"
        : "personal";
  return {
    paperId,
    stamp,
    status,
    notes: projected,
    highlights: verified,
    passages,
    snippets,
    parsedText: snippets.map((s) => s.quote).join("\n"),
    check,
  };
}
export type SourceView = Awaited<ReturnType<typeof sourceView>>;
