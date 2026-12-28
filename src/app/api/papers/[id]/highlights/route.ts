import { checkBrowserLibrary, checkLookup } from "@/server/library-session";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { body, getId, respond, type Context } from "@/server/http";
import { highlights } from "@/server/db/schema";
import { writeAnnotation } from "@/server/db/annotation-write";
import { highlight } from "@/shared";
import { authorizeClipReader } from "@/server/clips/access";

const highlightListSchema = z.array(highlight);

const highlightCreateSchema = highlight
  .pick({ page: true, rects: true, text: true, color: true })
  .extend({
    attachment: z.string().max(256).optional(),
    color: highlight.shape.color.default("#facc15"),
    annotation: highlight.shape.annotation.default(null),
  });

export async function GET(request: Request, context: Context) {
  const rejected = checkLookup(request);
  if (rejected) return rejected;
  return respond(highlightListSchema, async (repo) => {
    const paperId = await getId(context);
    if (!repo.getPaper(paperId)) return;
    authorizeClipReader(request, paperId);
    return repo.db
      .select()
      .from(highlights)
      .where(eq(highlights.paperId, paperId))
      .orderBy(asc(highlights.page), asc(highlights.createdAt))
      .all();
  });
}

export function POST(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    highlight,
    async (repo) => {
      const paperId = await getId(context);
      if (!repo.getPaper(paperId)) return;
      const input = await body(request, highlightCreateSchema);
      return writeAnnotation(repo, paperId, input, (tx) =>
        tx.insert(highlights)
          .values({
            paperId,
            page: input.page,
            rects: input.rects,
            text: input.text,
            color: input.color,
            annotation: input.annotation,
            kind: "text",
          })
          .returning()
          .get(),
      );
    },
    201,
  );
}
