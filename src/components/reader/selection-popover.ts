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

// Reserve the CSS maximum for both the text and screenshot toolbars.
// A clipped action can scroll the pane on focus, dismissing its own toolbar.
const POPOVER_HALF_WIDTH_EST = 380 / 2;
const EDGE_MARGIN_PX = 12;
const ABOVE_CLEARANCE_PX = 64;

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
  expanded?: boolean;
}): PopoverPlacement {
  const {
    rects,
    pageWidth,
    pageHeight,
    pageRectInViewport,
    paneRectInViewport,
    halfWidth = POPOVER_HALF_WIDTH_EST,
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
  const above = expanded
    ? clearanceAbove > clearanceBelow
    : clearanceAbove >= ABOVE_CLEARANCE_PX && topEdgePx >= 46;

  // Clamp horizontal center against BOTH the page card and visible scroll pane
  let minCenterPx = Math.min(pageWidth / 2, halfWidth + EDGE_MARGIN_PX);
  let maxCenterPx = Math.max(pageWidth / 2, pageWidth - halfWidth - EDGE_MARGIN_PX);

  if (paneRectInViewport) {
    const visibleLeftOnPage = paneRectInViewport.left - pageRectInViewport.left;
    const visibleRightOnPage = paneRectInViewport.right - pageRectInViewport.left;
    const paneMinCenter = visibleLeftOnPage + halfWidth + EDGE_MARGIN_PX;
    const paneMaxCenter = visibleRightOnPage - halfWidth - EDGE_MARGIN_PX;
    if (paneMinCenter <= paneMaxCenter) {
      minCenterPx = Math.max(EDGE_MARGIN_PX, paneMinCenter);
      maxCenterPx = Math.min(pageWidth - EDGE_MARGIN_PX, paneMaxCenter);
    }
    if (paneMinCenter > paneMaxCenter || minCenterPx > maxCenterPx) {
      const mid = (visibleLeftOnPage + visibleRightOnPage) / 2;
      minCenterPx = mid;
      maxCenterPx = mid;
    }
  }

  const clampedLeftPx = Math.max(minCenterPx, Math.min(maxCenterPx, idealCenterPx));
  const rawCaretOffset = idealCenterPx - clampedLeftPx;
  const maxCaretShift = Math.max(12, halfWidth - 22);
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
