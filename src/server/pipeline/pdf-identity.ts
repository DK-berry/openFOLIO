import { extractPageInWorker, inspectPdf } from "./pdf-worker";
import { PdfVerificationError } from "./pdf";
import { normalizeArxivId, normalizeDoi } from "@/shared/identifiers";
import { attachmentIds } from "../papers/attachment-identity";
import type { Paper } from "@/shared";

function compact(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function unverified(): never {
  throw new PdfVerificationError("PDF_UNVERIFIED", "无法确认 PDF 是这篇论文，请核对后手动上传");
}

const institution = /\b(?:affiliations?|department|faculty|school|institute|university|laboratory|centre|center|group)\b|大学|学院|研究所/i;
const contact = /@|\b(?:correspond\w*|e-?mail|orcid)\b|通讯作者/i;
const identifier = /\b(?:doi|arxiv|https?)\b|\b10\.\d{4,9}\s*\//i;

// Some articles have no separate Abstract line. Stop at running text or a
// citation, but keep multiline addresses, dates and correspondence in scope.
function startsBody(line: string) {
  if (/^(?:(?:source|data availability)\s*:|(?:see|cf\.|based on|adapted from|for related|prior work)\s|参见|详见|本文|我们)/i.test(line))
    return true;
  if (contact.test(line) || institution.test(line) || /^(?:received|accepted|published|article doi|doi\b|journal\b)/i.test(line))
    return false;
  return /\bet al\.\s*\(?\d{4}\b/i.test(line)
    || /^(?:we|this (?:work|study|paper|article)|our (?:study|results|analysis))\b/i.test(line)
    || /\b(?:see also|available at|builds? on|based on|reported in|cited in)\b/i.test(line);
}

function numberedReference(entry: string) {
  // A date alone can be part of an address. Require citation structure
  // (author and title, or year/volume/pages) or prose using [n] as subject.
  return /[,.]\s+.+\((?:19|20)\d{2}[a-z]?\)/i.test(entry)
    || /\b(?:19|20)\d{2}\s*;\s*\d+(?:\(\d+\))?\s*:/i.test(entry)
    || /^\p{Ll}+\s+(?:that|how|whether|a|an|the)\s/u.test(entry);
}

// The byline can end well before the bibliographic header does. A leading
// [1] may refer back to a name, or start a reference in an unheaded article.
function frontMatter(lines: string[]) {
  const label = /\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]/g;
  const labels = new Set<string>();
  const byline: string[] = [];
  // headingOf already cut off the abstract and explicit body sections.
  // A possible reference or a publication-history sentence must not
  // hide a standalone Article DOI field within this region.
  const articleDoi = lines.findLastIndex(line => /^article\s+doi\b/i.test(line));
  let readingNames = true;
  let end = 0;
  for (; end < lines.length; end++) {
    const line = lines[end]!;
    const first = line.match(label)?.[0];
    const marker = first && line.startsWith(first) ? first : "";
    const numbers = marker.match(/\d+/g) ?? [];
    const linked = numbers.some(n => labels.has(n));
    const entry = line.slice(marker.length).trim();
    const body = startsBody(entry) || (marker !== "" && numberedReference(entry));
    if (body && !linked && end > articleDoi) break;
    // A label may be reused in the references. Consume the affiliation
    // link once, and exclude its continuations from author matching.
    for (const n of numbers) labels.delete(n);
    if (marker || body) readingNames = false;
    if (!readingNames) continue;
    // A comma inside [1, 2] separates affiliations, not authors.
    byline.push(line.replace(label, index => {
      for (const n of index.match(/\d+/g)!) labels.add(n);
      return " ";
    }));
  }
  return { byline, fields: lines.slice(0, end) };
}

function headingOf(page: string, expected: string) {
  const heading = page.slice(0, 8192).normalize("NFKC")
    .split(/^\s*(?:\d+\.?\s+)?(?:a\s*b\s*s\s*t\s*r\s*a\s*c\s*t\b|摘要|references\b|bibliography\b|参考文献|(?:introduction|methods?|results?|related work|discussion)\s*(?:$|:)|正文|引言)/im)[0]!;
  if (/(?:table\s+of\s+contents|^\s*(?:contents|目\s*录)\s*$|\.{4,}\s*\d+\s*$)/im.test(heading))
    unverified();
  // PDF line wrapping can split a DOI after the slash or a hyphen. Keep
  // the suffix with the field so it cannot supply a name on its own.
  const lines = heading.replace(/(\b10\.\d{4,9}[ \t]*\/(?:\S*-)?)\s*\n\s*(?=\S)/g, "$1")
    .split("\n").map(line => line.trim()).filter(Boolean);
  const title = compact(expected);
  // Allow a publisher masthead or permission notice before a wrapped title.
  for (let start = 0; title && start < Math.min(6, lines.length); start++) {
    let text = "";
    for (let i = start; i < lines.length; i++) {
      text += compact(lines[i]!);
      if (text === title) {
        const { byline, fields } = frontMatter(lines.slice(i + 1));
        return { metadata: [...lines.slice(0, start), ...fields].join("\n"), byline };
      }
      if (!title.startsWith(text)) break;
    }
  }
  return { metadata: heading, byline: undefined };
}

// PDF fonts can represent accents as separate glyphs. Compare whole family
// names, tolerating affiliation numbers, punctuation and diacritics.
function authorWords(text: string): string[] {
  return text.normalize("NFKD").toLowerCase().replace(/[\p{M}ˇ˘´`¸]/gu, "")
    .match(/\p{L}+/gu) ?? [];
}

// Keep names within their own author unit. A comma can separate a list of
// complete names or invert one name ("Chen, Alice"). Never pair words across
// a line break, another author, or a contact/affiliation field.
function bylineNames(line: string) {
  const people: string[][] = [];
  for (const group of line.split(/\band\b|[;&|•、]/i)) {
    const parts = group.split(",").map(part =>
      contact.test(part) || institution.test(part) || identifier.test(part) ? [] : authorWords(part));
    for (let i = 0; i < parts.length; i++) {
      const words = parts[i]!;
      const next = parts[i + 1];
      if (words.length === 1 && next?.length) {
        people.push([...next, ...words]);
        i++;
      } else if (words.length) people.push(words);
    }
  }
  return people;
}

function matchesAuthor(people: string[][], name: string) {
  const given = authorWords(name.replace(/^([^,]+),\s*(.+)$/, "$2 $1"));
  const family = given.pop();
  if (!family) return false;
  return people.some(words => {
    const printed = words.at(-1) === family ? words.slice(0, -1)
      : words[0] === family ? words.slice(1) : undefined;
    if (!printed) return false;
    if (!given.length) return true;
    return printed.length > 0 && printed.every((word, i) => {
      const expected = given[i];
      if (!expected) return word.length === 1; // Additional middle initial
      return word === expected || ((word.length === 1 || expected.length === 1) && word[0] === expected[0]);
    });
  });
}

export async function verifyBrowserPdf(
  bytes: Buffer,
  paper: Pick<Paper, "doi" | "title" | "authors" | "arxivId" | "externalUrl" | "uniqueKey">,
  source?: { requested: string; actual: string },
) {
  const { firstPageText, identifiers, pageCount } = await inspectPdf(bytes, "identity");
  const expectedDoi = normalizeDoi(paper.doi);
  const documentDois = identifiers.flatMap(value => normalizeDoi(value) ?? []);
  let page = firstPageText;
  let cover = false;
  // The primary PDF address is one candidate, not an identifier of every
  // alternate file. Compare only this request and its final destination
  // with the paper's own bibliographic identities.
  const { doi, arxivId, uniqueKey, externalUrl } = paper;
  const ids = attachmentIds({ doi, arxivId, uniqueKey, externalUrl },
    { externalUrl: source?.requested, oaPdfUrl: source?.actual });
  if (ids.conflict) unverified();

  // The rotated arXiv stamp can be at either end of the extracted text.
  const stamps = [...page.matchAll(/\barXiv:\s*(\S+)\s+\[[^\]\n]+\]\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}/gi)];
  const stamp = stamps[0]?.[1];
  if (stamps.some(m => !normalizeArxivId(m[1]) ||
      normalizeArxivId(m[1]) !== (ids.preprint ?? normalizeArxivId(stamp)))) unverified();
  for (const match of stamps) page = page.replace(match[0], "");

  if (source && /Version:\s*Accepted\s+Version/i.test(page.slice(0, 1200))) {
    const links = page.slice(0, 1200).match(/https?:\/\/(?:dx\.)?doi\.org\/\S+/gi) ?? [];
    if (!expectedDoi || pageCount < 2 || links.length !== 1 || normalizeDoi(links[0]) !== expectedDoi)
      unverified();
    page = await extractPageInWorker(bytes, 2);
    cover = true;
  }
  const { metadata, byline } = headingOf(page, paper.title);
  const shortStamps = metadata.matchAll(/^[ \t]*arXiv:[ \t]*(\S+)[ \t]*$/gim);
  for (const line of shortStamps) {
    const actual = normalizeArxivId(line[1]);
    if (actual && (ids.preprint || stamp) && actual !== (ids.preprint ?? normalizeArxivId(stamp)))
      unverified();
  }
  const metadataMatch = !!expectedDoi && documentDois.includes(expectedDoi);
  // A printed DOI in the masthead can contradict the record. A matching
  // link alone may be a citation and cannot overrule an unrelated byline.
  const printed = metadata.matchAll(/\b(?:https?:\/\/(?:(?:dx|www)\.)?doi\.org\/)?10\.\d{4,9}\s*\/\s*\S+/gi);
  for (const m of printed) {
    const doi = normalizeDoi(m[0].replace(/\s/g, ""));
    if (!doi) unverified();
    documentDois.push(doi);
  }
  if (expectedDoi && documentDois.some(doi => doi !== expectedDoi))
    throw new PdfVerificationError("PDF_DOI_MISMATCH", "PDF 内的 DOI 与这篇论文不匹配");
  if (new Set(documentDois).size > 1) unverified();
  if (!page.trim() || (!metadataMatch && compact(paper.title).length < 12)) unverified();
  if ((source || !metadataMatch) && byline === undefined) unverified();
  if (source && !metadataMatch && !cover) {
    const people = byline!.flatMap(bylineNames);
    const matches = paper.authors.some(name => matchesAuthor(people, name));
    if (paper.authors.length ? !matches : !(stamp && ids.preprint)) unverified();
  }
  return { match: metadataMatch || cover ? "doi" as const : "title" as const, stamp, cover };
}

// Record the host that served the verified bytes, without signed paths,
// query strings or credentials. A local PDF generation is not an edition.
export function describePdfCopy(
  source: { actual: string; version?: string },
  verified: Awaited<ReturnType<typeof verifyBrowserPdf>>,
) {
  const host = new URL(source.actual).hostname;
  const arxiv = verified.stamp;
  const stage = verified.cover ? "accepted"
    : arxiv || normalizeArxivId(source.actual) || source.version === "submittedVersion" ? "preprint"
    : source.version === "acceptedVersion" ? "accepted"
    : source.version === "publishedVersion" ? "published" : "unknown";
  return { host, stage, ...(arxiv && { arxiv }) };
}
