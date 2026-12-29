import type { PageRect } from "./types";

export type PopoverPlacement = {
  /** Horizontal center X inside the page box (px). */
  leftPx: number;
  /** Vertical anchor Y inside the page box (px). */
  topPx: number;
  /** Whether the capsule floats above the selection (true) or below (false). */
  above: boolean;
  /** Horizontal shift of the caret from capsule center (px). */
  caretOffsetPx: number;
  maxHeightPx?: number;
};

const EXPLANATION_WIDTH_PX = 352;
const EDGE_MARGIN_PX = 12;
const ABOVE_CLEARANCE_PX = 64;

/** Intersection of the page and the visible pane, in page-local coordinates. */
export function selectionBounds(
  page: { left: number; width: number },
  pane?: { left: number; right: number },
) {
  const start = pane ? Math.min(page.width, Math.max(0, pane.left - page.left)) : 0;
  const end = pane ? Math.min(page.width, pane.right - page.left) : page.width;
  const available = Math.max(0, end - start);
  const inset = Math.min(EDGE_MARGIN_PX, available / 2);
  return { left: start + inset, maxWidth: available - 2 * inset };
}

/**
 * Compute viewport-clamped placement for the floating PDF selection capsule.
 * Keeps the capsule visible inside the scroll container even at 200%–300% zoom.
 */
export function computeSelectionPopoverPlacement(input: {
  rects: readonly PageRect[];
  pageWidth: number;
  pageHeight: number;
  pageRectInViewport: { left: number; top: number; width: number; height: number };
  paneRectInViewport?: { left: number; right: number; top: number; bottom: number };
  halfWidth?: number;
  toolbarHeight?: number;
  expanded?: boolean;
}): PopoverPlacement {
  const {
    rects,
    pageWidth,
    pageHeight,
    pageRectInViewport,
    paneRectInViewport,
    halfWidth = EXPLANATION_WIDTH_PX / 2,
  } = input;

  const first = rects[0] ?? { x: 0.5, y: 0.2, width: 0, height: 0.03 };
  const last = rects[rects.length - 1] ?? first;

  // Measure horizontal bounds of the primary selection line
  let minX = first.x;
  let maxX = first.x + first.width;
  for (const r of rects) {
    if (Math.abs(r.y - first.y) <= Math.max(first.height, 0.02)) {
      minX = Math.min(minX, r.x);
      maxX = Math.max(maxX, r.x + r.width);
    }
  }
  const idealCenterPx = ((minX + maxX) / 2) * pageWidth;
  const topEdgePx = first.y * pageHeight;
  const bottomEdgePx = (last.y + last.height) * pageHeight;

  // Determine vertical flip against the visible scroll pane top edge
  const selectionTopInViewport = pageRectInViewport.top + topEdgePx;
  const paneTop = paneRectInViewport?.top ?? 0;
  const clearanceAbove = selectionTopInViewport - paneTop;
  const paneBottom = paneRectInViewport?.bottom;
  const clearanceBelow = (paneBottom ?? 0) - pageRectInViewport.top - bottomEdgePx;
  const expanded = input.expanded && paneBottom !== undefined;
  const clearance = Math.max(ABOVE_CLEARANCE_PX, (input.toolbarHeight ?? 0) + 14);
  const above = expanded
    ? clearanceAbove > clearanceBelow
    : clearanceAbove >= clearance && topEdgePx >= 46;

  const { left, maxWidth } = selectionBounds(pageRectInViewport, paneRectInViewport);
  const radius = Math.min(halfWidth, maxWidth / 2);
  const minCenterPx = left + radius;
  const maxCenterPx = left + maxWidth - radius;
  const clampedLeftPx = Math.max(minCenterPx, Math.min(maxCenterPx, idealCenterPx));
  const rawCaretOffset = idealCenterPx - clampedLeftPx;
  const maxCaretShift = Math.max(0, radius - 22);
  const caretOffsetPx = Math.max(
    -maxCaretShift,
    Math.min(maxCaretShift, rawCaretOffset),
  );

  // A multi-line explanation can be much taller than the selection toolbar.
  // Use the roomier side and keep both actions visible even on long selections.
  if (expanded) {
    const minSpace = Math.min(240, paneBottom - paneTop);
    const anchor = above
      ? Math.max(topEdgePx, paneTop + minSpace - pageRectInViewport.top)
      : Math.min(bottomEdgePx, paneBottom - minSpace - pageRectInViewport.top);
    return {
      leftPx: clampedLeftPx,
      topPx: anchor,
      above,
      caretOffsetPx,
      maxHeightPx: Math.max(minSpace, clearanceAbove, clearanceBelow) - 18,
    };
  }
  return {
    leftPx: clampedLeftPx,
    topPx: above ? topEdgePx : bottomEdgePx,
    above,
    caretOffsetPx,
  };
}
