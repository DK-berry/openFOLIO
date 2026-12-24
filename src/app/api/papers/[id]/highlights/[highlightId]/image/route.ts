import { and, eq } from "drizzle-orm";
import { repository } from "@/server/db";
import { highlights } from "@/server/db/schema";
import { isClipPaperId, openClip } from "@/server/clips/storage";
import { failure } from "@/server/http";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; highlightId: string }> },
) {
  const { id: paperId, highlightId } = await context.params;
  const missing = () => failure(404, "NOT_FOUND", "未找到该剪藏图片");
  if (!isClipPaperId(paperId) || !isClipPaperId(highlightId)) return missing();
  const record = repository()
    .db.select()
    .from(highlights)
    .where(
      and(
        eq(highlights.id, highlightId),
        eq(highlights.paperId, paperId),
        eq(highlights.kind, "area"),
      ),
    )
    .get();
  const image = record?.imagePath && openClip(paperId, record.imagePath);
  if (!image) return missing();
  return new Response(image.stream, {
    headers: {
      "Content-Type": image.type,
      "Content-Length": String(image.size),
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
