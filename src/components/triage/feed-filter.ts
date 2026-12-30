import { CURATED_THRESHOLD } from "@/shared/radar-feed-contract";

export const MUST_READ_THRESHOLD = 80;

export type ScoreMode = "curated" | "top" | "all";

type ScorableRadarItem = {
  aiScore: number | null;
  entryScore?: number;
};

export function effectiveScore(item: ScorableRadarItem): number | null {
  if (item.aiScore === null) {
    return item.entryScore && item.entryScore > 0 ? item.entryScore : null;
  }
  return item.entryScore ?? item.aiScore;
}

export function partitionRows<T extends ScorableRadarItem>(
  rows: T[],
  status: string,
  scoreMode: ScoreMode,
  curatedOrder: "relevance" | "feed" = "relevance",
) {
  // The server has already selected the curated feed. Today must keep its
  // arrival order so an older high score cannot displace the preview.
  const useCuratedGrouping =
    status === "new" && scoreMode === "curated" && curatedOrder === "relevance";
  const mustReadRows = rows.filter(
    (item) => (effectiveScore(item) ?? -1) >= MUST_READ_THRESHOLD,
  );
  const worthWatchingRows = rows.filter((item) => {
    const s = effectiveScore(item) ?? -1;
    return s >= CURATED_THRESHOLD && s < MUST_READ_THRESHOLD;
  });
  const unscoredRows = rows.filter((item) => effectiveScore(item) === null);
  const hasCuratedGems = mustReadRows.length + worthWatchingRows.length > 0;
  const visibleUnscoredRows = hasCuratedGems ? [] : unscoredRows;

  let visibleRows: T[];
  if (useCuratedGrouping) {
    visibleRows = [
      ...mustReadRows,
      ...worthWatchingRows,
      ...visibleUnscoredRows,
    ];
  } else if (scoreMode === "top") {
    visibleRows = mustReadRows;
  } else {
    visibleRows = rows;
  }

  return {
    useCuratedGrouping,
    mustReadRows,
    worthWatchingRows,
    visibleUnscoredRows,
    visibleRows,
  };
}
