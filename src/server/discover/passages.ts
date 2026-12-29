import type { DiscoverHit } from "@/shared/discover";
import { pageText, quotePreview } from "@/shared/reader-source";
import { match, type Clues } from "./rank";
import { readingBlocks, readingOrder } from "./reading-order";

export type Fragment = Pick<DiscoverHit, "kind" | "excerpt" | "quote">;

function excerpt(text: string, start: number, length: number) {
  const at = Math.max(0, start);
  const from = at > 0 && /\w/.test(text[at - 1]) ? text.indexOf(" ", at) + 1 : at;
  // quotePreview iterates its input by code point. Bound that work even for
  // long, densely laid out pages and retain the next character for word checks.
  const offset = from || at;
  return quotePreview(text.slice(offset, offset + 2 * length + 4).trimStart(), length);
}

// Caption labels and displayed equalities are anchors. Context is bounded to
// the same physical page and is kept distinct from the anchored quotation.
export function fragments(raw: string) {
  // Keep sliding windows and definition lookups inside the same column.
  return readingBlocks(raw).flatMap(blockFragments);
}

function blockFragments(input: string) {
  const text = pageText(input).trim();
  const result: Fragment[] = [];
  if (
    /^(?:references|bibliography|参考文献)\b/i.test(text) ||
    ((text.match(/\[\d+\]/g)?.length ?? 0) >= 9 && /doi:|et al\./i.test(text))
  )
    return result;
  const labels =
    /(?:^|\n[ \t]*| {5,})((?:fig(?:ure)?\.?|tab(?:le)?\.?|[图表])[ \t]*[A-Z]?\d+(?:\.\d+)*(?:\s*[:.：‒–—-]|\s+(?=[A-Z][a-z])))/giu;
  for (const found of input.matchAll(labels)) {
    const label = found[1];
    const at = found.index + found[0].length - label.length;
    if (/^(?:fig|tab)\. /i.test(label) && !/[:：]/.test(label) && !/(?:\n|^)\s*$/.test(input.slice(0, at)))
      continue;
    const caption = pageText(
      input.slice(at, at + 1500).split(/\n\s*\n|(?:\n| {6,})(?:Figure|Table) \d+[:.]/)[0],
    );
    const quote = quotePreview(caption, 180);
    if (quote.length >= 10)
      result.push({
        kind: /^tab|表/i.test(label) ? "table" : "figure",
        quote,
        excerpt: quotePreview(caption, 820),
      });
    if (result.length >= 20) break;
  }
  // Require an equation marker, mathematical expression or a non-ASCII
  // operator. A list number, year or sample size alone is not an equation.
  const boundary = /(?:figure|table|fig\.)\s*\d+[:.]|(?:[.!?]|otherwise)\s+(?=[A-Z])|[。！？]/giu;
  for (const op of text.matchAll(/[=≈≡∝≤≥∑∫∏←↦]/gu)) {
    const near = text.slice(Math.max(0, op.index - 34), op.index + 90);
    const rhs = text.slice(op.index + 1, op.index + 48);
    if (
      !/[∝∑∫∏σδμΔ√∂λ]|[−+*/^×]|[a-zA-Z]\s*\([^)]{1,25}\)|\(\d{1,3}[a-z]?\)/u.test(near) ||
      (/^\s*\d+(?:\.\d+)?\s/u.test(rhs) && !/[+*/^×∑∫∏]|[a-zA-Z]\([^)]{1,20}\)|\(\d{1,3}\)/u.test(rhs))
    )
      continue;
    const start = Math.max(0, op.index - 165);
    const before = text
      .slice(start, op.index)
      .replace(start && /\w/.test(text[start - 1]) ? /^\w+\s*/ : /^\s+/, "");
    let left = before.split(boundary).at(-1)!;
    // A standalone display can follow an explicit verbal introduction.
    // Keep that lead-in only if the next sentence is just a mathematical LHS.
    if (/^[\p{L}][\p{L}\d_]{0,8}(?:\([^()]{1,20}\))?$/u.test(left.trim())) {
      const lead = before.slice(0, before.length - left.length);
      if (/(?:function|equation|expression|formula|公式|函数)[.。]\s*$/iu.test(lead))
        left = lead.trimEnd().slice(0, -1).split(boundary).at(-1)! + lead.trimEnd().slice(-1) + " " + left;
    }
    const right = text.slice(op.index, op.index + 116).split(boundary)[0];
    const context = left + right;
    const quote = excerpt(context, left.length - 108, 168);
    if (quote.length >= 8) result.push({ kind: "formula", quote, excerpt: context });
    if (result.length > 48) break;
  }
  for (let i = 0; i < text.length; i += 260) {
    const value = excerpt(text, i, 380);
    if (value.length >= 12) result.push({ kind: "text", excerpt: value });
  }
  return result;
}

// Expand only explicit, unambiguous abbreviations in the same paper.
export function definitions(pages: { text: string }[]) {
  const result = new Map<string, string>();
  for (const { text } of pages) {
    for (const m of readingOrder(text).matchAll(
      /\b((?:[A-Z][a-z-]+[ \t]+){1,5}[A-Z][a-z-]+) \(([A-Z]{2,8})\)/g,
    )) {
      const words = m[1].split(/\s+/).slice(-m[2].length);
      const initials = words.map((w) => w[0]).join("");
      if (initials !== m[2] && !(initials.length >= 3 && m[2].startsWith(initials))) continue;
      const term = words.join(" ");
      result.set(m[2], result.has(m[2]) && result.get(m[2]) !== term ? "" : term);
      if (result.size > 80) return result;
    }
  }
  return result;
}

export function scored(q: Clues, raw: string, glossary?: Map<string, string>) {
  const hits = [];
  for (const f of fragments(raw)) {
    const definitions = new Set<string>();
    if (glossary?.size)
      for (const [, key] of f.excerpt.matchAll(/\b([A-Z]{2,8})s?\b/g)) {
        const term = glossary.get(key);
        if (term && !f.excerpt.includes(term)) definitions.add(key + " · " + term);
      }
    const evidence = [f.excerpt, ...definitions].join(" · ");
    const result = match(q, evidence, f.kind);
    if (!result) continue;
    const at = f.excerpt.toLowerCase().indexOf(result.terms[0]?.toLowerCase());
    const quote = f.quote ?? excerpt(f.excerpt, at - 32, 122);
    const direct = match(q, quote, f.kind);
    const distance = f.kind === "formula" ? Math.abs(f.excerpt.search(/[=≈≡∝≤≥∑∫∏]/u) - at) : 0;
    const defined = /denot(?:e|es|ed by)|defined (?:as|by)|given by|定义为|记为/i.test(quote);
    const score =
      result.score +
      (f.kind === "text" ? 0 : f.kind === "formula" ? 4 : 6) +
      Number(defined) * 3 +
      (direct ? 2 : 0) +
      (f.kind === "formula" && at >= 0 && at < f.excerpt.indexOf("=") ? 2 : 0) +
      (f.kind === "formula" ? Math.max(0, 2 - distance / 36) : 0);
    hits.push({
      ...f,
      ...result,
      quote,
      score,
      definition: definitions.size ? [...definitions].join(" · ") : undefined,
    });
  }
  return hits.sort((a, b) => b.score - a.score);
}
