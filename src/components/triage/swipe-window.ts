export type SwipeAnchor = { id: string | null; index: number };

export function resolveSwipeIndex(
  anchor: SwipeAnchor,
  ids: readonly string[],
  hasTail: boolean,
) {
  const anchoredIndex = anchor.id ? ids.indexOf(anchor.id) : -1;
  if (anchoredIndex >= 0) return anchoredIndex;
  return Math.max(0, Math.min(anchor.index, ids.length - (hasTail ? 0 : 1)));
}

export function swipeWindow(activeIndex: number, count: number) {
  return {
    start: Math.max(0, activeIndex - 2),
    end: Math.min(count, activeIndex + 4),
  };
}
