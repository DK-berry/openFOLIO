// Keep the printed cell alongside its numeric projection. A dash, ambiguous
// sign, range, footnote or malformed exponent can never turn into zero.
export function parseValue(raw: string): number | null {
  if (raw.length > 100) return null;
  const text = raw
    .trim()
    .replace(/−/g, "-")
    .replace(/(?<=\d),(?=\d{3}(?:,|\.|$))/g, "");
  const match =
    /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:\s*(?:[·×x]\s*10\s*\^|[Ee])\s*([+-]?\d{1,3}))?(?:\s*±\s*\d+(?:\.\d+)?)?\s*[%‰％]?$/.exec(
      text,
    );
  if (!match) return null;
  const value = Number(match[1] + "e" + (match[2] ?? "0"));
  return Number.isFinite(value) && (value !== 0 || !/[1-9]/.test(match[1])) && Math.abs(value) < 1e100
    ? value
    : null;
}
