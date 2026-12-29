import { regionRect } from "@/shared/reader-regions";
import { z } from "zod";
import type { Locale } from "@/i18n/core/locale";
import type {
  BatchCaptionResponseV1,
  FigureClipItemV1,
  FigureClipTypeV1,
  FigureGalleryCountsV1,
  FigureGalleryResponseV1,
  GenerateFigureCaptionResponseV1,
  UpdateFigureClipRequestV1,
} from "@/shared/figure-gallery-v1";
import { request } from "../api";
import { readClipImage } from "../clip-image";

export const FIGURE_CLIP_TYPE_LABELS: Record<FigureClipTypeV1 | "all", string> = {
  all: "全部",
  architecture: "架构/流程",
  chart: "曲线/结果",
  table: "数据表",
  formula: "公式",
  other: "其他",
};

const clipType = z.enum(["architecture", "chart", "table", "formula", "other"]);
export const EDITABLE_CLIP_TYPES = clipType.options.map((value) => ({
  value, label: FIGURE_CLIP_TYPE_LABELS[value],
}));
export const GALLERY_FILTER_PILLS = [
  { value: "all" as const, label: FIGURE_CLIP_TYPE_LABELS.all },
  ...EDITABLE_CLIP_TYPES,
];

export const EMPTY_GALLERY_COUNTS: FigureGalleryCountsV1 = {
  all: 0, architecture: 0, chart: 0, table: 0, formula: 0, other: 0, uncaptioned: 0,
};

const count = z.int().nonnegative();
const clip = z.object({
  id: z.string(), paperId: z.string(), paperTitle: z.string(), paperShortTitle: z.string(),
  venue: z.string().optional(), year: z.int().optional(), page: z.int().positive(),
  rect: regionRect.optional(),
  imageUrl: z.string(), mimeType: z.enum(["image/png", "image/webp"]),
  width: count.optional(), height: count.optional(), byteSize: count.optional(),
  clipType, captionEn: z.string().optional(), captionZh: z.string(), tags: z.array(z.string()).max(5),
  captionStatus: z.enum(["pending", "ready", "manual", "failed"]),
  noteExcerpt: z.string().optional(), createdAt: z.string(), updatedAt: z.string(),
}).refine((item) => {
  const path = `/api/papers/${encodeURIComponent(item.paperId)}/highlights/${encodeURIComponent(item.id)}/image`;
  return item.imageUrl === path || item.imageUrl.startsWith(path + "?key=");
}, "剪藏图片地址无效");

const gallery = z.object({
  items: z.array(clip),
  counts: z.object({
    all: count, architecture: count, chart: count, table: count,
    formula: count, other: count, uncaptioned: count,
  }),
  total: count, query: z.string(), clipType: z.union([clipType, z.literal("all")]),
  elapsedMs: z.number().nonnegative(),
});

export interface GalleryQueryParams {
  query?: string;
  clipType?: FigureClipTypeV1 | "all";
  paperId?: string;
  limit?: number;
}

export function buildGalleryQueryPath(params: GalleryQueryParams = {}): string {
  const search = new URLSearchParams();
  const q = params.query?.trim();
  if (q) search.set("q", q);
  search.set("type", params.clipType ?? "all");
  if (params.paperId) search.set("paperId", params.paperId);
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  return `/api/gallery/clips?${search}`;
}

// Only the engine can report a persisted offline fallback. A failed request
// must leave the editor open and the last confirmed library state untouched.
export function fetchGalleryClips(
  params: GalleryQueryParams = {}, signal?: AbortSignal,
): Promise<FigureGalleryResponseV1> {
  return request(buildGalleryQueryPath(params), gallery, "GET", undefined, { signal });
}

export function updateFigureClip(
  id: string, payload: UpdateFigureClipRequestV1,
): Promise<{ clip: FigureClipItemV1 }> {
  return request(`/api/gallery/clips/${encodeURIComponent(id)}`, z.object({ clip }), "PATCH", payload);
}

export function regenerateFigureCaption(
  item: FigureClipItemV1,
): Promise<GenerateFigureCaptionResponseV1> {
  return request(
    `/api/gallery/clips/${encodeURIComponent(item.id)}/caption`,
    z.object({ clip, offlineFallback: z.boolean(), skippedManual: z.boolean().optional() }),
    "POST",
  );
}

export function batchCaptionFigureClips(limit = 8): Promise<BatchCaptionResponseV1> {
  return request("/api/gallery/clips/caption-batch", z.object({
    processed: count, updated: count, skippedManual: count, offlineFallback: z.boolean(),
  }), "POST", { limit });
}

async function blobToPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const url = URL.createObjectURL(blob);
  const image = new Image();
  let canvas: HTMLCanvasElement | undefined;
  try {
    image.src = url;
    await image.decode();
    canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法转换剪藏图片");
    context.drawImage(image, 0, 0);
    const png = await new Promise<Blob | null>((resolve) => canvas!.toBlob(resolve, "image/png"));
    if (!png || png.type !== "image/png") throw new Error("无法转换剪藏图片");
    return png;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    image.src = "";
    URL.revokeObjectURL(url);
  }
}

export async function copyFigureImageToClipboard(
  item: Pick<FigureClipItemV1, "imageUrl" | "paperShortTitle" | "page">,
): Promise<"copied" | "downloaded"> {
  const source = readClipImage(item.imageUrl);
  if (typeof navigator !== "undefined" && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
    // WebKit needs write() in the click task. Supply the decoding promise
    // immediately, before waiting for the authenticated image request.
    const png = source.then(blobToPngBlob);
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      return "copied";
    } catch {
      // A clipboard permission failure may precede image decoding.
      await png.catch(() => undefined);
    }
  }
  const blob = await source;
  const base = item.paperShortTitle.replace(/[^\p{L}\p{N}-]+/gu, "_").slice(0, 36);
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = `${base || "figure"}_p${item.page}.${blob.type === "image/webp" ? "webp" : "png"}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return "downloaded";
}

export function resolveFigureCaption(
  clip: Pick<FigureClipItemV1, "captionEn" | "captionZh" | "captionStatus">,
  locale: Locale = "zh-CN",
): string {
  if (locale === "en-US") {
    const en = clip.captionEn?.trim();
    if (en) return en;
    return clip.captionZh.trim();
  }
  return clip.captionZh.trim();
}

export function formatFigureMetaLine(
  clip: Pick<FigureClipItemV1, "paperShortTitle" | "venue" | "year" | "page">,
  locale: Locale = "zh-CN",
): string {
  const parts = [clip.paperShortTitle];
  const venueYear = [clip.venue, clip.year].filter(Boolean).join(" ");
  if (venueYear) parts.push(venueYear);
  parts.push(locale === "en-US" ? `p. ${clip.page}` : `第 ${clip.page} 页`);
  return parts.join(" · ");
}
