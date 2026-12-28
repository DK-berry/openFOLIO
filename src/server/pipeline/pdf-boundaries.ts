import type { ParsedPage } from "./pdf";
import { normalizePageText } from "./pdf-text.mjs";

// Count and coordinates must agree with the PDF page tree. A document-wide
// Markdown response cannot establish boundaries in a multi-page document.
export function numberedPages(
  rows: { page?: number; text?: string; markdown?: string }[],
  count: number,
): ParsedPage[] | null {
  if (rows.length !== count || rows.some((entry, i) => entry?.page !== i + 1)) return null;
  return rows.map(({ text, markdown }, i) => ({
    page: i + 1,
    text: normalizePageText(text ?? markdown ?? ""),
  }));
}

// Poppler emits one terminal FF per physical page, but page content can
// itself contain FF. Bisect only ambiguous ranges, serially. On a single
// page only the final FF is structural. Never remove an empty page.
export async function layoutPages(
  count: number,
  read: (first: number, last: number) => Promise<string>,
): Promise<ParsedPage[] | null> {
  if (!Number.isSafeInteger(count) || count < 1 || count > 1000) return null;
  let remaining = 17;
  async function range(first: number, last: number): Promise<ParsedPage[] | null> {
    if (--remaining < 0) return null;
    const result = await read(first, last);
    if (!result.endsWith("\f")) return null;
    const body = result.slice(0, -1);
    if (first === last) {
      // Normalize each fragment separately so trim() cannot discard FF at
      // the edges. Bound the fragment list for hostile single-page output.
      const fragments = body.split("\f", 1001);
      if (fragments.length > 1000) return null;
      return [{ page: first, text: fragments.map(normalizePageText).join("\f") }];
    }
    const chunks = body.split("\f", last - first + 2);
    if (chunks.length === last - first + 1)
      return chunks.map((text, i) => ({ page: first + i, text: normalizePageText(text) }));
    const middle = Math.floor((first + last) / 2);
    const left = await range(first, middle);
    if (!left) return null;
    const right = await range(middle + 1, last);
    return right ? left.concat(right) : null;
  }
  return range(1, count);
}
