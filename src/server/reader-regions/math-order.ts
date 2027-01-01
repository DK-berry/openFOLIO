import type { FormulaSymbol, SourceMark, RegionRect } from "@/shared/reader-regions";
import { cx, cy, lines, right, union, within, type Shape } from "./layout";

export const unknown = /[\p{Co}□\uFFFD\u0000-\u001F]/u;
const sum = /^[∑∏‖]$/;
const limit = /^(?:\p{L}+(?:[_^].+)?|\d+|[<>≤≥≠′〈〉=+−,∈∞/⊤()[\]·⋅∗*])$/u;
const token =
  /\p{L}{1,32}[\u0302\u0303\u0304]?|[\u0302\u0303\u0304]|\d+(?:\.\d+)?|[∑∏‖∫√∈∞∂∇⊙⊕⊗±∥∼=≈≤≥≠∝+−×÷/′〈〉,˜<>□⊤|∗*·⋅→←⇒()[\]{}]/gu;

// Standard multi-letter math identifiers, functions and acronyms that must
// never be split into single-letter factor products.
const PRESERVED_IDENTIFIERS = new Set([
  "PE",
  "FFN",
  "MLP",
  "SSM",
  "KL",
  "LN",
  "BN",
  "GN",
  "IN",
  "CNN",
  "RNN",
  "GNN",
  "GRU",
  "LSTM",
  "SVD",
  "PCA",
  "MLE",
  "MAP",
  "MSE",
  "MAE",
  "RMSE",
  "AUC",
  "IOU",
  "BLEU",
  "ROUGE",
  "ELBO",
  "MDP",
  "SGD",
  "AI",
  "ML",
  "RL",
  "LM",
  "LLM",
  "ReLU",
  "GELU",
  "SiLU",
  "ELU",
  "LayerNorm",
  "MultiHead",
  "Attention",
  "Concat",
  "Linear",
  "Conv",
  "sin",
  "cos",
  "tan",
  "exp",
  "log",
  "ln",
  "max",
  "min",
  "arg",
  "argmax",
  "argmin",
  "sup",
  "inf",
  "det",
  "dim",
  "tr",
  "diag",
  "softmax",
  "sigmoid",
  "tanh",
]);

const KERNED_IDENTIFIER = /^(?:P E|F F N|M L P|S S M|K L|L N|B N)$/;
const MATH_ALPHANUM_LETTERS = /^[\u{1D400}-\u{1D7FF}]{2,4}$/u;
const HARMLESS_NON_TOKEN = /^[\s.,;:'"…⋯⋮⋱\-~`^_]+$/u;

type Atom = Omit<FormulaSymbol, "mentions">;

// TeX assembles tall parentheses out of separate font glyphs. Their code
// points cannot be decoded reliably, but their extents still bound the rows.
export function delimiters(runs: SourceMark[]) {
  const columns = new Map<number, RegionRect[]>();
  for (const p of runs) {
    if (p.text.length !== 1 || !unknown.test(p.text)) continue;
    const x = Math.round(p.rect.x * 2000);
    if (!columns.has(x)) columns.set(x, []);
    columns.get(x)!.push(p.rect);
  }
  const spans: RegionRect[] = [];
  for (const column of columns.values()) {
    let group: RegionRect[] = [];
    for (const r of column.sort((a, b) => a.y - b.y)) {
      const prev = group.at(-1);
      if (prev && r.y - prev.y > prev.height * 2) {
        if (group.length >= 3) spans.push(union(group));
        group = [];
      }
      group.push(r);
    }
    if (group.length >= 3) spans.push(union(group));
  }
  return spans;
}

function tokenize(parts: SourceMark[]) {
  const atoms: Atom[] = [];
  let unmappedChars = false;
  const single = new Set(
    parts.flatMap((p) => (p.text.match(/\p{L}+/gu) ?? []).map((w) => w.normalize("NFKD"))),
  );
  for (const p of parts) {
    // PDF.js inserts spaces between kerned math letters in the same run.
    // Collapse math-alphabet kerning spaces and known two-letter identifiers
    // (such as "P E" -> "PE"). Offsets are in glyphs, not UTF-16 units.
    let source = p.text.replace(/(?<=[\u{1d400}-\u{1d7ff}]) (?=[\u{1d400}-\u{1d7ff}])/gu, "");
    if (KERNED_IDENTIFIER.test(source.trim())) source = source.replace(/\s+/g, "");
    const length = [...source].length;
    let covered = 0;
    for (const m of source.matchAll(token)) {
      if (m.index > covered) {
        const gap = source.slice(covered, m.index);
        if (gap && !HARMLESS_NON_TOKEN.test(gap)) unmappedChars = true;
      }
      covered = m.index + m[0].length;
      const word = m[0];
      const norm = word.normalize("NFKD");
      // Split implicit products (e.g. CB, CAB, QK, xW, math-italic products)
      // while preserving standard multi-letter functions and acronyms (PE, FFN, sin, exp).
      const shouldSplit =
        !PRESERVED_IDENTIFIERS.has(norm) &&
        ((/^[A-Z]{2,4}$/.test(norm) &&
          ([...norm].every((s) => single.has(s)) || MATH_ALPHANUM_LETTERS.test(word))) ||
          /^[a-z][A-Z]{1,2}$/.test(norm) ||
          /^[a-zA-Z][\p{Script=Greek}]$/u.test(norm) ||
          /^[\p{Script=Greek}][a-zA-Z]$/u.test(norm));
      const items = shouldSplit ? [...word] : [word];
      let offset = [...source.slice(0, m.index)].length;
      for (const text of items) {
        atoms.push({
          text,
          rect: {
            ...p.rect,
            x: p.rect.x + (p.rect.width * offset) / length,
            width: (p.rect.width * [...text].length) / length,
          },
        });
        offset += [...text].length;
        if (atoms.length === 420) return { atoms, unmappedChars };
      }
    }
    if (covered < source.length) {
      const tail = source.slice(covered);
      if (tail && !HARMLESS_NON_TOKEN.test(tail)) unmappedChars = true;
    }
  }
  return { atoms, unmappedChars };
}

function isRadicalVinculum(bar: RegionRect, atoms: Atom[]) {
  return atoms.some(
    (a) =>
      a.text === "√" &&
      Math.abs(right(a.rect) - bar.x) < Math.max(0.004, a.rect.height * 0.38) &&
      bar.y >= a.rect.y - a.rect.height * 0.2 &&
      bar.y <= a.rect.y + a.rect.height * 1.35,
  );
}

// Work from smaller scripts to their parents. Two tracks may start at
// exactly the same x. An index may itself be indexed (e.g. j ∈ N_i).
function attach(atoms: Atom[], shapes: Shape[] = []) {
  const used = new Set<Atom>();
  const usedOverbars = new Set<Shape>();
  const live = () => atoms.filter((p) => !used.has(p));
  // Keep the original baseline after attaching a child. Its expanded
  // hit area must not change the height used to recognize a parent.
  const nominal = new Map(atoms.map((a) => [a, a.rect]));
  const box = (a: Atom) => nominal.get(a)!;
  const isAccent = (a: Atom) => /^[ˆ˜\u0302\u0303\u0304]$/.test(a.text);
  for (const accent of atoms.filter(isAccent)) {
    const bases = atoms.filter((a) => {
      const r = a.rect,
        h = r.height;
      const dy = cy(r) - cy(accent.rect);
      return (
        !isAccent(a) &&
        /^\p{L}$/u.test(a.text) &&
        Math.abs(cx(accent.rect) - cx(r)) < h * 0.34 &&
        (!/^\p{M}$/u.test(accent.text) ||
          (Math.abs(accent.rect.x - r.x) < h * 0.16 && Math.abs(dy) < h * 0.1)) &&
        dy >= -h * 0.04 &&
        dy < h &&
        accent.rect.height >= 0.8 * h &&
        accent.rect.height <= 1.3 * h
      );
    });
    if (bases.length !== 1) {
      accent.text = "□";
      continue;
    }
    const base = bases[0];
    base.text += /^[ˆ\u0302]$/.test(accent.text)
      ? "\u0302"
      : accent.text === "\u0304"
        ? "\u0304"
        : "\u0303";
    base.rect = union([accent.rect, base.rect]);
    used.add(accent);
  }
  // Associate short horizontal vector overbars (\bar{}) with the single letter
  // directly beneath them (e.g. Ā, B̄, K̄), excluding fraction bars and radical vinculums.
  for (const s of shapes) {
    if (
      s.type !== "line" ||
      s.rect.height >= 0.0015 ||
      s.rect.width < 0.0035 ||
      s.rect.width > 0.032
    )
      continue;
    const bar = s.rect;
    if (isRadicalVinculum(bar, atoms)) continue;
    const hasAbove = atoms.some(
      (a) =>
        !used.has(a) &&
        cx(a.rect) >= bar.x - 0.002 &&
        cx(a.rect) <= right(bar) + 0.002 &&
        cy(a.rect) < bar.y &&
        bar.y - cy(a.rect) < Math.max(0.018, a.rect.height * 1.3),
    );
    if (hasAbove) continue;
    const candidates = atoms.filter((a) => {
      if (used.has(a) || !/^\p{L}$/u.test(a.text)) return false;
      const r = box(a),
        h = r.height;
      return (
        Math.abs(cx(bar) - cx(r)) < Math.max(r.width * 0.55, h * 0.38) &&
        bar.y >= r.y - h * 0.45 &&
        bar.y <= r.y + h * 0.25 &&
        bar.width <= Math.max(r.width * 1.65, h * 1.45)
      );
    });
    if (candidates.length === 1) {
      const target = candidates[0];
      target.text += "\u0304";
      target.rect = union([target.rect, bar]);
      usedOverbars.add(s);
    }
  }
  const ordered = atoms.slice().sort((a, b) => box(a).height - box(b).height);
  const byX = (a: Atom, b: Atom) => a.rect.x - b.rect.x;
  for (const base of ordered) {
    if (
      used.has(base) ||
      !/^(?:\p{L}+\p{M}?|∥|\d+(?:\.\d+)?|[)\]}])$/u.test(base.text)
    )
      continue;
    const r = box(base),
      h = r.height;
    const smaller = live()
      .filter(
        (a) =>
          box(a).height < h * (/^[,=<>≤≥]$/.test(a.text) ? 0.91 : 0.86) &&
          box(a).height > h * 0.45 &&
          Math.abs(cy(box(a)) - cy(r)) < h * 0.61 &&
          limit.test(a.text) &&
          a.rect.x >= right(r) - h * 0.26,
      )
      .sort(byX);
    const group = [base.rect];
    for (const sign of [1, -1]) {
      // Closing delimiters like )^−1 only accept superscripts or subscripts
      // directly adjacent to their right edge; numbers like 10000^{...} accept scripts too.
      const track = smaller.filter((a) => sign * (cy(box(a)) - cy(r)) > h * 0.055);
      let end = right(r);
      const script: Atom[] = [];
      for (const a of track) {
        if (
          a.rect.x - end > h * (script.length ? 0.19 : 0.29) ||
          a.rect.x < end - h * 0.26 ||
          (script.length && Math.abs(cy(box(a)) - cy(box(script[0]))) > h * 0.23)
        )
          break;
        if (!script.length && /^[=∈,〉)\]}]$/.test(a.text)) break;
        script.push(a);
        end = right(a.rect);
      }
      if (!script.length) continue;
      for (const a of script) {
        used.add(a);
        group.push(a.rect);
      }
      const text = script.map((a) => a.text).join("");
      // A prime on a smaller, already indexed letter belongs to that
      // letter. Keep it inside the parent subscript when nesting.
      if (sign === 1 && script.length === 1 && text.endsWith("^′"))
        base.text += "_" + text.slice(0, -2) + "′";
      else base.text += (sign === 1 ? "_" : "^") + text;
    }
    base.rect = union(group);
  }
  // Preserve paired bars around an indexed operand (including a limit).
  // Unpaired conditionals and unrelated bars from adjacent rows cannot
  // establish an absolute value and must not migrate into a nearby sum.
  const bars = live().filter((a) => a.text === "|");
  if (bars.length) {
    for (const a of live()) {
      if (!/^\p{L}/u.test(a.text)) continue;
      const r = box(a),
        h = r.height;
      const adjacent = bars.filter(
        (b) =>
          !used.has(b) && Math.abs(cy(b.rect) - cy(r)) < h * 0.2 && Math.abs(b.rect.height - h) < h * 0.2,
      );
      const left = adjacent.find((b) => Math.abs(right(b.rect) - a.rect.x) < 0.28 * h);
      const end = adjacent.find((b) => Math.abs(b.rect.x - right(a.rect)) < 0.28 * h);
      if (!left || !end || left === end) continue;
      a.text = "|" + a.text + "|";
      a.rect = union([left.rect, a.rect, end.rect]);
      used.add(left);
      used.add(end);
    }
    for (const b of bars) used.add(b);
  }
  const limitText = (line: Atom[]) => line.map((a) => a.text.replace(/\^′$/u, "′")).join("");
  // In a compact sum both limits can be to the right of the glyph, with
  // their centers below its nominal center. Require two small aligned
  // tracks touching the operator. Never consume a following fraction.
  for (const s of live().filter((a) => /^[∑∏]$/.test(a.text))) {
    const h = s.rect.height;
    const side = live()
      .filter(
        (a) =>
          box(a).height < h * 0.9 &&
          box(a).height > h * 0.45 &&
          a.rect.x >= right(s.rect) - h * 0.12 &&
          a.rect.x < right(s.rect) + 2.5 * h,
      )
      .sort(byX);
    const track = (start: number, end: number) => {
      const row: Atom[] = [];
      let x = right(s.rect);
      for (const a of side) {
        const dy = (cy(box(a)) - cy(s.rect)) / h;
        if (dy < start || dy > end) continue;
        if (
          Math.abs(a.rect.x - x) > 0.14 * h ||
          !limit.test(a.text) ||
          (row.length && Math.abs(cy(box(a)) - cy(box(row[0]))) > h * 0.14)
        )
          break;
        row.push(a);
        x = right(a.rect);
      }
      return row;
    };
    const upper = track(0.1, 0.65),
      lower = track(0.75, 1.5);
    if (!lower.some((a) => /^[=∈]$/.test(a.text))) continue;
    if (!upper.length) {
      // An incomplete side track must not fall through to the centered
      // case and pull unrelated terms into the operator's limits.
      s.text += "□";
      continue;
    }
    s.text += "_" + limitText(lower) + "^" + limitText(upper);
    const both = [...upper, ...lower];
    s.rect = union([s.rect, ...both.map((a) => a.rect)]);
    for (const a of both) used.add(a);
  }
  const sums = live().filter((a) => sum.test(a.text));
  const limits = new Map<Atom, Atom[]>();
  for (const s of sums) limits.set(s, []);
  for (const a of live()) {
    const candidates = sums
      .filter((s) => {
        const h = s.rect.height,
          dy = cy(a.rect) - cy(s.rect),
          dx = cx(a.rect) - cx(s.rect);
        return (
          a.text !== "∂" &&
          box(a).height < h * 0.92 &&
          dy > -h * 1.2 &&
          dy < h * 2.7 &&
          dx >= -Math.max(h * 0.56, s.rect.width * 0.7) &&
          dx < Math.max(h * 0.65, s.rect.width * (dy > h * 0.7 ? 2.3 : 0.7))
        );
      })
      .sort((l, r) => Math.abs(cx(a.rect) - cx(l.rect)) - Math.abs(cx(a.rect) - cx(r.rect)));
    if (candidates.length) limits.get(candidates[0])!.push(a);
  }
  for (const [s, items] of limits) {
    const group = [s.rect];
    for (const sign of [1, -1]) {
      const line = items.filter((a) => (cy(a.rect) - cy(s.rect)) * sign > 0).sort(byX);
      if (!line.length) continue;
      s.text += (sign === 1 ? "_" : "^") + limitText(line);
      for (const a of line) {
        used.add(a);
        group.push(a.rect);
      }
    }
    s.rect = union(group);
  }
  const remaining = live().filter((a) => !/^[,˜]$/.test(a.text));
  // Drop unpaired stray delimiters (e.g. a clipped "(" from an adjacent run)
  // while keeping balanced pairs and any delimiter carrying a script (e.g. )^−1).
  const pairs: Array<[string, string]> = [
    ["(", ")"],
    ["[", "]"],
    ["{", "}"],
  ];
  const drop = new Set<Atom>();
  for (const [open, close] of pairs) {
    const stack: Atom[] = [];
    for (const a of remaining) {
      if (a.text === open) stack.push(a);
      else if (a.text === close || a.text.startsWith(close + "^") || a.text.startsWith(close + "_")) {
        if (stack.length) stack.pop();
        else if (a.text === close) drop.add(a);
      }
    }
    for (const unmatched of stack) drop.add(unmatched);
  }
  return {
    atoms: remaining.filter((a) => !drop.has(a)),
    usedOverbars,
    unbalancedDelimiters: drop.size > 0,
  };
}

export function orderFormula(parts: SourceMark[], rect: RegionRect, shapes: Shape[]) {
  const { atoms: rawAtoms, unmappedChars } = tokenize(parts);
  const { atoms, usedOverbars, unbalancedDelimiters } = attach(rawAtoms, shapes);
  const stacks = delimiters(parts).sort((a, b) => a.x - b.x);
  const matrix = stacks.length >= 2;
  const uncertainGlyphs =
    unmappedChars ||
    unbalancedDelimiters ||
    atoms.some((a) => a.text.includes("□")) ||
    parts.some((p) => unknown.test(p.text) || p.text === "~") ||
    atoms.length > 120;
  const order = (items: Atom[]) =>
    lines(items).flatMap((row, i) => row.parts.map((a) => ({ ...a, row: i }) as Atom));
  if (matrix) {
    const left = stacks[0],
      end = stacks.at(-1)!;
    const before = atoms.filter((a) => cx(a.rect) < left.x).sort((a, b) => a.rect.x - b.rect.x);
    const grid = order(atoms.filter((a) => cx(a.rect) >= left.x && cx(a.rect) <= right(end)));
    const after = atoms.filter((a) => cx(a.rect) > right(end)).sort((a, b) => a.rect.x - b.rect.x);
    return { tokens: [...before, ...grid, ...after], matrix, uncertainGlyphs };
  }
  // Keep a fraction as one slot on the baseline. Its numerator is read
  // before the denominator, regardless of their relative widths.
  const blocks = new Map<SourceMark, Atom[]>();
  let outside = atoms;
  for (const s of shapes
    .filter(
      (s) =>
        s.type === "line" &&
        !usedOverbars.has(s) &&
        within(rect, s.rect) &&
        s.rect.height < 0.00085 &&
        s.rect.width > 0.008 &&
        s.rect.width < rect.width,
    )
    .slice(0, 12)) {
    const bar = s.rect;
    const local = outside.filter(
      (a) =>
        cx(a.rect) >= bar.x &&
        cx(a.rect) <= right(bar) &&
        Math.abs(cy(a.rect) - cy(bar)) < Math.max(0.018, a.rect.height * 1.3),
    );
    const upper = local.filter((a) => {
      // A radical's text box can straddle the rule. Its attached overbar
      // and operand determine which side it belongs on.
      if (
        a.text === "√" &&
        local.some(
          (b) =>
            b !== a &&
            Math.abs(b.rect.x - right(a.rect)) < 0.002 &&
            b.rect.y >= bar.y &&
            Math.abs(b.rect.y - a.rect.y) < a.rect.height,
        )
      )
        return false;
      return cy(a.rect) < cy(bar);
    });
    const lower = local.filter((a) => !upper.includes(a));
    if (!upper.length || !lower.length) continue;
    outside = outside.filter((a) => !local.includes(a));
    blocks.set({ text: "", rect: { ...bar, y: bar.y - 0.005, height: 0.01 } }, [
      ...upper.sort((a, b) => a.rect.x - b.rect.x).map((a) => ({ ...a, part: "numerator" as const })),
      ...lower.sort((a, b) => a.rect.x - b.rect.x).map((a) => ({ ...a, part: "denominator" as const })),
    ]);
  }
  const tokens = lines([...outside, ...blocks.keys()]).flatMap((row) =>
    row.parts.flatMap((a) => blocks.get(a) ?? [a]),
  );
  return { tokens: tokens as Atom[], matrix, uncertainGlyphs };
}
