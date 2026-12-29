/**
 * Pure geometry and text utilities for TurnScrollbar and HorizontalThinScrollbar.
 * Kept framework-free so every invariant can be verified directly in unit tests.
 */

export type ThumbMetricsInput = Readonly<{
  viewportSize: number;
  contentSize: number;
  scrollOffset: number;
  trackSize: number;
  minThumb?: number;
  maxRatio?: number;
}>;

export type ThumbMetrics = Readonly<{
  scrollable: boolean;
  thumbSize: number;
  thumbOffset: number;
  maxScroll: number;
  progress: number;
}>;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Computes floating thin-scrollbar thumb geometry.
 * Enforces thumbSize <= trackSize * maxRatio (default 40%) and >= minThumb (default 32px),
 * capped by trackSize when the container itself is shorter than minThumb.
 */
export function computeThumbMetrics(input: ThumbMetricsInput): ThumbMetrics {
  const {
    viewportSize,
    contentSize,
    scrollOffset,
    trackSize,
    minThumb = 32,
    maxRatio = 0.4,
  } = input;

  if (
    !Number.isFinite(viewportSize) ||
    !Number.isFinite(contentSize) ||
    !Number.isFinite(trackSize) ||
    viewportSize <= 0 ||
    trackSize <= 0 ||
    contentSize <= viewportSize + 1
  ) {
    return {
      scrollable: false,
      thumbSize: 0,
      thumbOffset: 0,
      maxScroll: 0,
      progress: 0,
    };
  }

  const maxScroll = Math.max(1, contentSize - viewportSize);
  const rawThumb = (viewportSize / contentSize) * trackSize;
  const effectiveMin = Math.min(minThumb, trackSize);
  const effectiveMax = Math.max(effectiveMin, trackSize * maxRatio);
  const thumbSize = clamp(rawThumb, effectiveMin, Math.min(trackSize, effectiveMax));
  const progress = clamp(scrollOffset / maxScroll, 0, 1);
  const travel = Math.max(0, trackSize - thumbSize);
  const thumbOffset = progress * travel;

  return {
    scrollable: true,
    thumbSize,
    thumbOffset,
    maxScroll,
    progress,
  };
}

/**
 * Maps a pointer drag delta along the scrollbar track back to a container scrollOffset.
 */
export function scrollOffsetFromDrag(input: {
  startScrollOffset: number;
  pointerDelta: number;
  trackSize: number;
  thumbSize: number;
  maxScroll: number;
}): number {
  const travel = Math.max(1, input.trackSize - input.thumbSize);
  const next = input.startScrollOffset + (input.pointerDelta / travel) * input.maxScroll;
  return clamp(next, 0, Math.max(0, input.maxScroll));
}

export type TurnTickSource = Readonly<{
  id: string;
  index: number;
  topPx: number;
  prompt: string;
  answerLead?: string;
  groupLabel?: string;
}>;

export type ComputedTurnTick = Readonly<{
  id: string;
  index: number;
  topPx: number;
  ratio: number;
  yPx: number;
  prompt: string;
  answerLead?: string;
  groupLabel?: string;
}>;

/**
 * Maps conversation turn offsets onto vertical rail Y coordinates with gentle
 * de-overlapping so adjacent ticks remain individually hoverable & clickable.
 */
export function computeTurnTickPositions(
  turns: readonly TurnTickSource[],
  contentHeight: number,
  trackHeight: number,
  options?: { paddingTop?: number; paddingBottom?: number; minGapPx?: number },
): ComputedTurnTick[] {
  if (turns.length === 0 || contentHeight <= 0 || trackHeight <= 0) return [];
  const paddingTop = options?.paddingTop ?? 10;
  const paddingBottom = options?.paddingBottom ?? 10;
  const usable = Math.max(0, trackHeight - paddingTop - paddingBottom);
  if (usable <= 0) return [];

  const desiredGap = options?.minGapPx ?? 10;
  const effectiveGap =
    turns.length > 1 ? Math.min(desiredGap, usable / (turns.length - 1)) : 0;

  const sorted = [...turns].sort((a, b) => a.topPx - b.topPx || a.index - b.index);
  const rawYs = sorted.map((turn) => {
    const ratio = clamp(turn.topPx / Math.max(1, contentHeight), 0, 1);
    return {
      turn,
      ratio,
      y: paddingTop + ratio * usable,
    };
  });

  // Forward pass to enforce minimum spacing downward
  const ys = rawYs.map((entry) => entry.y);
  for (let i = 1; i < ys.length; i += 1) {
    if (ys[i]! < ys[i - 1]! + effectiveGap) {
      ys[i] = ys[i - 1]! + effectiveGap;
    }
  }
  // Backward pass to pull back inside bottom bound
  const maxY = paddingTop + usable;
  if (ys[ys.length - 1]! > maxY) {
    ys[ys.length - 1] = maxY;
    for (let i = ys.length - 2; i >= 0; i -= 1) {
      if (ys[i]! > ys[i + 1]! - effectiveGap) {
        ys[i] = Math.max(paddingTop, ys[i + 1]! - effectiveGap);
      }
    }
  }

  return rawYs.map((entry, idx) => ({
    id: entry.turn.id,
    index: entry.turn.index,
    topPx: entry.turn.topPx,
    ratio: entry.ratio,
    yPx: clamp(ys[idx]!, paddingTop, maxY),
    prompt: entry.turn.prompt,
    answerLead: entry.turn.answerLead,
    groupLabel: entry.turn.groupLabel,
  }));
}

/**
 * Extracts a clean, concise first-sentence preview from markdown assistant output.
 */
export function extractAnswerLead(markdown: string | undefined, maxLen = 108): string {
  if (!markdown) return "";
  const lines = markdown
    .replace(/\r\n?/g, "\n")
    .replace(/```[\s\S]*?```/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (/^[-*_]{3,}$/.test(line)) return false;
      if (/^\|[\s:|-]+\|$/.test(line)) return false;
      return true;
    });

  if (lines.length === 0) return "";
  const nonHeadingLines = lines.filter((line) => !/^#{1,6}\s+/.test(line));
  const preferredLines = nonHeadingLines.length > 0 ? nonHeadingLines : lines;
  const joined = preferredLines
    .slice(0, 3)
    .join(" ")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s*/, "")
    .replace(/^[-*•]\s+/, "")
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1")
    .replace(/[*_~`]/g, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!joined) return "";

  const sentenceMatch = joined.match(/^(.{8,}?[。！？!?]|.{12,}?\.(?=\s|$))/);
  const candidate = sentenceMatch?.[1]?.trim() ?? joined;
  if (candidate.length <= maxLen) return candidate;
  return `${candidate.slice(0, maxLen).trimEnd()}…`;
}
