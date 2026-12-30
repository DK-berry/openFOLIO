"use client";

import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from "pdfjs-dist";
import type { Paper } from "@/shared";
import { annotationToken } from "@/shared/pdf-access";
import {
  classifyRegionBucket,
  fetchReaderRegionsPage,
  type FeedNormalizedRect,
  type FeedRegion,
} from "./adapters/regions-adapter";

export const MAX_DISCOVERY_PAGES = 14;
export const MAX_DISCOVERY_MS = 4500;
export const MAX_REGIONS_PER_BUCKET = 4;
const DISCOVERY_CACHE_LIMIT = 12;
const CROP_BLOB_CACHE_LIMIT = 48;

export type PdfTextSpan = {
  str: string;
  x: number; // normalized 0..1 left
  y: number; // normalized 0..1 top
  width: number; // normalized 0..1
  height: number; // normalized 0..1
};

export type PdfVisualLine = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  spans: PdfTextSpan[];
};

export type PdfGraphicBox = FeedNormalizedRect & {
  kind: "image" | "vector";
};

export type PageTextExcerpt = {
  page: number;
  text: string;
};

export type PaperTextEvidence = {
  openingExcerpts: PageTextExcerpt[];
  methodExcerpts: PageTextExcerpt[];
  experimentExcerpts: PageTextExcerpt[];
  datasets: string[];
  ablationExcerpts: PageTextExcerpt[];
};

export type DiscoveryResult = {
  status: "ready" | "no_structure" | "error";
  paperId: string;
  attachment: string;
  scannedPages: number;
  totalPages: number;
  elapsedMs: number;
  regions: FeedRegion[];
  textEvidence: PaperTextEvidence;
  errorMessage?: string;
};

type PdfJsModule = typeof import("pdfjs-dist");

let pdfJsPromise: Promise<PdfJsModule> | null = null;
function loadFeedPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = import("pdfjs-dist")
      .then((mod) => {
        if (!mod.GlobalWorkerOptions.workerSrc) {
          mod.GlobalWorkerOptions.workerSrc = new URL(
            "pdfjs-dist/build/pdf.worker.min.mjs",
            import.meta.url,
          ).toString();
        }
        return mod;
      })
      .catch((err: unknown) => {
        pdfJsPromise = null;
        throw err;
      });
  }
  return pdfJsPromise;
}

// Bounded LRU cache for discovered paper results keyed by `${paperId}:${attachment}`
const discoveryCache = new Map<string, DiscoveryResult>();
// Bounded LRU cache for rendered crop blob URLs
const cropBlobCache = new Map<string, string>();

function setDiscoveryCache(key: string, value: DiscoveryResult) {
  discoveryCache.delete(key);
  discoveryCache.set(key, value);
  while (discoveryCache.size > DISCOVERY_CACHE_LIMIT) {
    const oldest = discoveryCache.keys().next().value;
    if (!oldest) break;
    discoveryCache.delete(oldest);
  }
}

function setCropBlobCache(key: string, url: string) {
  cropBlobCache.delete(key);
  cropBlobCache.set(key, url);
  while (cropBlobCache.size > CROP_BLOB_CACHE_LIMIT) {
    const oldest = cropBlobCache.keys().next().value;
    if (!oldest) break;
    const oldUrl = cropBlobCache.get(oldest);
    cropBlobCache.delete(oldest);
    if (oldUrl) {
      try {
        URL.revokeObjectURL(oldUrl);
      } catch {
        // Ignore revoke errors
      }
    }
  }
}

export function getCachedDiscovery(
  paperId: string,
  attachment?: string,
): DiscoveryResult | undefined {
  if (!attachment) return undefined;
  const key = `${paperId}:${attachment}`;
  const hit = discoveryCache.get(key);
  if (!hit) return undefined;
  // Refresh LRU recency
  discoveryCache.delete(key);
  discoveryCache.set(key, hit);
  return hit;
}

export function clearFeedDiscoveryCachesForTests() {
  discoveryCache.clear();
  for (const url of cropBlobCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore
    }
  }
  cropBlobCache.clear();
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function normalizeRect(rect: FeedNormalizedRect): FeedNormalizedRect {
  const x = clamp01(rect.x);
  const y = clamp01(rect.y);
  const right = clamp01(rect.x + rect.width);
  const bottom = clamp01(rect.y + rect.height);
  return {
    x,
    y,
    width: Math.max(0.02, right - x),
    height: Math.max(0.02, bottom - y),
  };
}

/**
 * Groups raw PDF.js text content items into top-to-bottom visual lines with
 * normalized 0..1 top-left coordinates. Exported for pure unit testing.
 */
export function groupTextItemsIntoLines(
  rawItems: ReadonlyArray<{
    str?: string;
    transform?: readonly number[];
    width?: number;
    height?: number;
  }>,
  pageWidth: number,
  pageHeight: number,
): PdfVisualLine[] {
  if (!pageWidth || !pageHeight) return [];
  const spans: PdfTextSpan[] = [];

  for (const item of rawItems) {
    const str = typeof item.str === "string" ? item.str : "";
    if (!str.trim()) continue;
    const t = item.transform;
    if (!t || t.length < 6) continue;
    const fontHeight =
      Math.abs(item.height ?? 0) || Math.hypot(t[2] ?? 0, t[3] ?? 0) || 10;
    const rawW =
      Math.abs(item.width ?? 0) || Math.max(fontHeight * 0.5 * str.length, 4);
    const x = clamp01((t[4] ?? 0) / pageWidth);
    const baselineY = t[5] ?? 0;
    const yTop = clamp01(1 - (baselineY + fontHeight) / pageHeight);
    const width = clamp01(rawW / pageWidth);
    const height = clamp01(fontHeight / pageHeight);
    spans.push({ str, x, y: yTop, width, height });
  }

  spans.sort((a, b) => {
    const dy = a.y - b.y;
    if (Math.abs(dy) > 0.008) return dy;
    return a.x - b.x;
  });

  const lines: PdfVisualLine[] = [];
  for (const span of spans) {
    const last = lines.at(-1);
    const sameRow =
      last && Math.abs(span.y - last.y) <= Math.max(0.009, last.height * 0.65);
    if (sameRow) {
      last.spans.push(span);
      const minX = Math.min(last.x, span.x);
      const maxRight = Math.max(last.x + last.width, span.x + span.width);
      const minY = Math.min(last.y, span.y);
      const maxBottom = Math.max(last.y + last.height, span.y + span.height);
      last.x = minX;
      last.y = minY;
      last.width = maxRight - minX;
      last.height = maxBottom - minY;
    } else {
      lines.push({
        text: span.str.trim(),
        x: span.x,
        y: span.y,
        width: span.width,
        height: span.height,
        spans: [span],
      });
    }
  }

  for (const line of lines) {
    line.spans.sort((a, b) => a.x - b.x);
    let joined = "";
    let prevRight = -1;
    for (const s of line.spans) {
      const piece = s.str.trim();
      if (!piece) continue;
      if (joined) {
        const gap = s.x - prevRight;
        joined += gap > 0.004 ? " " + piece : piece;
      } else {
        joined = piece;
      }
      prevRight = s.x + s.width;
    }
    line.text = joined.replace(/\s+/g, " ").trim();
  }

  return lines.filter((l) => l.text.length > 0);
}

const FIGURE_CAPTION_RE =
  /^(?:Fig(?:ure)?\.?|图|Scheme|Diagram|Chart)\s*([0-9A-Za-z]+(?:[.\-][0-9A-Za-z]+)?)\s*[:.：—–\-]?\s*(.*)$/i;

const TABLE_CAPTION_RE =
  /^(?:Table|Tab\.?|表)\s*([0-9A-Za-z]+(?:[.\-][0-9A-Za-z]+)?)\s*[:.：—–\-]?\s*(.*)$/i;

const EQUATION_NUM_RE = /\(\s*(\d+(?:\.\d+)?)\s*\)\s*$/;

const MATH_SIGNAL_RE =
  /[=≈≤≥≠∑∫∏∇∂∈∀∃∞±×÷→←↦λθσασβγδεηκμνπρτφψωΩΔΣΠ]|(?:\b(?:softmax|argmax|argmin|log|exp|sqrt|concat|norm|attn|attention|multihead|loss|min|max|tr|det)\s*\()|(?:\b[A-Za-z](?:_[A-Za-z0-9{}]+|\^[A-Za-z0-9{}]+))|(?:[A-Za-z0-9)]\s*\/\s*[A-Za-z0-9(])/;

const SYMBOL_DEF_RE =
  /^(?:where|here|in which|denotes|with\s+[A-Za-z]|其中|式中|这里)/i;

function mergeAdjacentGraphicBoxes(
  boxes: readonly PdfGraphicBox[],
): PdfGraphicBox[] {
  const valid = boxes.filter(
    (b) => b.width >= 0.08 && b.height >= 0.025 && b.width <= 0.98 && b.height <= 0.85,
  );
  if (valid.length <= 1) return valid;

  const merged: PdfGraphicBox[] = [];
  const used = new Array<boolean>(valid.length).fill(false);

  for (let i = 0; i < valid.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let cur = { ...valid[i]! };
    let grew = true;
    while (grew) {
      grew = false;
      for (let j = 0; j < valid.length; j++) {
        if (used[j]) continue;
        const other = valid[j]!;
        const padX = 0.04;
        const padY = 0.04;
        const overlapsX =
          cur.x - padX <= other.x + other.width &&
          other.x - padX <= cur.x + cur.width;
        const overlapsY =
          cur.y - padY <= other.y + other.height &&
          other.y - padY <= cur.y + cur.height;
        if (overlapsX && overlapsY) {
          const nx = Math.min(cur.x, other.x);
          const ny = Math.min(cur.y, other.y);
          const nr = Math.max(cur.x + cur.width, other.x + other.width);
          const nb = Math.max(cur.y + cur.height, other.y + other.height);
          // Avoid merging across nearly the entire page height
          if (nb - ny <= 0.72) {
            cur = {
              x: nx,
              y: ny,
              width: nr - nx,
              height: nb - ny,
              kind: cur.kind === "image" || other.kind === "image" ? "image" : "vector",
            };
            used[j] = true;
            grew = true;
          }
        }
      }
    }
    merged.push(cur);
  }
  return merged;
}

function hasTabularColumnGap(line: PdfVisualLine): boolean {
  if (line.spans.length < 2) return false;
  for (let i = 1; i < line.spans.length; i++) {
    const prev = line.spans[i - 1]!;
    const curr = line.spans[i]!;
    if (curr.x - (prev.x + prev.width) >= 0.032) return true;
  }
  return false;
}

function collectCaptionLines(
  lines: readonly PdfVisualLine[],
  startIdx: number,
): { text: string; endIdx: number; rect: FeedNormalizedRect } {
  const first = lines[startIdx]!;
  let text = first.text;
  let endIdx = startIdx;
  let minX = first.x;
  let maxR = first.x + first.width;
  const minY = first.y;
  let maxB = first.y + first.height;

  for (let i = startIdx + 1; i < Math.min(lines.length, startIdx + 4); i++) {
    const next = lines[i]!;
    const gap = next.y - maxB;
    if (gap < -0.005 || gap > 0.022) break;
    if (hasTabularColumnGap(next)) break;
    if (/[.。:：]\s*$/.test(text) && next.text.split(/\s+/).length <= 5) break;
    if (
      FIGURE_CAPTION_RE.test(next.text) ||
      TABLE_CAPTION_RE.test(next.text) ||
      /^\d+(?:\.\d+)*\s+[A-Z]/.test(next.text) ||
      EQUATION_NUM_RE.test(next.text)
    ) {
      break;
    }
    if (Math.abs(next.x - first.x) > 0.12) break;
    text += " " + next.text;
    endIdx = i;
    minX = Math.min(minX, next.x);
    maxR = Math.max(maxR, next.x + next.width);
    maxB = Math.max(maxB, next.y + next.height);
  }

  return {
    text: text.replace(/\s+/g, " ").trim(),
    endIdx,
    rect: normalizeRect({
      x: minX,
      y: minY,
      width: maxR - minX,
      height: maxB - minY,
    }),
  };
}

function extractTableRowsFromLines(
  bodyLines: readonly PdfVisualLine[],
): string[][] | undefined {
  if (bodyLines.length < 2) return undefined;
  const rows: string[][] = [];
  for (const line of bodyLines.slice(0, 12)) {
    if (line.spans.length >= 2) {
      // Cluster spans separated by a noticeable column gap
      const cells: string[] = [];
      let cur = line.spans[0]!.str.trim();
      let prevRight = line.spans[0]!.x + line.spans[0]!.width;
      for (let i = 1; i < line.spans.length; i++) {
        const span = line.spans[i]!;
        const gap = span.x - prevRight;
        if (gap >= 0.022) {
          if (cur) cells.push(cur);
          cur = span.str.trim();
        } else {
          cur += (gap > 0.004 ? " " : "") + span.str.trim();
        }
        prevRight = Math.max(prevRight, span.x + span.width);
      }
      if (cur) cells.push(cur);
      if (cells.length >= 2) rows.push(cells);
    }
  }
  if (rows.length < 2) return undefined;
  const maxCols = Math.max(...rows.map((r) => r.length));
  if (maxCols < 2 || maxCols > 10) return undefined;
  return rows.map((r) =>
    r.length === maxCols
      ? r
      : [...r, ...Array<string>(maxCols - r.length).fill("")],
  );
}

// A line break can put a cross-reference at the left edge of a column.
// Check the preceding prose in that column, even when the other column
// contributes spans at the same height.
function continuesReference(previous: PdfVisualLine | undefined, line: PdfVisualLine) {
  if (!previous || line.y - previous.y > line.height * 1.6) return false;
  const start = previous.spans.findIndex((span) => Math.abs(span.x - line.x) < 0.02);
  if (start < 0) return false;
  const first = previous.spans[start]!;
  if (Math.abs(first.height - line.height) > line.height * 0.25) return false;
  let text = first.str;
  for (let i = start + 1; i < previous.spans.length; i++) {
    const prior = previous.spans[i - 1]!;
    const next = previous.spans[i]!;
    if (next.x - prior.x - prior.width > 0.03) break;
    text += " " + next.str;
  }
  return /(?:\b(?:see|in|from|on|to|of|by|as|compare|cf\.)|参见|见|如|示于|列于)\s*$/iu.test(text);
}

/**
 * Pure structural region detector operating on normalized page lines and
 * graphic bounding boxes. Exported for direct Vitest verification.
 */
export function detectPageRegionsFromLayout(params: {
  page: number;
  lines: readonly PdfVisualLine[];
  graphicBoxes: readonly PdfGraphicBox[];
  paperId: string;
  attachment: string;
}): FeedRegion[] {
  const { page, lines, paperId, attachment } = params;
  const clusters = mergeAdjacentGraphicBoxes(params.graphicBoxes);
  const regions: FeedRegion[] = [];
  const usedLineIndices = new Set<number>();

  // 1. Detect Figures (anchored by Figure/Fig. captions + graphic clusters)
  for (let i = 0; i < lines.length; i++) {
    if (usedLineIndices.has(i)) continue;
    const line = lines[i]!;
    const figMatch = FIGURE_CAPTION_RE.exec(line.text);
    if (!figMatch || continuesReference(lines[i - 1], line)) continue;
    // Ignore inline cross-references like "Figure 1 shows..." when it's mid-paragraph prose
    const afterLabel = figMatch[2]?.trim() ?? "";
    const hasDelimiter =
      /^(?:Fig(?:ure)?\.?|图|Scheme|Diagram|Chart)\s*[0-9A-Za-z]+(?:[.\-][0-9A-Za-z]+)?\s*[:.：—–\-]/i.test(
        line.text,
      );
    if (!hasDelimiter && /^(?:shows?|illustrates?|presents?|depicts?|compares?|demonstrates?|in\s+the)\b/i.test(afterLabel)) {
      continue;
    }

    const cap = collectCaptionLines(lines, i);
    for (let k = i; k <= cap.endIdx; k++) usedLineIndices.add(k);

    // Prefer a graphic cluster situated immediately above the caption
    const aboveCluster = clusters
      .filter(
        (b) =>
          b.y + b.height <= cap.rect.y + 0.03 &&
          cap.rect.y - (b.y + b.height) <= 0.14 &&
          b.height >= 0.08 &&
          b.width >= 0.22,
      )
      .sort((a, b) => b.width * b.height - a.width * a.height)[0];

    const belowCluster = !aboveCluster
      ? clusters
          .filter(
            (b) =>
              b.y >= cap.rect.y + cap.rect.height - 0.02 &&
              b.y - (cap.rect.y + cap.rect.height) <= 0.1 &&
              b.height >= 0.08 &&
              b.width >= 0.22,
          )
          .sort((a, b) => b.width * b.height - a.width * a.height)[0]
      : undefined;

    const matchedBox = aboveCluster ?? belowCluster;
    let rect: FeedNormalizedRect;
    if (matchedBox) {
      const minX = Math.min(matchedBox.x, cap.rect.x) - 0.015;
      const minY = Math.min(matchedBox.y, cap.rect.y) - 0.015;
      const maxR =
        Math.max(
          matchedBox.x + matchedBox.width,
          cap.rect.x + cap.rect.width,
        ) + 0.015;
      const maxB =
        Math.max(
          matchedBox.y + matchedBox.height,
          cap.rect.y + cap.rect.height,
        ) + 0.015;
      rect = normalizeRect({
        x: minX,
        y: minY,
        width: maxR - minX,
        height: maxB - minY,
      });
    } else {
      // Fallback: walk upward past internal diagram labels (short non-sentence text)
      // until hitting a real section heading or full body prose line.
      let topY = Math.max(0.04, cap.rect.y - 0.34);
      for (let k = i - 1; k >= 0; k--) {
        const cand = lines[k]!;
        if (cap.rect.y - (cand.y + cand.height) > 0.42) break;
        const isSectionHeading = /^\d+(?:\.\d+)*\.?\s+[A-Z]/.test(cand.text);
        const isProseSentence =
          cand.text.length >= 52 && /[.!?。！？:：]\s*$/.test(cand.text);
        const isOtherCaption =
          FIGURE_CAPTION_RE.test(cand.text) || TABLE_CAPTION_RE.test(cand.text);
        if (isSectionHeading || isProseSentence || isOtherCaption) {
          topY = Math.max(0.04, cand.y + cand.height + 0.01);
          break;
        }
      }
      const bottomY = cap.rect.y + cap.rect.height + 0.015;
      rect = normalizeRect({
        x: Math.max(0.04, Math.min(cap.rect.x, 0.09) - 0.015),
        y: topY,
        width: Math.min(0.92, Math.max(cap.rect.width, 0.82) + 0.03),
        height: Math.max(0.14, bottomY - topY),
      });
    }

    const bucket = classifyRegionBucket("figure", cap.text, cap.text);
    regions.push({
      id: `disc:p${page}:fig:${figMatch[1] ?? i}`,
      paperId,
      page,
      attachment,
      kind: "figure",
      bucket,
      rect,
      caption: cap.text,
      text: cap.text,
      evidence: [{ page, text: cap.text, rect }],
      source: "pdf-discovery",
    });
  }

  // 2. Detect Tables (anchored by Table/Tab. captions + rows below)
  for (let i = 0; i < lines.length; i++) {
    if (usedLineIndices.has(i)) continue;
    const line = lines[i]!;
    const tabMatch = TABLE_CAPTION_RE.exec(line.text);
    if (!tabMatch || continuesReference(lines[i - 1], line)) continue;
    const afterLabel = tabMatch[2]?.trim() ?? "";
    const hasDelimiter =
      /^(?:Table|Tab\.?|表)\s*[0-9A-Za-z]+(?:[.\-][0-9A-Za-z]+)?\s*[:.：—–\-]/i.test(
        line.text,
      );
    if (!hasDelimiter && /^(?:shows?|lists?|reports?|summarizes?|presents?|compares?)\b/i.test(afterLabel)) {
      continue;
    }

    const cap = collectCaptionLines(lines, i);
    for (let k = i; k <= cap.endIdx; k++) usedLineIndices.add(k);

    // Gather table body lines immediately below the caption
    const bodyLines: PdfVisualLine[] = [];
    let lastBottom = cap.rect.y + cap.rect.height;
    for (let j = cap.endIdx + 1; j < lines.length; j++) {
      const candidate = lines[j]!;
      const gap = candidate.y - lastBottom;
      if (gap > 0.065) break;
      if (
        FIGURE_CAPTION_RE.test(candidate.text) ||
        TABLE_CAPTION_RE.test(candidate.text) ||
        /^\d+(?:\.\d+)*\s+[A-Z]/.test(candidate.text)
      ) {
        break;
      }
      // Stop if we hit a dense narrative prose sentence after collecting table rows
      if (
        bodyLines.length >= 2 &&
        candidate.spans.length === 1 &&
        candidate.text.length > 76 &&
        /[.。]$/.test(candidate.text)
      ) {
        break;
      }
      bodyLines.push(candidate);
      usedLineIndices.add(j);
      lastBottom = candidate.y + candidate.height;
      if (bodyLines.length >= 16) break;
    }

    const belowCluster = clusters.find(
      (b) =>
        b.y >= cap.rect.y - 0.02 &&
        b.y <= cap.rect.y + cap.rect.height + 0.08 &&
        b.width >= 0.25,
    );

    const allTableRects: FeedNormalizedRect[] = [
      cap.rect,
      ...bodyLines.map((l) => ({
        x: l.x,
        y: l.y,
        width: l.width,
        height: l.height,
      })),
      ...(belowCluster ? [belowCluster] : []),
    ];
    const minX = Math.min(...allTableRects.map((r) => r.x)) - 0.018;
    const minY = Math.min(...allTableRects.map((r) => r.y)) - 0.015;
    const maxR = Math.max(...allTableRects.map((r) => r.x + r.width)) + 0.018;
    const maxB = Math.max(...allTableRects.map((r) => r.y + r.height)) + 0.022;
    const rect = normalizeRect({
      x: minX,
      y: minY,
      width: Math.max(0.35, maxR - minX),
      height: Math.max(0.1, maxB - minY),
    });

    const tableRows = extractTableRowsFromLines(bodyLines);
    const bodyText = bodyLines
      .map((l) => l.text)
      .join("\n")
      .slice(0, 1200);

    regions.push({
      id: `disc:p${page}:tab:${tabMatch[1] ?? i}`,
      paperId,
      page,
      attachment,
      kind: "table",
      bucket: "experiment",
      rect,
      caption: cap.text,
      text: bodyText || cap.text,
      tableRows,
      evidence: [{ page, text: cap.text, rect }],
      source: "pdf-discovery",
    });
  }

  // 3. Detect Display Equations / Formulas
  for (let i = 0; i < lines.length; i++) {
    if (usedLineIndices.has(i)) continue;
    const line = lines[i]!;
    if (line.text.length < 6 || line.text.length > 220) continue;

    const eqNumMatch = EQUATION_NUM_RE.exec(line.text);
    const hasMath = MATH_SIGNAL_RE.test(line.text);
    const looksCenteredDisplay =
      !eqNumMatch &&
      hasMath &&
      line.text.includes("=") &&
      line.x >= 0.12 &&
      line.width <= 0.78 &&
      !/[.!?]\s+[A-Z]/.test(line.text) &&
      line.text.split(/\s+/).length <= 20;

    if (!((eqNumMatch && hasMath) || looksCenteredDisplay)) continue;
    usedLineIndices.add(i);

    const enclosingBox = clusters.find(
      (b) =>
        b.y <= line.y + 0.01 &&
        b.y + b.height >= line.y + line.height - 0.01 &&
        b.height <= 0.18 &&
        b.x <= line.x + 0.02,
    );

    const rect = enclosingBox
      ? normalizeRect({
          x: enclosingBox.x - 0.012,
          y: enclosingBox.y - 0.012,
          width: enclosingBox.width + 0.024,
          height: enclosingBox.height + 0.024,
        })
      : normalizeRect({
          x: Math.max(0.05, line.x - 0.04),
          y: Math.max(0.02, line.y - 0.024),
          width: Math.min(0.9, line.width + 0.08),
          height: Math.max(0.065, line.height + 0.048),
        });

    const symbolNotes: string[] = [];
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const next = lines[j]!;
      if (next.y - (line.y + line.height) > 0.08) break;
      if (symbolNotes.length === 0) {
        if (!SYMBOL_DEF_RE.test(next.text)) break;
        symbolNotes.push(next.text);
        // If this single line already ends a complete sentence, don't bleed into the next paragraph
        if (/[.。]\s*$/.test(next.text)) break;
      } else {
        if (next.y - (lines[j - 1]!.y + lines[j - 1]!.height) > 0.022) break;
        if (/[:：]\s*$/.test(next.text)) break;
        symbolNotes.push(next.text);
        if (/[.。]\s*$/.test(next.text) || symbolNotes.length >= 2) break;
      }
    }

    const eqLabel = eqNumMatch?.[1] ? `(${eqNumMatch[1]})` : "";
    const cleanFormula = line.text.replace(EQUATION_NUM_RE, "").trim();
    const caption = eqLabel
      ? `Eq. ${eqLabel}: ${cleanFormula}`
      : cleanFormula;

    regions.push({
      id: `disc:p${page}:eq:${eqNumMatch?.[1] ?? i}`,
      paperId,
      page,
      attachment,
      kind: "formula",
      bucket: "formula",
      rect,
      caption,
      text: line.text,
      symbolNotes: symbolNotes.length ? symbolNotes : undefined,
      evidence: [
        { page, text: line.text, rect },
        ...symbolNotes.map((note) => ({ page, text: note })),
      ],
      source: "pdf-discovery",
    });
  }

  return regions;
}

const KNOWN_BENCHMARK_RE =
  /\b(WMT\s*\d{2,4}|ImageNet|CIFAR-?\d+|MNIST|GLUE|SuperGLUE|MMLU|GSM8K|MATH|HumanEval|MBPP|SQuAD(?:\s*v?\d(?:\.\d)?)?|MS\s*COCO|COCO|VOC|WikiText-?\d+|Penn\s+Treebank|newstest\d{2,4}|ERA5|MIMIC-?(?:III|IV)|PubMed|BEIR|MTEB|LongBench|Needle\s+in\s+a\s+Haystack|HellaSwag|ARC|TruthfulQA|LibriSpeech|Kinetics)\b/gi;

export function extractPaperTextEvidence(
  pages: ReadonlyArray<{ page: number; lines: readonly PdfVisualLine[] }>,
): PaperTextEvidence {
  const openingExcerpts: PageTextExcerpt[] = [];
  const methodExcerpts: PageTextExcerpt[] = [];
  const experimentExcerpts: PageTextExcerpt[] = [];
  const ablationExcerpts: PageTextExcerpt[] = [];
  const datasetSet = new Set<string>();

  for (const { page, lines } of pages) {
    const full = lines.map((l) => l.text).join(" ");
    for (const m of full.matchAll(KNOWN_BENCHMARK_RE)) {
      if (m[0]) datasetSet.add(m[0].replace(/\s+/g, " ").trim());
      if (datasetSet.size >= 8) break;
    }

    const sentences = full
      .split(/(?<=[.!?。！？])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 28 && s.length <= 320);

    for (const s of sentences) {
      if (page <= 2 && openingExcerpts.length < 3 && s.length >= 42) {
        openingExcerpts.push({ page, text: s });
      }
      if (
        methodExcerpts.length < 3 &&
        /\b(architecture|encoder|decoder|mechanism|module|framework|pipeline|we\s+propose|algorithm|projection)\b|架构|模型|机制|框架/i.test(
          s,
        ) &&
        !FIGURE_CAPTION_RE.test(s)
      ) {
        methodExcerpts.push({ page, text: s });
      }
      if (
        ablationExcerpts.length < 3 &&
        /\b(ablation|variant|without\s+[a-z]+|removing\s+[a-z]+|single-head|baseline|compared\s+to|outperforms)\b|消融|变体|基线|对比/i.test(
          s,
        )
      ) {
        ablationExcerpts.push({ page, text: s });
      }
      if (
        experimentExcerpts.length < 3 &&
        /\b(evaluat|experiment|benchmark|dataset|achieves?|bleu|accuracy|f1|auc|rmse|speedup|ppl|perplexity|\d+(?:\.\d+)?%)\b|实验|数据集|评测|指标/i.test(
          s,
        ) &&
        !TABLE_CAPTION_RE.test(s)
      ) {
        experimentExcerpts.push({ page, text: s });
      }
    }
  }

  return {
    openingExcerpts,
    methodExcerpts,
    experimentExcerpts,
    datasets: [...datasetSet],
    ablationExcerpts,
  };
}

function multiplyMatrix(
  m1: readonly number[],
  m2: readonly number[],
): number[] {
  return [
    m1[0]! * m2[0]! + m1[2]! * m2[1]!,
    m1[1]! * m2[0]! + m1[3]! * m2[1]!,
    m1[0]! * m2[2]! + m1[2]! * m2[3]!,
    m1[1]! * m2[2]! + m1[3]! * m2[3]!,
    m1[0]! * m2[4]! + m1[2]! * m2[5]! + m1[4]!,
    m1[1]! * m2[4]! + m1[3]! * m2[5]! + m1[5]!,
  ];
}

function transformPoint(m: readonly number[], x: number, y: number): [number, number] {
  return [m[0]! * x + m[2]! * y + m[4]!, m[1]! * x + m[3]! * y + m[5]!];
}

export type PdfOpsMap = Pick<
  PdfJsModule["OPS"],
  | "save"
  | "restore"
  | "transform"
  | "paintImageXObject"
  | "paintInlineImageXObject"
  | "paintImageMaskXObject"
  | "rectangle"
  | "constructPath"
>;

/**
 * Extracts normalized graphic bounding boxes from a PDF.js operator list,
 * including PDF.js v5/v6 typed-array (`Float32Array`) constructPath bounds.
 * Exported for pure unit testing.
 */
export function extractGraphicBoxesFromOpList(
  opList: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> },
  OPS: PdfOpsMap,
  pageWidth: number,
  pageHeight: number,
): PdfGraphicBox[] {
  const boxes: PdfGraphicBox[] = [];
  const stack: number[][] = [];
  let ctm = [1, 0, 0, 1, 0, 0];

  const pushBox = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    kind: "image" | "vector",
  ) => {
    const p1 = transformPoint(ctm, x0, y0);
    const p2 = transformPoint(ctm, x1, y0);
    const p3 = transformPoint(ctm, x1, y1);
    const p4 = transformPoint(ctm, x0, y1);
    const xs = [p1[0], p2[0], p3[0], p4[0]];
    const ys = [p1[1], p2[1], p3[1], p4[1]];
    const minX = clamp01(Math.min(...xs) / pageWidth);
    const maxX = clamp01(Math.max(...xs) / pageWidth);
    const minY = clamp01(1 - Math.max(...ys) / pageHeight);
    const maxY = clamp01(1 - Math.min(...ys) / pageHeight);
    const w = maxX - minX;
    const h = maxY - minY;
    if (w >= 0.05 && h >= 0.02 && w <= 0.96 && h <= 0.85) {
      boxes.push({ x: minX, y: minY, width: w, height: h, kind });
    }
  };

  const fns = opList.fnArray;
  const args = opList.argsArray;
  const limit = Math.min(fns.length, 40_000);

  for (let i = 0; i < limit; i++) {
    const fn = fns[i];
    const arg = args[i] as unknown[];
    if (fn === OPS.save) {
      stack.push([...ctm]);
    } else if (fn === OPS.restore) {
      const prev = stack.pop();
      if (prev) ctm = prev;
    } else if (fn === OPS.transform && Array.isArray(arg) && arg.length >= 6) {
      ctm = multiplyMatrix(ctm, arg as number[]);
    } else if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageMaskXObject
    ) {
      pushBox(0, 0, 1, 1, "image");
    } else if (fn === OPS.rectangle && Array.isArray(arg) && arg.length >= 4) {
      const [rx, ry, rw, rh] = arg as number[];
      pushBox(rx!, ry!, rx! + rw!, ry! + rh!, "vector");
    } else if (fn === OPS.constructPath && Array.isArray(arg)) {
      // PDF.js v5/v6 packs constructPath as [op, [Float32Array], Float32Array(4) minMax]
      const minMax = arg[2] as ArrayLike<number> | undefined;
      if (
        minMax &&
        (Array.isArray(minMax) || ArrayBuffer.isView(minMax)) &&
        minMax.length >= 4
      ) {
        const x0 = Number(minMax[0]);
        const y0 = Number(minMax[1]);
        const x1 = Number(minMax[2]);
        const y1 = Number(minMax[3]);
        if (
          Number.isFinite(x0) &&
          Number.isFinite(y0) &&
          Number.isFinite(x1) &&
          Number.isFinite(y1)
        ) {
          pushBox(x0, y0, x1, y1, "vector");
        }
      }
    }
  }

  return boxes;
}

async function extractGraphicBoxes(
  pdfPage: PDFPageProxy,
  OPS: PdfJsModule["OPS"],
  pageWidth: number,
  pageHeight: number,
): Promise<PdfGraphicBox[]> {
  const opList = await pdfPage.getOperatorList();
  return extractGraphicBoxesFromOpList(opList, OPS, pageWidth, pageHeight);
}

async function renderRegionCropsForPage(params: {
  pdfPage: PDFPageProxy;
  regions: FeedRegion[];
  attachment: string;
  signal: AbortSignal;
}): Promise<void> {
  const { pdfPage, regions, attachment, signal } = params;
  const toRender = regions.filter((r) => {
    if (!r.rect) return false;
    const key = `${attachment}:${r.page}:${r.rect.x.toFixed(3)},${r.rect.y.toFixed(3)},${r.rect.width.toFixed(3)},${r.rect.height.toFixed(3)}`;
    const cached = cropBlobCache.get(key);
    if (cached) {
      r.cropImageUrl = cached;
      return false;
    }
    return true;
  });
  if (toRender.length === 0) return;

  signal.throwIfAborted();
  const base = pdfPage.getViewport({ scale: 1 });
  const scale = Math.min(2.2, Math.max(1.4, 1360 / Math.max(base.width, 1)));
  const viewport = pdfPage.getViewport({ scale });

  const pageCanvas = document.createElement("canvas");
  pageCanvas.width = Math.ceil(viewport.width);
  pageCanvas.height = Math.ceil(viewport.height);

  let renderTask: RenderTask | undefined;
  const onAbort = () => {
    renderTask?.cancel();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    renderTask = pdfPage.render({ canvas: pageCanvas, viewport });
    await renderTask.promise;
    signal.throwIfAborted();

    for (const region of toRender) {
      const rect = region.rect;
      if (!rect) continue;
      const sx = Math.max(0, Math.floor(rect.x * pageCanvas.width));
      const sy = Math.max(0, Math.floor(rect.y * pageCanvas.height));
      const sw = Math.max(
        16,
        Math.min(pageCanvas.width - sx, Math.ceil(rect.width * pageCanvas.width)),
      );
      const sh = Math.max(
        16,
        Math.min(pageCanvas.height - sy, Math.ceil(rect.height * pageCanvas.height)),
      );

      const crop = document.createElement("canvas");
      crop.width = sw;
      crop.height = sh;
      const ctx = crop.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, sw, sh);
        ctx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
        const blob = await new Promise<Blob | null>((resolve) =>
          crop.toBlob(resolve, "image/png"),
        );
        crop.width = 0;
        crop.height = 0;
        if (blob && !signal.aborted) {
          const url = URL.createObjectURL(blob);
          const key = `${attachment}:${region.page}:${rect.x.toFixed(3)},${rect.y.toFixed(3)},${rect.width.toFixed(3)},${rect.height.toFixed(3)}`;
          setCropBlobCache(key, url);
          region.cropImageUrl = url;
        }
      } else {
        crop.width = 0;
        crop.height = 0;
      }
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    pageCanvas.width = 0;
    pageCanvas.height = 0;
  }
}

/**
 * Bounded, abortable, on-demand discovery of original figures, tables, and
 * formulas from a newly imported (unclipped) or saved local PDF.
 * Never scans the whole library; only runs for the active visible paper.
 */
export function canContinueDiscovery(result?: DiscoveryResult | null) {
  return Boolean(result && result.status !== "error" && result.scannedPages > 0 &&
    result.scannedPages < Math.min(result.totalPages, MAX_DISCOVERY_PAGES));
}

function combineEvidence(previous: PaperTextEvidence, next: PaperTextEvidence): PaperTextEvidence {
  return {
    openingExcerpts: [...previous.openingExcerpts, ...next.openingExcerpts].slice(0, 3),
    methodExcerpts: [...previous.methodExcerpts, ...next.methodExcerpts].slice(0, 3),
    experimentExcerpts: [...previous.experimentExcerpts, ...next.experimentExcerpts].slice(0, 3),
    ablationExcerpts: [...previous.ablationExcerpts, ...next.ablationExcerpts].slice(0, 3),
    datasets: [...new Set([...previous.datasets, ...next.datasets])].slice(0, 8),
  };
}

export async function discoverPaperRegions(params: {
  paper: Pick<Paper, "id" | "pdfPath" | "pdfStatus" | "metadata">;
  session: string;
  signal: AbortSignal;
  resume?: DiscoveryResult;
}): Promise<DiscoveryResult | null> {
  const { paper, session, signal } = params;
  const attachment = annotationToken(paper);
  if (!attachment || paper.pdfStatus !== "ready") return null;

  const cacheKey = `${paper.id}:${attachment}`;
  const cached = getCachedDiscovery(paper.id, attachment);
  const previous = params.resume?.paperId === paper.id && params.resume.attachment === attachment &&
    canContinueDiscovery(params.resume) ? params.resume : undefined;
  if (cached && (!previous || cached.scannedPages > previous.scannedPages)) return cached;

  const sha =
    typeof paper.metadata.pdfSha256 === "string"
      ? paper.metadata.pdfSha256
      : null;
  if (!sha) return null;

  const startedAt = performance.now();
  let loadingTask: PDFDocumentLoadingTask | undefined;
  let doc: PDFDocumentProxy | undefined;

  const onAbort = () => {
    void loadingTask?.destroy().catch(() => undefined);
  };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    const pdfjs = await loadFeedPdfJs();
    signal.throwIfAborted();

    loadingTask = pdfjs.getDocument({
      url: `/api/papers/${encodeURIComponent(paper.id)}/pdf?v=${encodeURIComponent(sha)}`,
      httpHeaders: { "X-Library-Session": session },
      disableAutoFetch: true,
      disableStream: true,
      verbosity: pdfjs.VerbosityLevel.ERRORS,
    });

    doc = await loadingTask.promise;
    signal.throwIfAborted();

    const totalPages = doc.numPages;
    const scanLimit = Math.min(totalPages, MAX_DISCOVERY_PAGES);
    const allRegions: FeedRegion[] = [...(previous?.regions ?? [])];
    const scannedPageLines: Array<{ page: number; lines: PdfVisualLine[] }> = [];
    const bucketCounts = { model: 0, experiment: 0, formula: 0 };
    for (const region of allRegions) bucketCounts[region.bucket]++;
    const startPage = previous?.scannedPages ?? 0;
    let scannedPages = startPage;

    for (let pageNum = startPage + 1; pageNum <= scanLimit; pageNum++) {
      signal.throwIfAborted();
      if (performance.now() - startedAt > MAX_DISCOVERY_MS && scannedPages >= Math.max(2, startPage + 1)) {
        break;
      }

      const pdfPage = await doc.getPage(pageNum);
      scannedPages = pageNum;
      try {
        signal.throwIfAborted();
        const viewport = pdfPage.getViewport({ scale: 1 });
        const textContent = await pdfPage.getTextContent();
        signal.throwIfAborted();

        const lines = groupTextItemsIntoLines(
          textContent.items as ReadonlyArray<{
            str?: string;
            transform?: readonly number[];
            width?: number;
            height?: number;
          }>,
          viewport.width,
          viewport.height,
        );
        scannedPageLines.push({ page: pageNum, lines });

        let pageRegions = await fetchReaderRegionsPage({
          paperId: paper.id,
          page: pageNum,
          attachment,
          signal,
        });
        signal.throwIfAborted();

        if (!pageRegions || pageRegions.length === 0) {
          const graphicBoxes = await extractGraphicBoxes(
            pdfPage,
            pdfjs.OPS,
            viewport.width,
            viewport.height,
          );
          signal.throwIfAborted();
          pageRegions = detectPageRegionsFromLayout({
            page: pageNum,
            lines,
            graphicBoxes,
            paperId: paper.id,
            attachment,
          });
        }

        // Respect per-bucket cap so memory and render time stay bounded
        const kept: FeedRegion[] = [];
        for (const r of pageRegions) {
          if (bucketCounts[r.bucket] >= MAX_REGIONS_PER_BUCKET) continue;
          bucketCounts[r.bucket] += 1;
          kept.push(r);
        }

        if (kept.length > 0) {
          await renderRegionCropsForPage({
            pdfPage,
            regions: kept,
            attachment,
            signal,
          });
          allRegions.push(...kept);
        }
      } finally {
        pdfPage.cleanup();
      }
    }

    signal.throwIfAborted();
    const textEvidence = extractPaperTextEvidence(scannedPageLines);
    const result: DiscoveryResult = {
      status: allRegions.length > 0 ? "ready" : "no_structure",
      paperId: paper.id,
      attachment,
      scannedPages,
      totalPages,
      elapsedMs: (previous?.elapsedMs ?? 0) + Math.round(performance.now() - startedAt),
      regions: allRegions,
      textEvidence: previous ? combineEvidence(previous.textEvidence, textEvidence) : textEvidence,
    };
    setDiscoveryCache(cacheKey, result);
    return result;
  } catch (error) {
    if (
      signal.aborted ||
      (error instanceof DOMException && error.name === "AbortError")
    ) {
      return null;
    }
    return {
      status: "error",
      paperId: paper.id,
      attachment,
      scannedPages: 0,
      totalPages: 0,
      elapsedMs: Math.round(performance.now() - startedAt),
      regions: [],
      textEvidence: {
        openingExcerpts: [],
        methodExcerpts: [],
        experimentExcerpts: [],
        datasets: [],
        ablationExcerpts: [],
      },
      errorMessage:
        error instanceof Error ? error.message : "PDF inspection failed",
    };
  } finally {
    signal.removeEventListener("abort", onAbort);
    void loadingTask?.destroy().catch(() => undefined);
  }
}
