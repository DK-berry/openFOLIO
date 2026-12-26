import { z } from "zod";
import type { Paper } from "@/shared";

// Only the reader constructs these fields. An old response without provenance
// is readable, but cannot open an attachment.
export const readerSource = z.strictObject({
  paperId: z.string().min(1),
  pdfSha256: z.string().regex(/^[0-9a-f]{64}$/),
  pages: z.array(z.int().positive()),
});
export type ReaderSource = z.infer<typeof readerSource>;

export const citationSchema = z.object({
  page: z.int().positive(),
  quote: z.string().min(1),
  context: z.object({ before: z.string(), after: z.string() }).optional(),
});
export type Citation = z.infer<typeof citationSchema>;

export function currentSource(paper: Paper, source?: ReaderSource | null) {
  return paper.pdfStatus === "ready" &&
    source?.paperId === paper.id &&
    source.pdfSha256 === paper.metadata.pdfSha256
    ? source
    : null;
}

export function withoutVerdict(text: string) {
  return text.replace(/【已(?:证实|验证|核实|核验)】/g, "");
}

// Keep case, signs, superscripts and word boundaries. Map UTF-16 offsets back
// to PDF.js runs even where a single printed ligature expands to two letters.
export function pageText(raw: string, offsets?: number[]) {
  const layout =
    /\u00ad|(?<=[A-Za-z]{2})-[ \t]*\r?\n\s*(?=[a-z]{2})|(?<=\p{Script=Han})[ \t]*\r?\n\s*(?=\p{Script=Han})|(\s+)|[ﬀ-ﬆ]/gu;
  let cursor = 0;
  const normalized = raw.replace(
    layout,
    (token: string, space: string | undefined, index: number) => {
      const value = /^[ﬀ-ﬆ]$/.test(token)
        ? token.normalize("NFKC")
        : space && !/^[,.;:]/.test(raw[index + token.length] ?? "")
          ? " "
          : "";
      if (offsets) {
        for (; cursor < index; cursor++) offsets.push(cursor);
        for (let i = 0; i < value.length; i++) offsets.push(index);
        cursor = index + token.length;
      }
      return value;
    },
  );
  if (offsets) for (; cursor <= raw.length; cursor++) offsets.push(cursor);
  return normalized;
}

// A page or a retrieval window can contain both "ineffective" and "effective".
// Test each occurrence against the *page* before counting it as evidence.
const word = /(?!\p{Script=Han})[\p{L}\p{M}\p{N}_]/u;
const digit = /\p{Nd}/u;
const sign = /[+−﹣－＋-]/u;

function wholeQuote(text: string, start: number, end: number) {
  const first = text[start];
  const last = text[end - 1];
  const left = text[start - 1] ?? "";
  const right = text[end] ?? "";
  if (
    (word.test(left) && word.test(first)) ||
    (word.test(last) && word.test(right))
  )
    return false;
  if (
    /[.,]/.test(first) &&
    digit.test(text[start + 1] ?? "") &&
    (digit.test(left) || sign.test(left))
  )
    return false;
  if (/[.,]/.test(last) && digit.test(text[end - 2] ?? "") && digit.test(right))
    return false;
  if (digit.test(first)) {
    // PDF text layers sometimes separate a minus sign from the number.
    let i = start - 1;
    while (i >= 0 && /\s/.test(text[i])) i--;
    if (sign.test(text[i] ?? "")) return false;
    if (left === "." || (left === "," && digit.test(text[start - 2] ?? "")))
      return false;
  }
  if (
    digit.test(last) &&
    (/[％%‰]/.test(right) ||
      (/[.,]/.test(right) && digit.test(text[end + 1] ?? "")))
  )
    return false;
  return true;
}

// A preview may stop in the middle of a word or number. Shorten only
// local previews, never provider quotes that must match exactly as returned.
export function quotePreview(text: string, limit: number) {
  const chars = Array.from(text).slice(0, limit);
  let end = chars.join("").length;
  while (end && !wholeQuote(text, 0, end)) end -= chars.pop()!.length;
  return text.slice(0, end).trimEnd();
}

export function quoteIndex(
  text: string,
  quote: string,
  from = 0,
  until = text.length,
) {
  if (!quote) return -1;
  for (
    let i = text.indexOf(quote, from);
    i >= 0 && i + quote.length <= until;
    i = text.indexOf(quote, i + 1)
  ) {
    if (wholeQuote(text, i, i + quote.length)) return i;
  }
  return -1;
}

export function quoteRange(raw: string, citation: Citation) {
  const { context, quote } = citation;
  if (!context || !quote.trim()) return null;
  const offsets: number[] = [];
  const text = pageText(raw, offsets);
  let index = quoteIndex(text, quote);
  if (index < 0) return null;
  if (quoteIndex(text, quote, index + 1) >= 0) {
    const full = context.before + quote + context.after;
    const start = text.indexOf(full);
    if (start < 0 || text.indexOf(full, start + 1) >= 0) return null;
    index = start + context.before.length;
    if (!wholeQuote(text, index, index + quote.length)) return null;
  }
  return { start: offsets[index], end: offsets[index + quote.length] };
}
