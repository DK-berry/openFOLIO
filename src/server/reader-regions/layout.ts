import type { RegionRect as Rect, SourceMark as Mark, RegionEvidence } from "@/shared/reader-regions";

export type Point = [number, number];
export type Shape = {
  type: "form" | "image" | "box" | "line" | "tip" | "round";
  rect: Rect;
  points?: Point[];
  dashed?: boolean;
};
export type PhysicalLayout = {
  page: number;
  runs: Mark[];
  shapes: Shape[];
  context: { page: number; runs: Mark[] }[];
};
export const right = (r: Rect) => r.x + r.width;
export const bottom = (r: Rect) => r.y + r.height;
export const cx = (r: Rect) => r.x + r.width / 2;
export const cy = (r: Rect) => r.y + r.height / 2;
export const contains = (r: Rect, x: number, y: number, margin = 0) =>
  x >= r.x - margin && x <= right(r) + margin && y >= r.y - margin && y <= bottom(r) + margin;
export const within = (outer: Rect, inner: Rect) => contains(outer, cx(inner), cy(inner));
export function union(rects: Rect[], margin = 0): Rect {
  const x = Math.max(0, Math.min(...rects.map((r) => r.x)) - margin),
    y = Math.max(0, Math.min(...rects.map((r) => r.y)) - margin);
  return {
    x,
    y,
    width: Math.min(1, Math.max(...rects.map(right)) + margin) - x,
    height: Math.min(1, Math.max(...rects.map(bottom)) + margin) - y,
  };
}
export type Row = Mark & { parts: Mark[] };
export function joined(parts: Mark[]): Row {
  const rect = union(parts.map((p) => p.rect));
  const text = parts
    .map(({ text, rect }, i) => {
      const prev = parts[i - 1]?.rect;
      const gap = prev ? rect.x - right(prev) : 0;
      return (prev && gap > Math.min(rect.height, prev.height) * 0.18 ? " " : "") + text;
    })
    .join("");
  return { text, rect, parts };
}

// Work in viewport coordinates rather than object order. Compare centres so
// that dropped indices stay with their base, even across font changes.
export function lines(runs: Mark[], splitColumns = false): Row[] {
  const rows: Mark[][] = [];
  let center = 0,
    height = 0;
  for (const mark of [...runs].sort((a, b) => cy(a.rect) - cy(b.rect))) {
    const r = mark.rect;
    if (!rows.length || cy(r) - center > Math.max(r.height, height) * 0.47) {
      rows.push([]);
      center = cy(r);
      height = r.height;
    }
    rows.at(-1)!.push(mark);
    if (r.height > height) {
      center = cy(r);
      height = r.height;
    }
  }
  return rows.flatMap((parts) => {
    parts.sort((a, b) => a.rect.x - b.rect.x);
    if (splitColumns) {
      const cut = parts.findIndex(
        (p, i) =>
          i > 0 &&
          p.rect.x >= 0.5 &&
          right(parts[i - 1].rect) < 0.5 &&
          p.rect.x - right(parts[i - 1].rect) > 0.018,
      );
      if (cut > 0) return [joined(parts.slice(0, cut)), joined(parts.slice(cut))];
    }
    return joined(parts);
  });
}

export function paragraphs(layout: PhysicalLayout) {
  const output: RegionEvidence[] = [];
  for (const { page, runs } of [layout, ...layout.context]) {
    // Some math fonts place the radical baseline high above the radicand.
    // Place it with the adjacent operand, retaining the printed character.
    const rows = lines(
      runs.map((r, i) =>
        r.text === "√" &&
        runs[i + 1] &&
        Math.abs(right(r.rect) - runs[i + 1].rect.x) < 0.005 &&
        Math.abs(cy(r.rect) - cy(runs[i + 1].rect)) < 0.016
          ? { ...r, rect: { ...r.rect, y: runs[i + 1].rect.y } }
          : r,
      ),
      true,
    ).filter((r) => r.text.length >= 8 && r.text.length < 600);
    const side = (r: Mark) => (right(r.rect) < 0.5 ? 0 : r.rect.x >= 0.5 ? 1 : 2);
    const previous = new Map<number, Row>();
    for (const row of rows.slice(0, 500)) {
      const last = previous.get(side(row));
      previous.set(side(row), row);
      const pair =
        last && row.rect.y - bottom(last.rect) < 0.014 && Math.abs(row.rect.x - last.rect.x) < 0.08;
      output.push({
        page,
        text: pair ? last.text + "\n" + row.text : row.text,
        rect: pair ? union([last.rect, row.rect]) : row.rect,
      });
    }
  }
  return output;
}

export function words(parts: Mark[], gap = 0.006): Mark[] {
  const groups: Mark[][] = [];
  for (const part of parts) {
    const prev = groups.at(-1)?.at(-1);
    if (!prev || part.rect.x - right(prev.rect) > gap) groups.push([]);
    groups.at(-1)!.push(part);
  }
  return groups.map((g) => joined(g));
}
