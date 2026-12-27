import { removeEnglishCaptions } from "@/server/gallery/caption-projection";
import { checkBrowserLibrary } from "@/server/library-session";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { body, parse, respond } from "@/server/http";
import { highlights } from "@/server/db/schema";
import { removeClip } from "@/server/clips/storage";
import { highlight, id } from "@/shared";

type HighlightContext = {
  params: Promise<{ id: string; highlightId: string }>;
};

const paramsSchema = z.strictObject({
  id,
  highlightId: id,
});

const highlightPatchSchema = highlight
  .pick({ color: true, annotation: true })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "未提供修改项");

export function PATCH(request: Request, context: HighlightContext) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(highlight, async (repo) => {
    const { id: paperId, highlightId } = parse(
      paramsSchema,
      await context.params,
    );
    const patch = await body(request, highlightPatchSchema);
    return repo.db
      .update(highlights)
      .set(patch)
      .where(
        and(eq(highlights.id, highlightId), eq(highlights.paperId, paperId)),
      )
      .returning()
      .get();
  });
}

export function DELETE(request: Request, context: HighlightContext) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(highlight, async (repo) => {
    const { id: paperId, highlightId } = parse(
      paramsSchema,
      await context.params,
    );
    return repo.db.transaction((tx) => {
      const deleted = tx
        .delete(highlights)
        .where(
          and(eq(highlights.id, highlightId), eq(highlights.paperId, paperId)),
        )
        .returning()
        .get();
      if (deleted?.kind === "area" && deleted.imagePath) {
        removeEnglishCaptions(repo, paperId, highlightId);
        removeClip(paperId, deleted.imagePath);
      }
      return deleted;
    });
  });
}
