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

// A request for a citation opens a bibliographic field. Author/year
// punctuation *inside* that field describes this article, even when the
// publisher prints the recommended citation as a numbered reference.
const citationFormat = /(?:^|[.!?;:|。；])\s*(?:(?:please\s+|to\s+)?cite\s+(?:this\b|as\b)|(?:when\s+)?citing\s+this\b|how\s+to\s+cite\b|(?:recommended|suggested|preferred)\s+citation\b|请?引用本文|本文引用格式|引用格式|推荐引用)/im;

// Ending the list of names needs much less evidence than discarding a DOI.
function endsByline(line: string) {
  return citationFormat.test(line)
    || /^(?:source|data availability)\s*:|\b(?:see|cf|cites?|based on|adapted from|for related|prior work|builds? on|reported in|cited in|data available at|et al\.\s*\(?\d{4})\b|参见|详见/i.test(line)
    || /^(?:we|this (?:work|study|paper|article)|our (?:study|results|analysis))\b|^(?:本文|我们)/i.test(line);
}

function pointsElsewhere(text: string) {
  // Require an object of the reference, an attribution to another work
  // or a direct pointer to the following link. "We cite" alone has none.
  const other = /\b(?:prior|previous|earlier|another|other|related)\s+(?:work|articles?|papers?|stud(?:y|ies)|results?|data(?:sets?)?)\b/i;
  return /^(?:source|data availability)\s*:|^(?:prior|related) work\b/i.test(text)
    || /(?:\b(?:see(?: also)?|cf\.?|reported in|cited in|data available at)|参见|详见)\s*[:(]?\s*(?:doi\s*:?)?$/i.test(text)
    || /(?:参见|详见|引用)(?:其他|他文|前人|文献|研究|\s*\[)/.test(text)
    || (other.test(text) && /\b(?:cite[ds]?|see|compare|refer|extend)\b/i.test(text));
}

function citesAuthor(text: string) {
  const relation = /\b(?:we\s+cite[ds]?|cites|extends?|see|cf|based on|adapted from|builds? on|reported in|cited in)\b/i;
  const authorYear = /\b\p{Lu}[\p{L}'’-]+(?: et al\.\s*\(?|\s*\()(?:19|20)\d{2}\b/u;
  return relation.test(text) && authorYear.test(text);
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
    if (marker || endsByline(entry)) readingNames = false;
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

function doiRole(
  prefix: string, pending: string[], title: string, reference: boolean, continuation: boolean,
): Field["role"] {
  // A citation and the article identifier can share a line. Use the
  // current clause, not a citation cue from an earlier field or sentence.
  const clause = prefix.split(/[.!?;|。！？]\s+(?=(?:\p{L}+\s+)?doi\b)/iu).at(-1)!.trim();
  const block = [...pending, prefix].join("\n");
  if (citationFormat.test(block)) return "article";
  // A colon can introduce a wrapped link. Don't transfer attribution
  // across a completed field or a separate DOI label.
  const previous = pending.at(-1)?.trim();
  const lead = !clause && previous?.endsWith(":") ? previous : clause;
  if (pointsElsewhere(lead)) return "citation";
  // A repeated title could be the publisher's citation or a namesake.
  // Neither a number nor "et al." establishes that it is another work.
  if (title && compact(block).includes(title)) return "uncertain";
  if (reference || citesAuthor(lead)) return "citation";
  // A source list can contain several bare links. A DOI label starts
  // a new field once the previous reference already has its identifier.
  if (/^[\s(<]*$/.test(clause)) return continuation ? "citation" : "article";
  if (continuation && pending.length && /^d\s*o\s*i[\s:=().<–—-]*$/i.test(clause)) return "citation";
  return /(?:\bd\s*o\s*i\b|digital object identifier|数字对象标识符)[\s:=().<–—-]*$/i.test(clause)
    ? "article" : "uncertain";
}

function fieldsOf(lines: string[], title: string, beforeAbstract: boolean) {
  const { byline, context } = contextOf(lines);
  const fields: Field[] = [];
  // Collect wrapped bibliography lines only until their next identifier.
  // A subsequent DOI must establish its own attribution.
  const pending: string[] = [];
  for (const [i, { line, reference }] of context.entries()) {
    const stamp = line.match(/^arXiv:\s*(\S+)$/i);
    if (stamp) {
      fields.push({ kind: "arxiv", value: stamp[1]!, role: "article" });
      pending.length = 0;
      continue;
    }
    let start = 0;
    for (const match of line.matchAll(doiPattern)) {
      const prefix = line.slice(start, match.index);
      // An unheaded reference can wrap to its own DOI line. Do not
      // extend that inference to an independent field above an abstract.
      const continuation = !beforeAbstract && !start && !!context[i - 1]?.continuesCitation;
      const role = doiRole(prefix, pending, title, !start && reference, continuation);
      pending.length = 0;
      let value = match[0].replace(/\s/g, "").replace(/[。.,;>"'”]+$/, "");
      // Preserve balanced parentheses inside a DOI suffix.
      if (value.endsWith(")") && value.split(")").length > value.split("(").length)
        value = value.slice(0, -1);
      fields.push({ kind: "doi", value, role });
      start = match.index + match[0].length;
    }
    if (start < line.length) pending.push(line.slice(start));
  }
  return { byline, fields };
}

export function inspectPdfHeading(page: string, expectedTitle: string) {
  const text = page.slice(0, 8192).normalize("NFKC");
  const boundary = section.exec(text);
  const heading = text.slice(0, boundary?.index);
  const contents = /(?:table\s+of\s+contents|^\s*(?:contents|目\s*录)\s*$|\.{4,}\s*\d+\s*$)/im.test(heading);
  // Separate adjacent labels and rejoin a wrapped DOI prefix, slash or hyphen.
  const lines = heading.replace(/([;|。])(?=doi:|https?:\/\/|10\.\d{4,9}\/)/gi, "$1 ")
    .replace(/(doi\.org\/)\s*\n\s*(?=10\.)/gi, "$1")
    .replace(/(\b10\.\d{4,9})\s*\n\s*(?=\/)/g, "$1")
    .replace(/(\b10\.\d{4,9}[ \t]*\/(?:\S*-)?)\s*\n\s*(?=\S)/g, "$1")
    .split("\n").map(line => line.trim()).filter(Boolean);
  const title = compact(expectedTitle);
  const match = findTitle(lines, title);
  const beforeAbstract = !!boundary?.[1];
  const masthead = fieldsOf(lines.slice(0, match?.start), title, beforeAbstract);
  const rest = match && fieldsOf(lines.slice(match.end + 1), title, beforeAbstract);
  return {
    contents, titleLength: title.length, byline: rest?.byline,
    fields: [...masthead.fields, ...(rest?.fields ?? [])],
  };
}
