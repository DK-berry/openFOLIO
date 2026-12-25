import { rememberFeedback } from "@/server/ai/memory";
import { z } from "zod";
import { body, getId, respond, type Context } from "@/server/http";
import { mainNote, writePaperNote } from "@/server/db/note-write";
import { label } from "@/shared";
import { noteConflict, revisionedNote, revisionedNoteEnvelope } from "./contract";

const notePutSchema = z.strictObject({
  title: label.optional(),
  markdown: z.string().max(200_000),
  expectedRevision: z.int().nonnegative().optional(),
});

export function GET(_request: Request, context: Context) {
  return respond(revisionedNoteEnvelope, async (repo) => {
    const paperId = await getId(context);
    if (!repo.getPaper(paperId)) return;
    return { note: mainNote(repo.db, paperId) };
  });
}

export function PUT(request: Request, context: Context) {
  return respond(
    z.union([revisionedNote, noteConflict]),
    async (repo) => {
      const paperId = await getId(context);
      // Allow the JSON escaping overhead of a 200,000 character Markdown document.
      const input = await body(request, notePutSchema, 1_250_000);

      const result = writePaperNote(repo, paperId, input, "main");
      if (result.kind === "conflict")
        return {
          error: { code: "CONFLICT" as const, message: "精读笔记已更新" },
          note: result.note,
        };
      if (result.kind === "written") {
        const paper = repo.getPaper(paperId);
        rememberFeedback(
          repo,
          "notes:" + paperId,
          paper?.directionIds ?? [],
          input.markdown.trim() ? "direction" : null,
          "library_rating",
        );
        return result.note;
      }
    },
    (value) => ("error" in value ? 409 : 200),
  );
}

export const PATCH = PUT;
