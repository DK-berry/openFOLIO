type Rect = Pick<DOMRect, "left" | "top" | "right" | "bottom">;
type Point = { x: number; y: number };
export type Side = "top" | "bottom";
export const GUTTER = 16;
export const GAP = 6;

export function placePanel(
  anchor: Rect,
  panel: { width: number; height: number },
  viewport: Rect,
  preferred: Side = "bottom",
  align: "start" | "end" | "center" = "start",
) {
  const left = viewport.left + GUTTER;
  const right = viewport.right - GUTTER;
  const top = viewport.top + GUTTER;
  const bottom = viewport.bottom - GUTTER;
  const maxWidth = Math.max(0, right - left);
  const width = Math.min(maxWidth, panel.width);
  const available = {
    top: Math.min(anchor.top - GAP, bottom) - top,
    bottom: bottom - Math.max(anchor.bottom + GAP, top),
  };
  const other = preferred === "bottom" ? "top" : "bottom";
  const side = available[preferred] < panel.height && available[other] > available[preferred]
    ? other : preferred;
  const x = align === "end" ? anchor.right - width :
    align === "center" ? (anchor.left + anchor.right - width) / 2 : anchor.left;
  const maxHeight = Math.max(0, available[side]);
  const y = side === "bottom" ? anchor.bottom + GAP :
    Math.min(anchor.top - GAP, bottom) - Math.min(panel.height, maxHeight);
  return {
    side, maxHeight, maxWidth,
    left: Math.max(left, Math.min(x, right - width)),
    top: Math.max(top, Math.min(y, bottom)),
  };
}

// Accept points between the last trigger position and the facing edge of
// the destination. Works for a flipped submenu as well as a tooltip.
export function movingToPanel(from: Point, at: Point, panel: Rect) {
  const { left, right, top, bottom } = panel;
  const vertical = from.x < left || from.x > right;
  const edge = vertical
    ? (from.x < left ? left : right)
    : (from.y < top ? top : bottom);
  const distance = vertical ? edge - from.x : edge - from.y;
  if (!distance) return false;
  const ratio = (vertical ? at.x - from.x : at.y - from.y) / distance;
  const start = vertical ? from.y : from.x;
  const cross = vertical ? at.y : at.x;
  return ratio > 0 && ratio <= 1 &&
    cross >= start + ((vertical ? top : left) - start) * ratio &&
    cross <= start + ((vertical ? bottom : right) - start) * ratio;
}

export function overflows(el: Pick<HTMLElement, "scrollWidth" | "scrollHeight" | "clientWidth" | "clientHeight">) {
  return el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight;
}

export function middleEllipsis(text: string, fits: (candidate: string) => boolean) {
  if (fits(text)) return text;
  const units = Array.from(new Intl.Segmenter().segment(text), ({ segment }) => segment);
  let lo = 1;
  let hi = units.length - 1;
  let result = "…";
  while (lo <= hi) {
    const count = Math.floor((lo + hi) / 2);
    const suffix = Math.min(Math.max(1, count - 1), Math.max(4, Math.ceil(count * 0.44)));
    const candidate = units.slice(0, count - suffix).join("") + "…" + units.slice(-suffix).join("");
    if (fits(candidate)) {
      result = candidate;
      lo = count + 1;
    } else {
      hi = count - 1;
    }
  }
  return result;
}
