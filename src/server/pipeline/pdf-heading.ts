// Pure layout interpretation shared by PDF consumers. Only hard section
// boundaries limit the search. A sentence can end a byline, not a header.
const section = /^\s*(?:\d+\.?\s+)?(?:(a\s*b\s*s\s*t\s*r\s*a\s*c\s*t\b|摘要)|references\b|bibliography\b|参考文献|(?:introduction|methods?|results?|related work|discussion)\s*(?:$|:)|正文|引言)/im;
const affiliation = /\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]/g;
const doiPattern = /\b(?:https?:\/\/(?:(?:dx|www)\.)?doi\.org\/)?10\.\d{4,9}\s*\/\s*\S+/gi;

function compact(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function findTitle(lines: string[], title: string) {
  // Allow a publisher masthead or permission notice before a wrapped title.
  for (let start = 0; title && start < Math.min(6, lines.length); start++) {
    let text = "";
    for (let i = start; i < lines.length; i++) {
      text += compact(lines[i]!);
      if (text === title) return { start, end: i };
      if (!title.startsWith(text)) break;
    }
  }
}

// A year alone can belong to an address or publication history. For an
// unlinked number require a bibliographic entry or prose using [n] as subject.
const authorEntry = /^\p{Lu}\.?\s+\p{Lu}\p{L}+[,.]\s+.+/u;
const volumeYear = /\s+\d+(?:\(\d+\))?,\s*(?:19|20)\d{2}\b/;

function numberedReference(entry: string) {
  return /\bet al\.\s*\(?(?:19|20)\d{2}\b/i.test(entry)
    || /\b(?:19|20)\d{2}\s*;\s*\d+(?:\(\d+\))?\s*:/.test(entry)
    || (authorEntry.test(entry) && (/\((?:19|20)\d{2}[a-z]?\)/i.test(entry) || volumeYear.test(entry)))
    || /^\p{Ll}+\s+(?:that|how|whether|a|an|the)\s/u.test(entry);
}

function citesWork(text: string) {
  return /^(?:source|data availability)\s*:|\b(?:see|cf|cites?|based on|adapted from|for related|prior work|builds? on|reported in|cited in|data available at|et al\.\s*\(?\d{4})\b|参见|详见/i.test(text);
}

function contextOf(lines: string[]) {
  const labels = new Set<string>();
  const byline: string[] = [];
  let readingNames = true;
  let pendingEntry = false;
  const context = lines.map(line => {
    const first = line.match(affiliation)?.[0];
    const marker = first && line.startsWith(first) ? first : "";
    const numbers = marker.match(/\d+/g) ?? [];
    const linked = numbers.some(n => labels.has(n));
    const entry = line.slice(marker.length).trim();
    // Consume each affiliation link once. References may reuse the number.
    for (const n of numbers) labels.delete(n);
    // A numbered author/title and its journal volume may be split.
    const reference = marker ? !linked && numberedReference(entry)
      : pendingEntry && volumeYear.test(entry);
    pendingEntry = !!marker && !linked && !reference && authorEntry.test(entry);
    const citation = citesWork(entry);
    if (marker || citation || /^(?:we|this (?:work|study|paper|article)|our (?:study|results|analysis))\b|^(?:本文|我们)/i.test(line))
      readingNames = false;
    if (readingNames) {
      byline.push(line.replace(affiliation, index => {
        for (const n of index.match(/\d+/g)!) labels.add(n);
        return " ";
      }));
    }
    // A complete sentence mentioning another work does not attach the
    // *next* line to it. Require an open lead-in or a bibliographic entry.
    const continuesCitation = reference
      || /^(?:source\s*:|prior work\b|related work\b)|(?:\b(?:see(?: also)?|cf\.?|reported in|data available at|cited in)|参见|详见)\s*:?$/i.test(entry);
    return { line, reference, continuesCitation };
  });
  return { byline, context };
}

type Field = {
  kind: "doi" | "arxiv";
  value: string;
  role: "article" | "citation" | "uncertain";
};

function doiRole(prefix: string, reference: boolean, continuation: boolean): Field["role"] {
  // A citation and the article identifier can share a line. Use the
  // current clause, not a citation cue from an earlier field or sentence.
  const clause = prefix.split(/[.!?;|。！？]\s+(?=(?:\p{L}+\s+)?doi\b)/iu).at(-1)!.trim();
  if (reference || citesWork(clause)) return "citation";
  // Only a bare identifier or generic DOI label can continue the
  // preceding entry. A qualified field carries its own context.
  if (/^[\s(<]*(?:d\s*o\s*i[\s:=().<–—-]*)?$/i.test(clause))
    return continuation ? "citation" : "article";
  return /(?:\bd\s*o\s*i\b|digital object identifier|数字对象标识符)[\s:=().<–—-]*$/i.test(clause)
    ? "article" : "uncertain";
}

function fieldsOf(lines: string[], beforeAbstract: boolean) {
  const { byline, context } = contextOf(lines);
  const fields: Field[] = [];
  for (const [i, { line, reference }] of context.entries()) {
    const stamp = line.match(/^arXiv:\s*(\S+)$/i);
    if (stamp) fields.push({ kind: "arxiv", value: stamp[1]!, role: "article" });
    let start = 0;
    for (const match of line.matchAll(doiPattern)) {
      const prefix = line.slice(start, match.index);
      // An unheaded reference can wrap to its own DOI line. Do not
      // extend that inference to an independent field above an abstract.
      const continuation = !beforeAbstract && !start && !!context[i - 1]?.continuesCitation;
      const role = doiRole(prefix, reference, continuation);
      let value = match[0].replace(/\s/g, "").replace(/[。.,;>"'”]+$/, "");
      // Preserve balanced parentheses inside a DOI suffix.
      if (value.endsWith(")") && value.split(")").length > value.split("(").length)
        value = value.slice(0, -1);
      fields.push({ kind: "doi", value, role });
      start = match.index + match[0].length;
    }
  }
  return { byline, fields };
}

export function inspectPdfHeading(page: string, expectedTitle: string) {
  const text = page.slice(0, 8192).normalize("NFKC");
  const boundary = section.exec(text);
  const heading = text.slice(0, boundary?.index);
  const contents = /(?:table\s+of\s+contents|^\s*(?:contents|目\s*录)\s*$|\.{4,}\s*\d+\s*$)/im.test(heading);
  // Rejoin a split DOI prefix, slash or hyphen before classifying fields.
  const lines = heading.replace(/(doi\.org\/)\s*\n\s*(?=10\.)/gi, "$1")
    .replace(/(\b10\.\d{4,9})\s*\n\s*(?=\/)/g, "$1")
    .replace(/(\b10\.\d{4,9}[ \t]*\/(?:\S*-)?)\s*\n\s*(?=\S)/g, "$1")
    .split("\n").map(line => line.trim()).filter(Boolean);
  const title = compact(expectedTitle);
  const match = findTitle(lines, title);
  const beforeAbstract = !!boundary?.[1];
  const masthead = fieldsOf(lines.slice(0, match?.start), beforeAbstract);
  const rest = match && fieldsOf(lines.slice(match.end + 1), beforeAbstract);
  return {
    contents, titleLength: title.length, byline: rest?.byline,
    fields: [...masthead.fields, ...(rest?.fields ?? [])],
  };
}
