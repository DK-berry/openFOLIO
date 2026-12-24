import { and, desc, eq, sql } from "drizzle-orm";
import type { Repository } from "./index";
import { revisionedNotes as notes } from "./schema";

export function mainNote(
  db: Pick<Repository["db"], "select">,
  paperId: string,
) {
  return (
    db
      .select()
      .from(notes)
      .where(eq(notes.paperId, paperId))
      .orderBy(
        desc(notes.updatedAt),
        desc(notes.revision),
        desc(notes.createdAt),
        desc(notes.id),
      )
      .get() ?? null
  );
}

type NoteInput = {
  title?: string;
  markdown: string;
  expectedRevision?: number;
};

export function writePaperNote(
  repo: Repository,
  paperId: string,
  input: NoteInput,
  target: { noteId: string } | "main" | "new",
) {
  return repo.db.transaction(
    (tx) => {
      const paper = repo.getPaper(paperId);
      if (!paper) return { kind: "missingPaper" } as const;
      const current =
        target === "main"
          ? mainNote(tx, paperId)
          : target === "new"
            ? null
            : tx
                .select()
                .from(notes)
                .where(
                  and(eq(notes.id, target.noteId), eq(notes.paperId, paperId)),
                )
                .get();
      if (typeof target === "object" && !current)
        return { kind: "missingNote" } as const;
      if (
        input.expectedRevision !== undefined &&
        input.expectedRevision !== (current?.revision ?? 0)
      )
        return { kind: "conflict", note: current ?? null } as const;
      const timestamp = new Date().toISOString();
      const note = current
        ? tx
            .update(notes)
            .set({
              title: input.title ?? current.title,
              markdown: input.markdown,
              revision: sql`${notes.revision} + 1`,
              updatedAt: sql`max(${notes.updatedAt}, ${timestamp})`,
            })
            .where(eq(notes.id, current.id))
            .returning()
            .get()
        : tx
            .insert(notes)
            .values({
              paperId,
              title: input.title ?? `${paper.title.slice(0, 120)} · 精读笔记`,
              markdown: input.markdown,
            })
            .returning()
            .get();
      return { kind: "written", note } as const;
    },
    { behavior: "immediate" },
  );
}
