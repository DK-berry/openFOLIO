import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { body, getId, respond, type Context } from "@/server/http";
import { highlights } from "@/server/db/schema";
import { highlight } from "@/shared";

const highlightListSchema = z.array(highlight);

const highlightCreateSchema = highlight
  .pick({ page: true, rects: true, text: true, color: true })
  .extend({
    color: highlight.shape.color.default("#facc15"),
    annotation: highlight.shape.annotation.default(null),
  });

export function GET(_request: Request, context: Context) {
  return respond(highlightListSchema, async (repo) => {
    const paperId = await getId(context);
    if (!repo.getPaper(paperId)) return;
    return repo.db
      .select()
      .from(highlights)
      .where(eq(highlights.paperId, paperId))
      .orderBy(asc(highlights.page), asc(highlights.createdAt))
      .all();
  });
}

export function POST(request: Request, context: Context) {
  return respond(
    highlight,
    async (repo) => {
      const paperId = await getId(context);
      if (!repo.getPaper(paperId)) return;
      const input = await body(request, highlightCreateSchema);
      return repo.db
        .insert(highlights)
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
        .get();
    },
    201,
  );
}
