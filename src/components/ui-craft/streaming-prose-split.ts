/**
 * Lossless text segmentation for StreamingProse (#030):
 * - "word" mode: word/CJK micro-chunks preserving exact whitespace for native text selection.
 * - "sentence" mode: academic-aware sentence boundaries (never splits inside e.g., Fig. 1, p.3, 0.95).
 */

export type WordChunk = Readonly<{
  text: string;
  isWhitespace: boolean;
}>;

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * Splits prose into revealable word/CJK tokens while preserving every single character.
 */
export function splitWordChunks(text: string): WordChunk[] {
  if (!text) return [];
  const chunks: WordChunk[] = [];
  const parts = text.split(/(\s+)/);

  for (const part of parts) {
    if (!part) continue;
    if (/^\s+$/.test(part)) {
      chunks.push({ text: part, isWhitespace: true });
      continue;
    }
    if (!CJK_CHAR_RE.test(part)) {
      chunks.push({ text: part, isWhitespace: false });
      continue;
    }

    // Group CJK characters into smooth 2-3 char cadence chunks while keeping ASCII runs intact
    let i = 0;
    const chars = Array.from(part);
    while (i < chars.length) {
      const ch = chars[i]!;
      if (CJK_CHAR_RE.test(ch)) {
        let take = 1;
        while (
          take < 2 &&
          i + take < chars.length &&
          CJK_CHAR_RE.test(chars[i + take]!)
        ) {
          take += 1;
        }
        // Attach trailing Chinese punctuation to the preceding chunk so punctuation never orphans
        while (
          i + take < chars.length &&
          /[，。！？；：、）》」』”’]/.test(chars[i + take]!)
        ) {
          take += 1;
        }
        chunks.push({
          text: chars.slice(i, i + take).join(""),
          isWhitespace: false,
        });
        i += take;
      } else {
        let end = i + 1;
        while (end < chars.length && !CJK_CHAR_RE.test(chars[end]!)) {
          end += 1;
        }
        chunks.push({
          text: chars.slice(i, end).join(""),
          isWhitespace: false,
        });
        i = end;
      }
    }
  }

  return chunks;
}

const ABBREV_TAIL_RE =
  /(?:^|[\s(])(?:e\.g|i\.e|et\s+al|fig|figs|eq|eqs|sec|secs|ref|refs|tab|dr|prof|mr|ms|vs|cf|approx|no|vol|pp|p|v\d+)$/i;

export type SentencePartition = Readonly<{
  settled: string[];
  pending: string;
}>;

/**
 * Splits academic prose into completed sentences + trailing incomplete fragment.
 * Guarantees `settled.join("") + pending === text`.
 */
export function splitSentenceChunks(text: string): SentencePartition {
  if (!text) return { settled: [], pending: "" };
  const settled: string[] = [];
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    const isCjkEnd = ch === "。" || ch === "！" || ch === "？";
    const isAsciiEnd = ch === "." || ch === "!" || ch === "?";
    if (!isCjkEnd && !isAsciiEnd) continue;

    if (isAsciiEnd) {
      const prev = i > 0 ? text[i - 1]! : "";
      const next = i + 1 < text.length ? text[i + 1]! : "";
      // Skip decimals like 0.95 or v0.17
      if (ch === "." && /\d/.test(prev) && /\d/.test(next)) continue;
      // Skip ellipses
      if (ch === "." && (next === "." || prev === ".")) continue;
      // Require whitespace, closing quote/paren, or end-of-string after ASCII punctuation
      if (next && !/[\s"'”’)\]]/.test(next)) continue;
      // Skip academic abbreviations like Fig., Eq., e.g., et al., p.
      if (ch === ".") {
        const prefix = text.slice(Math.max(start, i - 16), i);
        if (ABBREV_TAIL_RE.test(prefix)) continue;
      }
    }

    // Consume closing quotes/brackets and trailing horizontal spaces
    let end = i + 1;
    while (end < text.length && /["'”’）)》」』\]]/.test(text[end]!)) {
      end += 1;
    }
    while (end < text.length && text[end] === " ") {
      end += 1;
    }

    const segment = text.slice(start, end);
    if (segment.trim().length > 0) {
      settled.push(segment);
      start = end;
      i = end - 1;
    }
  }

  return {
    settled,
    pending: text.slice(start),
  };
}
