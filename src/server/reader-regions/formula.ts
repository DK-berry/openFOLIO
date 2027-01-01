import type {
  SourceMark as Mark,
  RegionRect as Rect,
  RegionEvidence,
  FormulaSymbol,
} from "@/shared/reader-regions";
import { delimiters, orderFormula, unknown } from "./math-order";
import { bottom, cx, cy, joined, lines, right, union, within, type Shape } from "./layout";

const tag = /^[（(](?:[A-Z]\.?)?\d{1,3}[a-z]?[)）]$/;
const relation = /[=≈∝≃≡≤≥↦∼]/u;
const math = /[∑∏∫√∈∞∂∇⊙⊕±∥∼=≈≤≥∝]/u;

const proseWords = /[\p{L}]{3,}\s+[\p{L}]{3,}/u;

// A tag centered on a tall display may line up with a numerator. Only
// join when an isolated relation leads into stacked math beside the tag.
// Adjacent prose, other tagged equations and the gutter are hard stops.
function continuedDisplay(label: Mark, runs: Mark[], prose: Set<Mark>, left: number) {
  const y = cy(label.rect),
    h = label.rect.height;
  const band = runs.filter(
    (p) => cx(p.rect) >= left && p.rect.x <= label.rect.x && Math.abs(cy(p.rect) - y) < 3 * h,
  );
  const near = (p: Mark) => Math.abs(cy(p.rect) - y) < 0.6 * h;
  const relationHere = (p: Mark) => relation.test(p.text) && p.rect.height > 0.84 * h;
  if (band.some((p) => near(p) && (prose.has(p) || relationHere(p)))) return;
  const lead = band
    .filter((p) => relationHere(p) && cy(p.rect) < y && !prose.has(p))
    .sort((a, b) => cy(b.rect) - cy(a.rect))[0];
  if (!lead || !band.some((p) => near(p) && /[∑∏∫]/.test(p.text))) return;
  const top = cy(lead.rect) - h * 0.72;
  const region = band.filter((p) => p !== label && cy(p.rect) >= top && cy(p.rect) < y + 2.55 * h);
  if (
    region.length < 12 ||
    region.length > 340 ||
    region.some((p) => tag.test(p.text) || prose.has(p) || (relationHere(p) && cy(p.rect) > y))
  )
    return;
  const rect = union(
    region.map((p) => p.rect),
    0.0035,
  );
  if (rect.height < 3 * h || right(rect) > label.rect.x || bottom(rect) < y + h || rect.x >= lead.rect.x)
    return;
  return { rect, text: label.text };
}

// Tightly stacked derivatives can have overlapping font boxes even though
// their ink is disjoint. A left-hand fraction ending at a full-size equals
// sign supplies a reliable axis. Cut between successive aligned axes, before
// the more permissive single-display search can borrow a neighbour's scripts.
function alignedFractions(runs: Mark[], rules: Rect[], columns: boolean, prose: Set<Mark>) {
  if (rules.length < 2) return [];
  const axes = runs
    .filter((p) => p.text === "=" && !prose.has(p))
    .slice(0, 64)
    .map((p) => p.rect)
    .filter((r) =>
      rules.some(
        (b) => r.x >= right(b) && r.x - right(b) < r.height && Math.abs(cy(b) - cy(r)) < r.height * 0.22,
      ),
    )
    .sort((a, b) => cy(a) - cy(b));
  // A large parenthesis can report its text origin a full line above
  // the center of its ink. Reserve space on both sides of that row.
  const tall = new Set(
    axes.filter((axis) => {
      const ends = runs.filter(
        (p) =>
          /^[()]$/.test(p.text) &&
          p.rect.x > axis.x &&
          (!columns || cx(p.rect) < 0.5 === cx(axis) < 0.5) &&
          cy(axis) - cy(p.rect) > 1.25 * axis.height &&
          cy(axis) - cy(p.rect) < 1.55 * axis.height,
      );
      const open = ends.find((p) => p.text === "(");
      return (
        open &&
        ends.some(
          (p) =>
            p.text === ")" &&
            p.rect.x > open.rect.x &&
            Math.abs(cy(p.rect) - cy(open.rect)) < axis.height * 0.1,
        )
      );
    }),
  );
  const boundary = (a: Rect, b: Rect) => {
    const bias = tall.has(b) ? -0.05 : tall.has(a) ? 0.16 : 0.11;
    return (cy(a) + cy(b)) / 2 + Math.min(a.height, b.height) * bias;
  };
  const out: Mark[] = [];
  for (const axis of axes) {
    const h = axis.height,
      y = cy(axis);
    const neighbours = axes.filter(
      (r) => Math.abs(r.x - axis.x) < h * 0.3 && Math.abs(r.height - h) < h * 0.15,
    );
    const i = neighbours.indexOf(axis);
    const prev = neighbours[i - 1],
      next = neighbours[i + 1];
    const above = prev ? (y - cy(prev)) / h : Infinity,
      below = next ? (cy(next) - y) / h : Infinity;
    const closest = Math.min(above, below);
    if (closest < 1.4 || closest > 3.25) continue;
    // Descenders and low indices project a little farther than ascenders.
    // Share one boundary, retaining the next row's high operator origin.
    const extent = (tall.has(axis) ? 1.4 : 1.25) * h;
    const top = prev ? Math.max(y - extent, boundary(prev, axis)) : y - extent;
    const end = next ? Math.min(y + extent, boundary(axis, next)) : y + extent;
    const band = runs.filter(
      ({ rect: r }) => cy(r) >= top && cy(r) < end && (!columns || cx(axis) < 0.5 === cx(r) < 0.5),
    );
    if (
      band.length < 5 ||
      band.length > 256 ||
      band.some(
        (p) =>
          prose.has(p) ||
          tag.test(p.text) ||
          p.text.length > 18 ||
          (p.rect !== axis && relation.test(p.text) && p.rect.height > 0.9 * h),
      )
    )
      continue;
    const rect = union(
      band.map((p) => p.rect),
      0.0025,
    );
    if (rect.width > 0.6 || right(rect) < right(axis) + h || rect.x >= axis.x) continue;
    rect.y = Math.max(0, top);
    rect.height = Math.min(1, end) - rect.y;
    out.push({ text: "", rect });
    if (out.length === 18) break;
  }
  return out;
}

export function formulas(runs: Mark[], shapes: Shape[] = []) {
  const split = lines(runs, true);
  // Confirm the gutter with repeated paragraph margins. A single gap
  // between factors is not evidence of two independent columns.
  const paragraphs = split.filter((r) => r.text.length > 25 && proseWords.test(r.text));
  const columns =
    paragraphs.filter((r) => r.rect.x >= 0.495 && r.rect.x < 0.57).length >= 3 &&
    paragraphs.filter((r) => right(r.rect) > 0.43 && right(r.rect) < 0.5).length >= 3;
  const rows = columns ? split : lines(runs);
  const stacks = delimiters(runs);
  const prose = new Set(
    split.filter((r) => r.parts.some((p) => proseWords.test(p.text))).flatMap((r) => r.parts),
  );
  const rules = shapes
    .filter(
      (s) => s.type === "line" && s.rect.height < 0.00085 && s.rect.width > 0.008 && s.rect.width < 0.45,
    )
    .map((s) => s.rect);
  const overbars = shapes
    .filter(
      (s) =>
        s.type === "line" &&
        s.rect.height < 0.0015 &&
        s.rect.width >= 0.0035 &&
        s.rect.width <= 0.032,
    )
    .map((s) => s.rect);
  const out = alignedFractions(runs, rules, columns, prose);
  if (out.length === 18) return out;
  let candidatesLeft = 64;
  const continued = new Set<Mark>();
  for (const label of runs.filter((p) => tag.test(p.text)).slice(0, 32)) {
    const mark = continuedDisplay(label, runs, prose, columns && label.rect.x > 0.5 ? 0.5 : 0);
    if (mark && !out.some((o) => within(o.rect, mark.rect))) {
      out.push(mark);
      continued.add(label);
      if (out.length === 18) return out;
    }
  }
  for (const row of rows) {
    if (row.parts.length > 256) continue;
    const labels = row.parts.filter((p, i) => {
      if (!tag.test(p.text)) return false;
      const prev = row.parts[i - 1];
      const next = row.parts[i + 1];
      if (!prev) return false;
      const gapAfter = next ? next.rect.x - right(p.rect) : Infinity;
      const gapBefore = p.rect.x - right(prev.rect);
      // Accept an equation tag at the end of the row, across a column gutter,
      // or cleanly separated between side-by-side numbered equations (e.g. (1a)/(2a)/(3a)).
      if (!next) return true;
      if (p.rect.x < 0.5 && next.rect.x > 0.5) return true;
      return gapAfter > 0.025 && gapBefore > Math.min(0.012, p.rect.height * 0.8);
    });
    const cols = labels.length ? labels.slice(0, 4) : [undefined];
    for (let colIdx = 0; colIdx < cols.length; colIdx++) {
      const label = cols[colIdx];
      if (label && continued.has(label)) continue;
      const prevLabel = colIdx > 0 ? cols[colIdx - 1] : undefined;
      const minX = prevLabel
        ? right(prevLabel.rect) + 0.002
        : label && label.rect.x > 0.54 && row.parts.some((m) => cx(m.rect) < 0.5 && tag.test(m.text))
          ? 0.5
          : 0;
      const candidates = row.parts.filter(
        (m) => cx(m.rect) >= minX && (!label || cx(m.rect) < label.rect.x),
      );
      if (!candidates.length) continue;
      // A numbered display in the right column may share its baseline with
      // prose in the left. Stop at the column gutter, not at the page edge.
      const cut =
        !prevLabel
          ? candidates.findIndex(
              (p, i) =>
                i > 0 &&
                p.rect.x > 0.49 &&
                right(candidates[i - 1].rect) < 0.5 &&
                p.rect.x - right(candidates[i - 1].rect) > 0.035,
            )
          : -1;
      const parts =
        cut > 0 && label && candidates.slice(cut).some((p) => math.test(p.text))
          ? candidates.slice(cut)
          : candidates;
      const main = joined(parts);
      const column = columns && (right(main.rect) < 0.5 || main.rect.x >= 0.5);
      const center = column ? (main.rect.x >= 0.5 ? 0.705 : 0.295) : 0.5;
      if (
        !math.test(main.text) ||
        parts.some((p) => prose.has(p)) ||
        main.text.length > 180 ||
        /[a-z]{3,}\s+[a-z]{3,}\s+[a-z]{3,}/i.test(main.text)
      )
        continue;
      const maxHeight = Math.max(...parts.map((m) => m.rect.height));
      if (
        !label &&
        (/\b(?:i\.e\.|e\.g\.|where|such as|which)\s*/i.test(main.text) ||
          !parts.some((p) => relation.test(p.text) && p.rect.height >= 0.84 * maxHeight) ||
          /\b[a-z]{3,}\s+[a-z]{1,2}\s+[a-z]{3,}\b/i.test(main.text) ||
          main.rect.width > 0.56 ||
          Math.abs(cx(main.rect) - center) > (column ? 0.09 : 0.135))
      )
        continue;
      if (--candidatesLeft < 0) return out;
      const side = label?.rect.x ?? 1;
      const dx = main.rect.height * 1.5;
      const spans = stacks.filter(
        (r) =>
          r.x >= main.rect.x - dx &&
          r.x < side &&
          r.y < cy(main.rect) &&
          bottom(r) > cy(main.rect) &&
          r.height < 0.19,
      );
      const matrix = spans.length >= 2 ? union(spans) : null;
      // Extensible brackets can report the baseline of their last piece
      // well above its ink. Reflect the top about the relation to search
      // for missing entries, and expand the crop only to actual math runs.
      const axis = parts.find((p) => relation.test(p.text)) ?? label;
      if (matrix && axis) {
        const extent = 2 * (cy(axis.rect) - matrix.y);
        matrix.height = Math.max(
          matrix.height,
          Math.min(extent, matrix.height + axis.rect.height * 2, 1 - matrix.y),
        );
      }
      const large =
        parts.some((p) => /[∑∏]/.test(p.text)) ||
        runs.some(
          (p) =>
            /[∑∏]/.test(p.text) &&
            p.rect.x >= main.rect.x &&
            p.rect.x < right(main.rect) &&
            Math.abs(cy(p.rect) - cy(main.rect)) < dx,
        );
      const reach = column && large ? dx * 2.5 : dx;
      const sameColumn = (r: Rect) => !column || (center > 0.5 ? cx(r) >= 0.5 : cx(r) < 0.5);
      // A multi-line fraction may contribute only its radical or equals
      // sign to the main row. Use a rule on the same axis, with material
      // on both sides, to include the full width of its arguments.
      let end = right(main.rect) + reach;
      let overhang: Rect | undefined;
      if (!label && !matrix && axis) {
        const h = axis.rect.height;
        const extensions = rules.filter(
          (r) =>
            sameColumn(r) &&
            r.x >= axis.rect.x &&
            r.x <= end &&
            right(r) > end &&
            right(r) - main.rect.x < 0.56 &&
            Math.abs(cy(r) - cy(axis.rect)) < 0.35 * h,
        );
        for (const r of extensions.slice(0, 4)) {
          const near = runs.filter(
            (p) => cx(p.rect) >= r.x && cx(p.rect) <= right(r) && Math.abs(cy(p.rect) - cy(r)) < h * 1.22,
          );
          if (!near.some((p) => cy(p.rect) < cy(r)) || !near.some((p) => cy(p.rect) > cy(r))) continue;
          end = Math.max(end, right(r) + 0.001);
          // Parentheses scaled to a fraction can have a text origin
          // above the numerator. Expand for a matching pair only.
          const close = runs.find(
            (p) =>
              p.text === ")" &&
              p.rect.x >= right(r) &&
              p.rect.x - right(r) < h * 0.4 &&
              cy(r) - cy(p.rect) > 0.5 * h &&
              cy(r) - cy(p.rect) < h,
          );
          if (
            close &&
            runs.some(
              (p) =>
                p.text === "(" &&
                p.rect.x > axis.rect.x &&
                p.rect.x < r.x &&
                Math.abs(cy(p.rect) - cy(close.rect)) < h * 0.1 &&
                Math.abs(p.rect.height - close.rect.height) < h * 0.1,
            )
          )
            overhang = { x: close.rect.x, y: cy(r) - h * 0.85, width: close.rect.width, height: h * 1.7 };
        }
      }
      const leftBound = Math.max(minX, main.rect.x - reach);
      const nearby = runs.filter(
        ({ rect: r }) =>
          (matrix && within(matrix, r)) ||
          (sameColumn(r) &&
            cx(r) >= leftBound &&
            cx(r) < Math.min(side, end) &&
            Math.abs(cy(r) - cy(axis?.rect ?? main.rect)) <
              (axis?.rect.height ?? main.rect.height) * (large ? 1.72 : 1.22) &&
            r.width < main.rect.width + 0.001),
      );
      const otherRows = rows.filter(
        (r) =>
          r !== row &&
          r.parts.some((p) => tag.test(p.text)) &&
          Math.abs(cy(r.rect) - cy(main.rect)) < main.rect.height * 2,
      );
      const otherParts = new Set(otherRows.flatMap((r) => r.parts));
      const extras = nearby.filter(
        (n) =>
          (!n.text.includes("=") || (large && n.rect.height < main.rect.height * 0.9)) &&
          n.text.length < 20 &&
          !otherParts.has(n) &&
          !prose.has(n) &&
          !tag.test(n.text),
      );
      // A pair of private-use delimiter pieces may extend past both
      // limits. Leave room for their ink without decoding either glyph.
      const paired = large && parts.filter((p) => /^\p{Co}$/u.test(p.text)).length >= 2;
      const padding = paired ? 0.005 : large ? 0.0025 : 0.0035;
      // Include short horizontal overbars (\bar{}) sitting directly above any
      // formula letter so the crop never chops them off.
      const cropMembers = [main.rect, ...spans, ...extras.map((n) => n.rect), ...(overhang ? [overhang] : [])];
      const baseBounds = union(cropMembers);
      const barRects = overbars
        .filter(
          (b) =>
            b.x >= Math.max(minX, baseBounds.x - 0.004) &&
            right(b) <= Math.min(side, right(baseBounds) + 0.004) &&
            b.y >= baseBounds.y - maxHeight * 0.55 &&
            b.y <= baseBounds.y + maxHeight * 0.35,
        )
        .map((b) => ({
          x: b.x,
          y: Math.max(0, b.y - Math.min(0.0018, maxHeight * 0.14)),
          width: b.width,
          height: b.height + Math.min(0.0024, maxHeight * 0.18),
        }));
      const minTopForBars = barRects.length ? Math.min(...barRects.map((b) => b.y)) : Infinity;
      const rect = union([...cropMembers, ...barRects], padding);
      // Math extension glyphs can have excess ascender space. Clip only
      // the spare margin where a neighbouring prose line would intrude,
      // while never clipping an overbar above the formula.
      for (const p of prose) {
        if (right(p.rect) <= rect.x || p.rect.x >= right(rect)) continue;
        const top = bottom(p.rect) + Math.min(0.0012, p.rect.height * 0.1);
        const safeTop = Math.min(top, minTopForBars);
        if (safeTop > rect.y && safeTop < main.rect.y && safeTop - rect.y < 0.009) {
          rect.height -= safeTop - rect.y;
          rect.y = safeTop;
        }
        if (p.rect.y > bottom(main.rect) && bottom(rect) > p.rect.y && bottom(rect) - p.rect.y < 0.009)
          rect.height = p.rect.y - rect.y;
      }
      if (!out.some((o) => within(o.rect, main.rect))) out.push({ text: label?.text ?? "", rect });
      if (out.length >= 18) return out;
    }
  }
  return out;
}

export function symbolMatches(symbol: string, evidence: RegionEvidence[]) {
  const key = symbol.replace(/[ _^]/g, "");
  if (!/^[\p{L}\p{N}\p{M}]+$/u.test(key)) return [];
  const pattern = new RegExp("(?<![\\p{L}\\p{N}])" + key + "(?![\\p{L}\\p{N}])", "u");
  return evidence.filter(
    (e) =>
      pattern.test(e.text) ||
      (key.length > 1 && symbol.includes("_") && e.text.includes(symbol.replace("_", " "))),
  );
}

export function formulaData(
  runs: Mark[],
  rect: Rect,
  evidence: RegionEvidence[],
  page: number,
  shapes: Shape[] = [],
) {
  const parts = runs.filter(
    (r) =>
      !tag.test(r.text) &&
      within(rect, r.rect) &&
      r.rect.x >= rect.x - 0.007 &&
      right(r.rect) <= right(rect) + 0.007,
  );
  const rows = lines(parts);
  const symbols: FormulaSymbol[] = [];
  const { tokens, matrix, uncertainGlyphs } = orderFormula(parts.slice(0, 400), rect, shapes);
  const matched = new Map<string, RegionEvidence[]>();
  for (const token of tokens.slice(0, 120)) {
    const text = token.text;
    const key = text.split("^")[0];
    const op = !/^\p{L}/u.test(key);
    if (!matched.has(key)) {
      const mentions = op
        ? []
        : symbolMatches(key, evidence)
            .filter((e) => e.page !== page || (!within(e.rect, rect) && !within(rect, e.rect)))
            .sort((a, b) => {
              const key = text.replace("_", "");
              const score = (e: RegionEvidence) =>
                (/(?:dimension|shape|matrix|vector|represents?|is |denotes?|where|定义|维度|表示|矩阵|向量|=\s*\d)/i.test(
                  e.text,
                )
                  ? 2
                  : 0) +
                (e.text.includes(key + " ∈") ||
                e.text.includes("vector " + key) ||
                e.text.includes("input " + key) ||
                e.text.includes("matrix " + key) ||
                e.text.includes(key + " is ")
                  ? 4
                  : 0) +
                (e.text.includes(key + " =") ? 2 : 0) +
                (e.text.length > 40 ? 1 : 0) +
                (e.page === page ? 0.6 : 0) -
                Math.abs(e.page - page) * 0.1 +
                (e.text.includes("dimension " + key) ? 4 : 0);
              return score(b) - score(a);
            });
      const nonRepeating = mentions
        .slice(0, 32)
        .filter(
          (e, i) =>
            !mentions.slice(0, i).some((other) => other.page === e.page && other.text.includes(e.text)),
        );
      matched.set(key, nonRepeating.slice(0, 5));
    }
    symbols.push({ ...token, mentions: matched.get(key)! });
  }
  return {
    matrix,
    uncertainGlyphs,
    text: rows
      .map((r) => [...r.text].map((c) => (unknown.test(c) ? "□" : c)).join(""))
      .join("\n")
      .slice(0, 1500),
    symbols,
  };
}
