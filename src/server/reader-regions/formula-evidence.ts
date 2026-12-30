import type { RegionEvidence, RegionRect } from "@/shared/reader-regions";
import { cy, joined, lines, right, union, type PhysicalLayout, type Row } from "./layout";

const prose = /\p{L}{3,}/u;

// A single large space can separate operands. Look for repeated, aligned
// margins between stretches of prose, independently on each physical page.
function margins({ parts, rect }: Row) {
  if (rect.x > 0.3 || right(rect) < 0.7) return;
  const minGap = Math.max(0.006, Math.min(0.018, rect.height * 0.65));
  for (let i = 1; i < parts.length; i++) {
    const left = right(parts[i - 1].rect),
      start = parts[i].rect.x;
    if (left < 0.32 || start > 0.68 || start - left < minGap || start - left > 0.14) continue;
    if (parts.slice(0, i).some((p) => prose.test(p.text)) && parts.slice(i).some((p) => prose.test(p.text)))
      return { left, start, cut: i };
  }
}

function columns(rows: Row[]) {
  const gaps = rows.map(margins);
  // Require at least three matching rows before joining across line breaks.
  let gutter: number | undefined,
    best = 2;
  for (const gap of gaps) {
    if (!gap) continue;
    const matches = gaps.filter(
      (g) => g && Math.abs(g.left - gap.left) < 0.003 && Math.abs(g.start - gap.start) < 0.003,
    );
    if (matches.length > best) {
      best = matches.length;
      gutter = (gap.left + gap.start) / 2;
    }
  }
  return { gutter, gaps };
}

// Preserve a display with a continuation operator at the gutter. Two
// independent mathematical fragments can also share a baseline.
function continuesAcross(row: Row, cut: number) {
  if (/\p{L}{3,}\s+\p{L}{2,}|\p{Script=Han}{3,}/u.test(row.text)) return false;
  const left = row.parts[cut - 1].text.trimEnd(),
    right = row.parts[cut].text.trimStart();
  return /[=+−×·≈≤≥∈]$/u.test(left) || /^[=+−×·≈≤≥∈]/u.test(right);
}

function readable(row: Row) {
  const { text, parts, rect } = row;
  if (text.length >= 600) return false;
  // Don't quote stacked lines or detached operands as one sentence.
  if (!prose.test(text) && parts.every((p) => p.rect.height < rect.height * 0.64)) return false;
  return !parts.some(({ rect: b }, i) => {
    if (!i) return false;
    const a = parts[i - 1].rect;
    const gap = b.x - right(a);
    if (
      gap < -0.5 * Math.min(a.width, b.width) &&
      Math.abs(cy(a) - cy(b)) > 0.25 * Math.max(a.height, b.height)
    )
      return true;
    return gap > 4 * rect.height && !continuesAcross(row, i);
  });
}

type Pending = { last: RegionRect; source: RegionEvidence; count: number };

function adjacent(a: RegionRect, b: RegionRect) {
  const height = Math.max(a.height, b.height);
  const step = cy(b) - cy(a);
  return (
    Math.abs(a.x - b.x) < 1.8 * height &&
    Math.min(a.height, b.height) > 0.72 * height &&
    step > 0.65 * height &&
    step < 1.65 * height
  );
}

// Attribute a wrapped sentence to its real lines once, instead of producing
// overlapping pairs that each attach a different neighbour to the same symbol.
export function formulaEvidence(layout: PhysicalLayout): RegionEvidence[] {
  const output: RegionEvidence[] = [];
  for (const { page, runs } of [layout, ...layout.context]) {
    const rows = lines(runs).slice(0, 500);
    const { gutter, gaps } = columns(rows);
    const pending = new Map<string, Pending>();
    const sources: RegionEvidence[] = [];
    function add(row: Row, lane: "left" | "right" | "single" | "isolated") {
      const prev = pending.get(lane);
      pending.delete(lane);
      if (!readable(row)) return;
      const { text, rect } = row;
      const body = lane !== "isolated" && prose.test(text);
      let wrap = body && prev && prev.count < 4 && adjacent(prev.last, rect) ? prev : undefined;
      for (const piece of text.split(/(?<=[.!?])\s+(?=\p{Lu})|(?<=[。！？])(?=\S)/u)) {
        let source: RegionEvidence,
          count = 1;
        if (wrap && wrap.source.text.length + piece.length < 599) {
          source = wrap.source;
          source.text += "\n" + piece;
          source.rect = union([source.rect, rect]);
          count += wrap.count;
        } else {
          source = { page, text: piece, rect };
          sources.push(source);
        }
        wrap = undefined;
        if (body && !/[.!?。！？]$/u.test(piece)) pending.set(lane, { source, last: rect, count });
      }
    }
    for (const [i, row] of rows.entries()) {
      if (sources.length >= 500) break;
      const { parts, rect } = row;
      const cut =
        gutter === undefined
          ? gaps[i]?.cut
          : parts.findIndex(
              (p, j) =>
                j > 0 &&
                right(parts[j - 1].rect) <= gutter &&
                p.rect.x >= gutter &&
                p.rect.x - right(parts[j - 1].rect) >= 0.005,
            );
      if (cut && cut > 0 && !continuesAcross(row, cut)) {
        // With just one ambiguous gap, keep the halves separate and do not
        // infer neighbours on either side.
        if (gutter === undefined) pending.clear();
        add(joined(parts.slice(0, cut)), gutter === undefined ? "isolated" : "left");
        add(joined(parts.slice(cut)), gutter === undefined ? "isolated" : "right");
      } else if (gutter === undefined) add(row, "single");
      else if (right(rect) <= gutter) add(row, "left");
      else if (rect.x >= gutter) add(row, "right");
      else {
        pending.clear();
        add(row, "isolated");
      }
    }
    output.push(...sources.filter((s) => s.text.length >= 8).slice(0, 500));
  }
  return output;
}
