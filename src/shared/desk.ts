import { z } from "zod";
import { id } from "./domain";

export const pdfDigest = z.string().regex(/^[a-f0-9]{64}$/);
const fraction = z.number().min(0).max(1);
const extent = fraction.positive();
const region = z
  .strictObject({ x: fraction, y: fraction, width: extent, height: extent })
  .refine((r) => r.x + r.width <= 1.00001 && r.y + r.height <= 1.00001);
export const readerSettings = z.strictObject({
  horizontal: fraction,
  lead: fraction.optional(),
  zoom: z.number().min(0.2).max(3).nullable(),
  drawer: z.enum(["outline", "thumbnails", "search", "annotations"]),
  left: z.boolean().nullable(),
  right: z.boolean().nullable(),
  studio: z.enum(["notes", "ai"]),
  inspector: z.enum(["brief", "transfer", "qa"]),
});
export type ReaderSettings = z.infer<typeof readerSettings>;
const page = z.int().min(1).max(100000);
const selection = z.strictObject({
  text: z.string().trim().min(1).max(2000),
  rects: z.array(region).min(1).max(48),
});
export const anchor = z.strictObject({
  version: pdfDigest,
  page,
  selection: selection.optional(),
});
export type Anchor = z.infer<typeof anchor>;
const clipKey = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const deskReference = z.union([
  z.strictObject({ paperId: id, anchor: anchor.optional() }),
  z.strictObject({ paperId: clipKey, clipId: clipKey, anchor: z.never().optional() }),
  z.strictObject({ radarId: id }),
]);
export type DeskReference = z.infer<typeof deskReference>;
const key = z.uuid();
export const slideId = z.union([
  key,
  z.string().refine((value) => value.startsWith("syn_") && key.safeParse(value.slice(4)).success),
]);
export const deskChange = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("add"), source: deskReference }),
  z.strictObject({
    action: z.literal("move"),
    id: key,
    by: z.literal([-1, 1]),
  }),
  z.strictObject({ action: z.literal("remove"), id: key }),
  z.strictObject({ action: z.literal("undo"), id: key }),
  z.strictObject({ action: z.literal("focus"), id: key }),
]);
export type DeskChange = z.infer<typeof deskChange>;
export const deskMutation = z.strictObject({
  revision: z.int().nonnegative(),
  change: deskChange,
});
const sourceTitle = z.object({
  title: z.string(),
  paperId: id.nullable(),
  radarId: id.nullable(),
  citation: z.string(),
  citationEn: z.string().optional(),
  status: z.string(),
  statusEn: z.string().optional(),
});
export const deskEntry = sourceTitle.extend({
  id: key,
  anchor: anchor.nullable(),
  changed: z.boolean(),
  clipId: clipKey.optional(),
  page: page.optional(),
  captionZh: z.string().optional(),
  captionEn: z.string().optional(),
  imageUrl: z.string().max(512).optional(),
}).refine((item) => {
  if (item.clipId === undefined)
    return item.imageUrl === undefined && item.page === undefined && item.captionZh === undefined && item.captionEn === undefined;
  if (!clipKey.safeParse(item.paperId).success || !item.page || item.anchor || item.radarId) return false;
  const path = `/api/papers/${item.paperId}/highlights/${item.clipId}/image?key=`;
  return item.imageUrl?.startsWith(path) && /^[a-zA-Z0-9_-]{43}$/.test(item.imageUrl.slice(path.length));
}, "剪藏来源无效");
export type DeskEntry = z.infer<typeof deskEntry>;
export const deskSnapshot = z.object({
  revision: z.int().nonnegative(),
  items: z.array(deskEntry).max(80),
  focus: key.nullable(),
  recent: z
    .object({
      paperId: id,
      title: z.string(),
      page,
      pages: page.nullable(),
      changed: z.boolean(),
    })
    .nullable(),
});
export type DeskSnapshot = z.infer<typeof deskSnapshot>;
export const excerptContext = z.object({
  before: z.string(),
  after: z.string(),
});
export const readerPosition = z.object({
  page,
  offset: fraction,
  pdfVersion: z.string().min(1).max(128),
});
export const readerRestore = z.object({
  position: readerPosition.nullable(),
  settings: readerSettings.nullable(),
  changed: z.boolean(),
  epoch: z.int().positive(),
});
