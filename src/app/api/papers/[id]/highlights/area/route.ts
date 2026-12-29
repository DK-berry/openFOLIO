import { outputContext } from "@/i18n/server/request";
import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { highlights } from "@/server/db/schema";
import { writePreparedAnnotation } from "@/server/db/annotation-write";
import { authorizeClipReader } from "@/server/clips/access";
import { scheduleCaption } from "@/server/gallery/captions";
import {
  clipExtension,
  isClipPaperId,
  MAX_CLIP_BYTES,
  prepareClip,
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
  attachment: z.string().max(256).optional(),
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
  const output = outputContext(request);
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
        attachment: form.get("attachment") ?? undefined,
        image: form.get("image"),
        page: form.get("page"),
        rects,
        color: form.get("color") ?? undefined,
        annotation: form.get("annotation"),
        label: form.get("label") ?? undefined,
      });
      const bytes = Buffer.from(await input.image.arrayBuffer());
      parse(z.string(), clipExtension(bytes));
      let imagePath: string | undefined;
      let created;
      try {
        created = await writePreparedAnnotation(
          repo,
          paperId,
          input,
          async (checkCurrent) => {
            const image = await prepareClip(bytes);
            checkCurrent();
            imagePath = storeClip(paperId, image.bytes);
            return {
              imagePath,
              width: image.width,
              height: image.height,
              byteSize: image.bytes.length,
              mimeType: image.mimeType,
            };
          },
          (tx, clip) => {
            const saved = highlight.parse(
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
                  imagePath: clip.imagePath,
                })
                .returning()
                .get(),
            );
            repo.client.prepare(`
              INSERT INTO figure_clip_meta(highlight_id,width,height,byte_size,mime_type,updated_at)
              VALUES(?,?,?,?,?,?)`
            ).run(saved.id, clip.width, clip.height, clip.byteSize, clip.mimeType, saved.updatedAt);
            return saved;
          },
        );
      } catch (error) {
        if (imagePath) removeClip(paperId, imagePath);
        throw error;
      }
      // Pre-session native clients can still save a local crop, but cannot
      // cause a model request. The reader sends the current library binding.
      // A local-only save from the region reader never schedules an image upload.
      if (authorizeClipReader(request, paperId) && form.get("localOnly") !== "1")
        scheduleCaption(repo, created.id, output);
      return created;
    },
    201,
  );
}
