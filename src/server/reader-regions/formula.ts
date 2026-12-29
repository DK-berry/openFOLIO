import type {
  SourceMark as Mark,
  RegionRect as Rect,
  RegionEvidence,
  FormulaSymbol,
} from "@/shared/reader-regions";
import { bottom, cx, cy, joined, lines, right, union, within } from "./layout";

const tag = /^[（(](?:[A-Z]\.?)?\d{1,3}[a-z]?[)）]$/;
const relation = /[=≈∝≃≡≤≥↦∼]/u;
const math = /[∑∏∫√∈∞∂∇⊙⊕±∥∼=≈≤≥∝]/u;

export function formulas(runs: Mark[]) {
  const rows = lines(runs);
  const out: Mark[] = [];
  let candidatesLeft = 64;
  for (const row of rows) {
    if (row.parts.length > 256) continue;
    const labels = row.parts.filter((p) => tag.test(p.text));
    const cols = labels.length ? labels.slice(0, 2) : [undefined];
    for (const label of cols) {
      const left =
        label && label.rect.x > 0.54 && row.parts.some((m) => cx(m.rect) < 0.5 && tag.test(m.text));
      const candidates = row.parts.filter(
        (m) => (!left || cx(m.rect) > 0.5) && (!label || cx(m.rect) < label.rect.x),
      );
      if (!candidates.length) continue;
      // A numbered display in the right column may share its baseline with
      // prose in the left. Stop at the column gutter, not at the page edge.
      const cut = candidates.findIndex(
        (p, i) =>
          i > 0 &&
          p.rect.x > 0.49 &&
          right(candidates[i - 1].rect) < 0.5 &&
          p.rect.x - right(candidates[i - 1].rect) > 0.035,
      );
      const parts =
        cut > 0 && label && candidates.slice(cut).some((p) => math.test(p.text))
          ? candidates.slice(cut)
          : candidates;
      const main = joined(parts);
      if (
        !math.test(main.text) ||
        main.text.length > 180 ||
        /[a-z]{3,}\s+[a-z]{3,}\s+[a-z]{3,}/i.test(main.text)
      )
        continue;
      if (
        !label &&
        (/\b(?:i\.e\.|e\.g\.|where|such as|which)\s*/i.test(main.text) ||
          !relation.test(main.text) ||
          main.rect.width > 0.56 ||
          Math.abs(cx(main.rect) - 0.5) > 0.135)
      )
        continue;
      if (--candidatesLeft < 0) return out;
      const side = label?.rect.x ?? 1;
      const dx = main.rect.height * 1.5;
      const nearby = runs.filter(
        ({ rect: r }) =>
          cx(r) >= main.rect.x - dx &&
          cx(r) < Math.min(side, right(main.rect) + dx) &&
          Math.abs(cy(r) - cy(main.rect)) < main.rect.height * 1.13 &&
          r.width < main.rect.width + 0.001,
      );
      const otherRows = rows.filter(
        (r) =>
          r !== row &&
          r.parts.some((p) => tag.test(p.text)) &&
          Math.abs(cy(r.rect) - cy(main.rect)) < main.rect.height * 2,
      );
      const otherParts = new Set(otherRows.flatMap((r) => r.parts));
      const extras = nearby.filter(
        (n) => !n.text.includes("=") && n.text.length < 20 && !otherParts.has(n),
      );
      const rect = union([main.rect, ...extras.map((n) => n.rect)], 0.0035);
      if (!out.some((o) => within(o.rect, main.rect))) out.push({ text: label?.text ?? "", rect });
      if (out.length >= 18) return out;
    }
  }
  return out;
}

export function symbolMatches(symbol: string, evidence: RegionEvidence[]) {
  const key = symbol.replace(/[ _^]/g, "");
  if (!/^[\p{L}\p{N}]+$/u.test(key)) return [];
  const pattern = new RegExp("(?<![\\p{L}\\p{N}])" + key + "(?![\\p{L}\\p{N}])", "u");
  return evidence.filter(
    (e) =>
      pattern.test(e.text) ||
      (key.length > 1 && symbol.includes("_") && e.text.includes(symbol.replace("_", " "))),
  );
}

export function formulaData(runs: Mark[], rect: Rect, evidence: RegionEvidence[], page: number) {
  const parts = runs.filter(
    (r) => within(rect, r.rect) && r.rect.x >= rect.x - 0.007 && right(r.rect) <= right(rect) + 0.007,
  );
  const rows = lines(parts);
  const symbols: FormulaSymbol[] = [];
  const significant = parts
    .slice(0, 400)
    .flatMap((p) =>
      Array.from(p.text.matchAll(/\p{L}{1,32}|\d+|[∑∏∫√∈∞∂∇⊙⊕±∥∼=≈≤≥∝+−×÷/]/gu), (m) => ({
        text: m[0],
        rect: {
          ...p.rect,
          x: p.rect.x + (p.rect.width * m.index) / p.text.length,
          width: (p.rect.width * m[0].length) / p.text.length,
        },
      })),
    )
    .sort((a, b) => a.rect.x - b.rect.x);
  for (const [i, part] of significant.slice(0, 100).entries()) {
    if (/^\d+$/.test(part.text)) continue;
    const next = significant[i + 1],
      prev = significant[i - 1];
    const isScript = (l: Mark, r: Mark) =>
      r.rect.height < l.rect.height * 0.84 &&
      Math.abs(r.rect.x - right(l.rect)) < 0.004 &&
      Math.abs(cy(l.rect) - cy(r.rect)) < l.rect.height * 0.85 &&
      /^[\p{L}\d]+$/u.test(r.text) &&
      /^\p{L}+$/u.test(l.text);
    if (prev && isScript(prev, part)) continue;
    const script = next && isScript(part, next) ? next : null;
    const op = /^[^\p{L}]/u.test(part.text);
    const labels =
      part.text.length > 1 &&
      /^[A-Z]{2,3}$/.test(part.text) &&
      [...part.text].every((s) => significant.some((p) => p.text === s))
        ? [...part.text]
        : [part.text];
    for (const [j, base] of labels.entries()) {
      const suffix =
        script && j === labels.length - 1
          ? (bottom(script.rect) > bottom(part.rect) ? "_" : "^") + script.text
          : "";
      const text = base + suffix;
      if (symbols.some((s) => s.text === text)) continue;
      const box = {
        ...part.rect,
        x: part.rect.x + (part.rect.width * j) / labels.length,
        width: part.rect.width / labels.length,
      };
      const mentions = op
        ? []
        : symbolMatches(suffix.startsWith("^") ? base : text, evidence)
            .filter((e) => e.page !== page || !within(e.rect, rect))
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
      symbols.push({
        text,
        rect: suffix && script ? union([box, script.rect]) : box,
        mentions: nonRepeating.slice(0, 5),
      });
    }
    if (symbols.length >= 26) break;
  }
  return {
    text: rows
      .map((r) => r.text)
      .join("\n")
      .slice(0, 1500),
    symbols,
  };
}
