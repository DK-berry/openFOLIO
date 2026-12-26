import { checkBrowserLibrary } from "@/server/library-session";
import { body, getId, respond, type Context } from "@/server/http";
import { paperCollection, paperCollectionInput } from "@/shared";
import { eq } from "drizzle-orm";
import { paperCollections } from "@/server/db/schema";

const collectionRecord = paperCollection.omit({ paperIds: true });

export function PATCH(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(collectionRecord, async (repo) => {
    const id = await getId(context);
    const { name } = await body(request, paperCollectionInput, 4096);
    return repo.db
      .update(paperCollections)
      .set({ name })
      .where(eq(paperCollections.id, id))
      .returning()
      .get();
  });
}

export function DELETE(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(collectionRecord, async (repo) =>
    repo.db
      .delete(paperCollections)
      .where(eq(paperCollections.id, await getId(context)))
      .returning()
      .get(),
  );
}
