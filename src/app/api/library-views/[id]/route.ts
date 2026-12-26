import { eq } from "drizzle-orm";
import { libraryViews } from "@/server/db/schema";
import { body, parse, respond, type Context } from "@/server/http";
import { checkLibraryRequest } from "@/server/library-session";
import { countedView, viewId, viewPatch } from "@/shared/library-views";
import { readView, withCount } from "../store";

export async function PATCH(request: Request, context: Context) {
  return (
    checkLibraryRequest(request) ??
    respond(countedView, async (repo) => {
      const id = parse(viewId, (await context.params).id);
      const patch = await body(request, viewPatch, 8192);
      const view = readView(repo, id);
      if (!view) return;
      const updatedAt = new Date().toISOString();
      repo.db
        .update(libraryViews)
        .set({
          name: patch.name,
          criteriaJson: patch.criteria && JSON.stringify(patch.criteria),
          updatedAt,
        })
        .where(eq(libraryViews.id, id))
        .run();
      return withCount(repo, { ...view, ...patch, updatedAt });
    })
  );
}

export async function DELETE(request: Request, context: Context) {
  return (
    checkLibraryRequest(request) ??
    respond(viewId, async (repo) => {
      const id = parse(viewId, (await context.params).id);
      return repo.db
        .delete(libraryViews)
        .where(eq(libraryViews.id, id))
        .returning({ id: libraryViews.id })
        .get()?.id;
    })
  );
}
