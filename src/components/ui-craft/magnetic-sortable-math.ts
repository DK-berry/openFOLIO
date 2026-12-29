/**
 * Pure physics & ordering math for MagneticSortableList (#005).
 * Formula: displacement = 10px * 0.7^n, delay = 24ms * n
 * where n is the layer distance from the insertion line (adjacent items have n = 0).
 */

export const RIPPLE_BASE_PX = 10;
export const RIPPLE_DECAY = 0.7;
export const RIPPLE_STEP_DELAY_MS = 24;

export type RippleOffset = Readonly<{
  /** Distance layer from insertion line (adjacent = 0, next = 1, ...). */
  distance: number;
  /** Signed vertical displacement in px (negative = shift up, positive = shift down). */
  shiftPx: number;
  /** Stagger transition delay in ms (24ms * n). */
  delayMs: number;
}>;

/**
 * Computes exact magnetic ripple magnitude and delay for layer distance n >= 0.
 */
export function rippleForLayer(n: number): { magnitudePx: number; delayMs: number } {
  const safeN = Math.max(0, Math.floor(n));
  const magnitudePx = Number(
    (RIPPLE_BASE_PX * Math.pow(RIPPLE_DECAY, safeN)).toFixed(4),
  );
  const delayMs = RIPPLE_STEP_DELAY_MS * safeN;
  return { magnitudePx, delayMs };
}

/**
 * Converts a gap insertion slot (0..itemCount) to the final array destination index.
 * Returns null if dropping at this slot is a no-op (same place as dragIndex).
 */
export function resolveTargetIndex(
  dragIndex: number,
  insertionSlot: number,
  itemCount: number,
): number | null {
  if (itemCount <= 1 || dragIndex < 0 || dragIndex >= itemCount) return null;
  const clampedSlot = Math.max(0, Math.min(itemCount, insertionSlot));
  if (clampedSlot === dragIndex || clampedSlot === dragIndex + 1) return null;
  return clampedSlot > dragIndex ? clampedSlot - 1 : clampedSlot;
}

/**
 * Computes per-item ripple displacements on both sides of the active insertion line.
 * Items above the line displace upward (-); items below displace downward (+).
 */
export function computeMagneticRipples(
  itemCount: number,
  dragIndex: number | null,
  insertionSlot: number | null,
): Map<number, RippleOffset> {
  const map = new Map<number, RippleOffset>();
  if (dragIndex === null || insertionSlot === null) return map;
  const target = resolveTargetIndex(dragIndex, insertionSlot, itemCount);
  if (target === null) return map;

  const clampedSlot = Math.max(0, Math.min(itemCount, insertionSlot));

  // Above insertion line: walk upward from closest non-dragged item
  let nAbove = 0;
  for (let i = clampedSlot - 1; i >= 0; i -= 1) {
    if (i === dragIndex) continue;
    const { magnitudePx, delayMs } = rippleForLayer(nAbove);
    map.set(i, { distance: nAbove, shiftPx: -magnitudePx, delayMs });
    nAbove += 1;
  }

  // Below insertion line: walk downward from closest non-dragged item
  let nBelow = 0;
  for (let i = clampedSlot; i < itemCount; i += 1) {
    if (i === dragIndex) continue;
    const { magnitudePx, delayMs } = rippleForLayer(nBelow);
    map.set(i, { distance: nBelow, shiftPx: magnitudePx, delayMs });
    nBelow += 1;
  }

  return map;
}

/**
 * Project a compact origin and a landing space around the insertion line.
 * Hit testing keeps using the original midpoints, even while rows are moving.
 * Coordinates are relative to the list, so scrolling moves the preview with it.
 */
export function projectDragGap(
  boxes: readonly { top: number; bottom: number }[],
  source: number,
  slot: number,
  deltaY: number,
) {
  if (resolveTargetIndex(source, slot, boxes.length) === null) return null;
  const row = boxes[source]!;
  const height = row.bottom - row.top;
  const originHeight = Math.min(20, height);
  const collapse = height - originHeight;
  const landing = height + 20;
  const boundary = boxes[slot]?.top ?? boxes[boxes.length - 1]!.bottom;
  const gap = boundary - (slot > source ? collapse : 0);
  // Leave a little pointer travel without ever covering the line or next row.
  const liftedTop = Math.max(gap + 10, Math.min(gap + 16, row.top + deltaY));
  return {
    originTop: row.top + (slot < source ? landing : 0),
    originHeight,
    lineTop: gap + 3,
    lift: liftedTop - row.top,
    offsetFor: (index: number) =>
      (index >= slot ? landing : 0) - (index > source ? collapse : 0),
  };
}

/**
 * Finds the gap slot (0..midpoints.length) for a given vertical pointer coordinate.
 */
export function computeInsertionSlot(
  pointerY: number,
  itemMidpointsY: readonly number[],
): number {
  for (let i = 0; i < itemMidpointsY.length; i += 1) {
    if (pointerY < itemMidpointsY[i]!) return i;
  }
  return itemMidpointsY.length;
}

/**
 * Pure immutable array reorder helper.
 */
export function reorderArray<T>(
  list: readonly T[],
  fromIndex: number,
  toIndex: number,
): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length
  ) {
    return [...list];
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}
