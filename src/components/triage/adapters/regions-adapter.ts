"use client";

import { z } from "zod";
import { regionRect } from "@/shared/reader-regions";
import { annotationToken } from "@/shared/pdf-access";
import type { Paper } from "@/shared";
import type { FigureClipItemV1 } from "@/shared/figure-gallery-v1";
import { libraryFetch } from "@/components/api";

export const READER_REGIONS_API_ENABLED = true;

export type FeedRegionKind = "figure" | "table" | "formula";

export type FeedNormalizedRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type FeedRegionEvidence = {
  page: number;
  text: string;
  rect?: FeedNormalizedRect;
};

export type FeedRegionSource =
  | "reader-regions"
  | "pdf-discovery"
  | "gallery-clip";

export type FeedRegion = {
  id: string;
  paperId: string;
  page: number;
  attachment?: string;
  kind: FeedRegionKind;
  /** Which perspective primarily owns this item */
  bucket: "model" | "experiment" | "formula";
  rect?: FeedNormalizedRect;
  caption: string;
  captionZh?: string;
  captionEn?: string;
  /** Verbatim text/equation/table text from source page */
  text: string;
  /** Extracted table rows when kind === "table" and clean columns were parsed */
  tableRows?: string[][];
  /** Extracted verbatim symbol definitions for formulas */
  symbolNotes?: string[];
  /** Existing gallery clip metadata when sourced from Figure Gallery */
  clipId?: string;
  clipImageUrl?: string;
  noteExcerpt?: string;
  tags?: string[];
  /** Rendered crop blob URL (managed by LRU cache for PDF.js crops) */
  cropImageUrl?: string;
  evidence: FeedRegionEvidence[];
  source: FeedRegionSource;
};

const regionEvidenceSchema = z.object({
  page: z.number().int().positive(),
  text: z.string(),
  rect: regionRect.optional(),
});

const tableRow = z.array(z.object({ text: z.string() }));
const readerRegionItemSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["figure", "table", "formula"]),
  rect: regionRect,
  caption: z.string().default(""),
  text: z.string().default(""),
  evidence: z.array(regionEvidenceSchema).default([]),
  table: z.object({ headers: tableRow, rows: z.array(tableRow) }).optional(),
  symbols: z.array(z.object({ mentions: z.array(regionEvidenceSchema) })).optional(),
});

const readerRegionsResponseSchema = z.object({
  paperId: z.string().min(1),
  page: z.number().int().positive(),
  attachment: z.string().min(1),
  regions: z.array(readerRegionItemSchema),
});

export type ReaderRegionsResponse = z.infer<typeof readerRegionsResponseSchema>;

const EXPERIMENT_FIGURE_RE =
  /\b(performance|accuracy|bleu|rouge|f1|loss|curve|ablation|benchmark|comparison|latency|throughput|speedup|scaling|result|error|roc|auc|precision|recall|distribution|correlation|eval(?:uation)?|dataset|training\s+cost)\b|实验|结果|消融|对比|曲线|准确率|性能|吞吐/i;

export function classifyRegionBucket(
  kind: FeedRegionKind,
  caption: string,
  text: string,
): "model" | "experiment" | "formula" {
  if (kind === "formula") return "formula";
  if (kind === "table") return "experiment";
  const combined = `${caption} ${text}`;
  if (EXPERIMENT_FIGURE_RE.test(combined)) return "experiment";
  return "model";
}

export function mapGalleryClipToFeedRegion(
  clip: FigureClipItemV1,
  attachment?: string,
): FeedRegion {
  const kind: FeedRegionKind =
    clip.clipType === "formula"
      ? "formula"
      : clip.clipType === "table"
        ? "table"
        : "figure";
  const bucket: "model" | "experiment" | "formula" =
    clip.clipType === "formula"
      ? "formula"
      : clip.clipType === "table" || clip.clipType === "chart"
        ? "experiment"
        : "model";

  const caption =
    clip.captionZh.trim() ||
    clip.captionEn?.trim() ||
    clip.noteExcerpt?.trim() ||
    "";

  return {
    id: `clip:${clip.id}`,
    paperId: clip.paperId,
    page: clip.page,
    rect: clip.rect,
    attachment: clip.rect ? attachment : undefined,
    kind,
    bucket,
    caption,
    captionZh: clip.captionZh.trim() || undefined,
    captionEn: clip.captionEn?.trim() || undefined,
    text: clip.noteExcerpt?.trim() || caption,
    clipId: clip.id,
    clipImageUrl: clip.imageUrl,
    noteExcerpt: clip.noteExcerpt,
    tags: clip.tags,
    evidence: caption ? [{ page: clip.page, text: caption }] : [],
    source: "gallery-clip",
  };
}

/**
 * Queries B's `POST /api/reader/regions` for a verified attachment and physical page.
 * Returns `null` when disabled or unavailable (404), or normalized `FeedRegion[]` on 200.
 */
export async function fetchReaderRegionsPage(params: {
  paperId: string;
  page: number;
  attachment: string;
  kind?: FeedRegionKind;
  rect?: FeedNormalizedRect;
  signal?: AbortSignal;
}): Promise<FeedRegion[] | null> {
  if (!READER_REGIONS_API_ENABLED) return null;
  if (!params.attachment.trim() || params.page < 1) return null;

  try {
    const res = await libraryFetch("/api/reader/regions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paperId: params.paperId,
        page: params.page,
        attachment: params.attachment,
        ...(params.kind ? { kind: params.kind } : {}),
        ...(params.rect ? { rect: params.rect } : {}),
      }),
      signal: params.signal,
      timeoutMs: 3000,
    });
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    const parsed = readerRegionsResponseSchema.safeParse(raw);
    if (!parsed.success) return null;
    if (
      parsed.data.paperId !== params.paperId ||
      parsed.data.page !== params.page ||
      parsed.data.attachment !== params.attachment
    ) {
      return null;
    }
    return parsed.data.regions.map((r) => ({
      id: `b:${parsed.data.page}:${r.id}`,
      paperId: parsed.data.paperId,
      page: parsed.data.page,
      attachment: parsed.data.attachment,
      kind: r.kind,
      bucket: classifyRegionBucket(r.kind, r.caption, r.text),
      rect: r.rect,
      caption: r.caption,
      text: r.text,
      tableRows: r.table && [r.table.headers, ...r.table.rows].map(
        (row) => row.map((cell) => cell.text),
      ),
      symbolNotes: r.symbols && [
        ...new Set(r.symbols.flatMap((symbol) =>
          symbol.mentions.filter((m) => m.page === params.page).map((m) => m.text),
        )),
      ].slice(0, 4),
      evidence: r.evidence,
      source: "reader-regions",
    }));
  } catch (error) {
    if (params.signal?.aborted) {
      throw error;
    }
    return null;
  }
}

export function getVerifiedAttachmentToken(
  paper: Pick<Paper, "id" | "pdfPath" | "pdfStatus" | "metadata"> | null | undefined,
): string | undefined {
  if (!paper) return undefined;
  return annotationToken(paper);
}

/**
 * Builds the exact `B.md` deep-link URL to open a paper at a verified page & region.
 * Returns `null` if attachment generation is missing or unverified.
 */
export function buildReaderRegionHref(input: {
  paperId: string;
  page: number;
  inspect: FeedRegionKind;
  attachment?: string;
  rect?: FeedNormalizedRect;
  temporarySessionId?: string;
}): string | null {
  if (
    !input.paperId.trim() ||
    !input.attachment?.trim() ||
    !Number.isSafeInteger(input.page) ||
    input.page < 1
  ) {
    return null;
  }
  const params = new URLSearchParams({
    page: String(input.page),
    inspect: input.inspect,
    attachment: input.attachment.trim(),
  });
  if (input.rect) {
    const f = (n: number) => Math.max(0, Math.min(1, n)).toFixed(4);
    params.set(
      "rect",
      `${f(input.rect.x)},${f(input.rect.y)},${f(input.rect.width)},${f(input.rect.height)}`,
    );
  }
  if (input.temporarySessionId) {
    params.set("temporarySessionId", input.temporarySessionId);
  }
  return `/reader/${encodeURIComponent(input.paperId)}?${params.toString()}`;
}
