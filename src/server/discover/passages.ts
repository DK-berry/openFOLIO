import type { DiscoverHit } from "@/shared/discover";
import { pageText, quotePreview } from "@/shared/reader-source";
import { match, type Clues } from "./rank";

export type Fragment = Pick<DiscoverHit, "kind" | "excerpt" | "quote">;

function excerpt(text: string, start: number, length: number) {
  const at = Math.max(0, start);
  const from = at > 0 && /\w/.test(text[at - 1]) ? text.indexOf(" ", at) + 1 : at;
  return quotePreview(text.slice(from || at).trimStart(), length);
}

// Caption labels and displayed equalities are anchors. Context is bounded to
// the same physical page and is kept distinct from the anchored quotation.
export function fragments(raw: string) {
  const text = pageText(raw.slice(0, 64_000)).trim();
  const result: Fragment[] = [];
  if (/^(?:references|bibliography|参考文献)\b/i.test(text) || (text.match(/\[\d+\]/g)?.length ?? 0) >= 9 && /doi:|et al\./i.test(text)) return result;
  const labels = /(?:\b(fig(?:ure)?\.?|tab(?:le)?\.?)\s*|([图表])\s*)[A-Z]?\d+(?:\.\d+)*(?:\s*[:.：‒–—-]|\s+(?=[A-Z][a-z]))/gu;
  for (const found of text.matchAll(new RegExp(labels.source, "giu"))) {
    const at = found.index;
    if (/[A-Za-z]\s+$/u.test(text.slice(0, at)) && !/[:：‒–—-]$/.test(found[0]) &&
        !/^[A-Z]/.test(text[at+found[0].length] ?? "")) continue;
    if (/\b(?:see|in|as|cf|from|of|by|on|and|to|shown)\s*$/i.test(text.slice(Math.max(0, at - 12), at))) continue;
    const quote = excerpt(text, at, 180);
    if (quote.length >= 10) result.push({
      kind: /^tab|表/i.test(found[0]) ? "table" : "figure",
      quote, excerpt: excerpt(text, at - 100, 510),
    });
  }
  // Require an equation marker, mathematical expression or a non-ASCII
  // operator. A list number, year or sample size alone is not an equation.
  for (const op of text.matchAll(/[=≈≡∝≤≥∑∫∏]/gu)) {
    const near = text.slice(Math.max(0, op.index - 34), op.index + 90);
    if (!/[∝∑∫∏σδμΔ√∂λ]|[−+*/^×]|[a-zA-Z]\s*\([^)]{1,25}\)|\(\d{1,3}[a-z]?\)/u.test(near)) continue;
    const quote = excerpt(text, op.index - 40, 118);
    if (quote.length >= 8) result.push({ kind: "formula", quote, excerpt: excerpt(text, op.index - 200, 440) });
    if (result.length > 48) break;
  }
  for (let i = 0; i < text.length; i += 260) {
    const value = excerpt(text, i, 380);
    if (value.length >= 12) result.push({ kind: "text", excerpt: value });
  }
  return result;
}

export function scored(q: Clues, raw: string) {
  const hits = [];
  for (const f of fragments(raw)) {
    const result = match(q, f.excerpt, f.kind);
    if (!result) continue;
    const at = f.excerpt.toLowerCase().indexOf(result.terms[0]?.toLowerCase());
    const quote = f.quote ?? excerpt(f.excerpt, at - 32, 122);
    const direct = match(q, quote, f.kind);
    const score = result.score + (f.kind !== "text" ? 4 : 0) + (direct ? 2 : 0);
    hits.push({ ...f, ...result, quote, score });
  }
  return hits.sort((a,b) => b.score - a.score);
}
