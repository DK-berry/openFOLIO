/** Keep a complete sentence (or clause) inside the limit, including the ellipsis. */
export function truncateAtBoundary(value: string, max: number, allowClause = true): string {
  const text = value.trim();
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  if (max < 2) return "";
  const prefix = chars.slice(0, max - 1).join("");
  const sentences = /[。！？!?]|(?<!\b[A-Z])(?<!\b(?:e\.g|i\.e|et al|fig|dr|vs))\.(?=\s)(?!\s*\d)/gi;
  const clauses = /[，；：、;]|[:,](?=\s)/g;
  const window = prefix + (chars[max - 1] ?? "");
  const last = (pattern: RegExp) =>
    [...window.matchAll(pattern)].filter((match) => match.index < prefix.length).at(-1);
  const sentence = last(sentences);
  const clause = allowClause ? last(clauses) : undefined;
  const boundary = sentence && sentence.index >= prefix.length / 2 ? sentence : clause ?? sentence;
  if (!boundary) return "";
  return prefix.slice(0, boundary.index + 1).replace(/[，；：、;,:]$/, "").trimEnd() + "…";
}
