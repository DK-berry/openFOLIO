import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { highlights } from "@/server/db/schema";
import {
  clipExtension,
  isClipPaperId,
  MAX_CLIP_BYTES,
  removeClip,
  storeClip,
} from "@/server/clips/storage";
import { getId, parse, respond, type Context } from "@/server/http";
import { highlight } from "@/shared";

const coordinate = z.number().min(0).max(1);
const rect = z
  .strictObject({
    x: coordinate,
    y: coordinate,
    width: coordinate.positive(),
    height: coordinate.positive(),
  })
  .refine(
    ({ x, y, width, height }) => x + width <= 1 && y + height <= 1,
    "剪藏区域超出页面",
  );

const clipInput = z.object({
  image: z
    .instanceof(Blob)
    .refine((file) => file.size <= MAX_CLIP_BYTES, "图片不能超过 5 MB"),
  page: z
    .string()
    .regex(/^[0-9]+$/)
    .transform(Number)
    .pipe(highlight.shape.page),
  rects: z.array(rect).min(1),
  color: highlight.shape.color.default("#93C5FD"),
  annotation: highlight.shape.annotation,
  label: z.string().default(""),
});

async function readForm(request: Request) {
  const contentType = request.headers.get("content-type");
  const reader = request.body?.getReader();
  if (!contentType?.startsWith("multipart/form-data;") || !reader) return null;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_CLIP_BYTES + 128 * 1024) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return await new Response(new Blob(chunks), {
      headers: { "Content-Type": contentType },
    }).formData();
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function POST(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    highlight,
    async (repo) => {
      const paperId = parse(
        z.string().refine(isClipPaperId),
        await getId(context),
      );
      if (!repo.getPaper(paperId)) return;
      const form = parse(z.instanceof(FormData), await readForm(request));
      let rects: unknown;
      try {
        rects = JSON.parse(String(form.get("rects")));
      } catch {
        // The input schema returns the normal API validation error.
      }
      const input = parse(clipInput, {
        image: form.get("image"),
        page: form.get("page"),
        rects,
        color: form.get("color") ?? undefined,
        annotation: form.get("annotation"),
        label: form.get("label") ?? undefined,
      });
      const bytes = Buffer.from(await input.image.arrayBuffer());
      parse(z.string(), clipExtension(bytes));
      const imagePath = storeClip(paperId, bytes);
      try {
        return repo.db.transaction((tx) =>
          highlight.parse(
            tx
              .insert(highlights)
              .values({
                paperId,
                page: input.page,
                rects: input.rects,
                color: input.color,
                annotation: input.annotation,
                text: input.label,
                kind: "area",
                imagePath,
              })
              .returning()
              .get(),
          ),
        );
      } catch (error) {
        removeClip(paperId, imagePath);
        throw error;
      }
    },
    201,
  );
}
