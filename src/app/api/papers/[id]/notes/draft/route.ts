import { z } from "zod";
import { body, failure, getId, respond, type Context } from "@/server/http";
import { noteScope, ownsNoteScope } from "@/server/db/note-scope";
import { noteLibraryHeader } from "../contract";

const NOTE_DRAFT_KEY_PREFIX = "reader:note-draft:";
const NEVER_EXPIRES = "9999-12-31T23:59:59.999Z";

const noteDraftSchema = z.strictObject({
  markdown: z.string().max(200_000),
  revision: z.int().nonnegative(),
  editedAt: z.int().nonnegative(),
});

const noteDraftEnvelope = z.strictObject({
  draft: noteDraftSchema.nullable(),
});

const noteDraftPutSchema = z.strictObject({
  markdown: z.string().max(200_000),
  revision: z.int().nonnegative(),
  editedAt: z.int().nonnegative().optional(),
  libraryScope: z.uuid(),
});

const noteDraftDeleteSchema = z.strictObject({
  deleted: z.boolean(),
});

function draftCacheKey(scope: string, paperId: string): string {
  return `${NOTE_DRAFT_KEY_PREFIX}${scope}:${encodeURIComponent(paperId)}`;
}

function changedLibrary() {
  return failure(412, "CONFLICT", "文库已切换，请刷新页面后再编辑笔记");
}

export async function GET(request: Request, context: Context) {
  const response = await respond(noteDraftEnvelope, async (repo) => {
    const paperId = await getId(context);
    const expected = request.headers.get(noteLibraryHeader);
    if (expected !== null && !ownsNoteScope(repo, expected)) {
      return changedLibrary();
    }
    if (!repo.getPaper(paperId)) return;
    const scope = expected ?? noteScope(repo);
    const headers = { [noteLibraryHeader]: scope };
    if (request.method === "HEAD") return new Response(null, { headers });
    const raw = repo.client
      .prepare("SELECT value_json FROM v3_cache WHERE key = ?")
      .pluck()
      .get(draftCacheKey(scope, paperId));
    let draft: z.infer<typeof noteDraftSchema> | null = null;
    if (typeof raw === "string") {
      try {
        const parsed = noteDraftSchema.safeParse(JSON.parse(raw));
        if (parsed.success) draft = parsed.data;
      } catch {
        draft = null;
      }
    }
    return Response.json(noteDraftEnvelope.parse({ draft }), { headers });
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export const HEAD = GET;

export function PUT(request: Request, context: Context) {
  return respond(noteDraftEnvelope, async (repo) => {
    const paperId = await getId(context);
    const input = await body(request, noteDraftPutSchema, 1_250_000);
    if (!ownsNoteScope(repo, input.libraryScope)) return changedLibrary();
    if (!repo.getPaper(paperId)) return;
    const draft = noteDraftSchema.parse({
      markdown: input.markdown,
      revision: input.revision,
      editedAt: input.editedAt ?? Date.now(),
    });
    repo.client
      .prepare(
        `INSERT INTO v3_cache (key, value_json, expires_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           expires_at = excluded.expires_at`,
      )
      .run(
        draftCacheKey(input.libraryScope, paperId),
        JSON.stringify(draft),
        NEVER_EXPIRES,
      );
    return { draft };
  });
}

export function DELETE(request: Request, context: Context) {
  return respond(noteDraftDeleteSchema, async (repo) => {
    const paperId = await getId(context);
    const expected = request.headers.get(noteLibraryHeader);
    if (!expected) {
      return failure(428, "INVALID_INPUT", "请重新读取文库标识后再清理草稿");
    }
    if (!ownsNoteScope(repo, expected)) return changedLibrary();
    if (!repo.getPaper(paperId)) return;
    const info = repo.client
      .prepare("DELETE FROM v3_cache WHERE key = ?")
      .run(draftCacheKey(expected, paperId));
    return { deleted: info.changes > 0 };
  });
}
