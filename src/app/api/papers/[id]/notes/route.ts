import { sourceView } from "@/server/synthesis/source-view";
import { rememberFeedback } from "@/server/ai/memory";
import { z } from "zod";
import { body, failure, getId, respond, type Context } from "@/server/http";
import { noteScope, ownsNoteScope } from "@/server/db/note-scope";
import { mainNote, writePaperNote } from "@/server/db/note-write";
import { label } from "@/shared";
import {
  noteConflict,
  noteLibraryHeader,
  revisionedNote,
  revisionedNoteEnvelope,
} from "./contract";

const notePutSchema = z.strictObject({
  title: label.optional(),
  markdown: z.string().max(200_000),
  expectedRevision: z.int().nonnegative().optional(),
  libraryScope: z.uuid().optional(),
});

function changedLibrary() {
  return failure(412, "CONFLICT", "文库已切换，请刷新页面后再编辑笔记");
}

export async function GET(request: Request, context: Context) {
  const response = await respond(revisionedNoteEnvelope, async (repo) => {
    const paperId = await getId(context);
    const expected = request.headers.get(noteLibraryHeader);
    if (expected !== null && !ownsNoteScope(repo, expected)) return changedLibrary();
    if (!repo.getPaper(paperId)) return;
    const headers = { [noteLibraryHeader]: expected ?? noteScope(repo) };
    if (request.method === "HEAD") return new Response(null, { headers });
    const note = mainNote(repo.db, paperId);
    const view = note && (await sourceView(repo, paperId));
    view?.check();
    const evidenceStatus = view?.notes.find((row) => row.id === note?.id)?.evidenceStatus;
    return Response.json(
      revisionedNoteEnvelope.parse({
        note:
          note && evidenceStatus && evidenceStatus !== "personal"
            ? { ...note, evidenceStatus }
            : note,
      }),
      { headers },
    );
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export const HEAD = GET;

export function PUT(request: Request, context: Context) {
  return respond(
    z.union([revisionedNote, noteConflict]),
    async (repo) => {
      const paperId = await getId(context);
      // Allow the JSON escaping overhead of a 200,000 character Markdown document.
      const input = await body(request, notePutSchema, 1_250_000);
      if (!input.libraryScope || input.expectedRevision === undefined)
        return failure(428, "INVALID_INPUT", "请重新读取文库标识和笔记版本后再保存");
      if (!ownsNoteScope(repo, input.libraryScope)) return changedLibrary();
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
