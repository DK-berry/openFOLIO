// A crop can contain just punctuation, indices or a footnote marker. Keep
// explicit user queries and symbol selections out of this heuristic.
const words = /[\p{L}][\p{L}\p{M}\p{N}-]*/gu;
const filler = /^(?:the|and|for|that|this|with|from|are|was|were|figure|table|equation|shows?|illustrates?|overview|diagram|schematic)$/i;
const han = /\p{Script=Han}/u;

function terms(line: string) {
  return (line.match(words) ?? []).filter(
    (word) => (word.length > 2 || han.test(word) || /^[A-Z]{2}$/u.test(word)) && !filler.test(word),
  );
}

function phrase(caption: string) {
  const cleaned = caption
    .replace(/^(?:fig(?:ure)?|tab(?:le)?|eq(?:uation)?|[图表式])\.?\s*[\dA-Z]+(?:[.-]\d+)*[.：:、\s-]*/i, "")
    .replace(/-\s*\n(?=\p{Ll})/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  // Prefer short named phrases over the surrounding explanation. Fall back
  // to the leading descriptive clause for sentence-case or CJK captions.
  const names = cleaned.match(/\b[A-Z][a-zA-Z-]+(?:\s+[A-Z][a-zA-Z-]+){1,5}\b/g) ?? [];
  const named = names.filter((name) => terms(name).length > 1)
    .sort((a, b) => terms(b).length - terms(a).length)[0];
  if (named) return named;
  for (const clause of cleaned.split(/[.。;；:：!?！？]/)) {
    if (!terms(clause).length) continue;
    return clause.trim()
      .replace(/^(?:an?\s+|the\s+)?(?:overview|diagram|schematic|illustration)\s+of\s+/i, "")
      .split(/\s+/).slice(0, 10).join(" ").slice(0, 96);
  }
  return "";
}

export type QueryOrigin = "captionQuery" | "nearbyQuery";

export function selectionQuery(text: string, nearby: string[], caption: string):
  { query: string; origin?: QueryOrigin } {
  const tokens = terms(text);
  if (tokens.length > 1 || tokens.some((t) => han.test(t) && t.length >= 4)) return { query: text };
  // Single labels are useful if they stand alone, unlike a run of math
  // fragments with one surviving subscript.
  const label = (value: string) => value.length <= 60 && terms(value).length > 0 &&
    /^[\p{L}\p{M}\p{N} /-]+$/u.test(value) && value.split(/\s+/).length <= 5;
  if (label(text)) return { query: text };
  const adjacent = nearby.find(label);
  if (adjacent) return { query: adjacent, origin: "nearbyQuery" };
  const query = phrase(caption);
  return query ? { query, origin: "captionQuery" } : { query: "" };
}
