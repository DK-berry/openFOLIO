import { inspectPdfHeading } from "./pdf-heading";
import { extractPageInWorker, inspectPdf } from "./pdf-worker";
import { PdfVerificationError } from "./pdf";
import { normalizeArxivId, normalizeDoi } from "@/shared/identifiers";
import { attachmentIds } from "../papers/attachment-identity";
import type { Paper } from "@/shared";

function unverified(message = "无法确认 PDF 是这篇论文，请核对后手动上传"): never {
  throw new PdfVerificationError("PDF_UNVERIFIED", message);
}

function compact(title: string) {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

const institution =
  /\b(?:affiliations?|department|faculty|school|institute|university|laboratory|centre|center|group)\b|大学|学院|研究所/i;
const contact = /@|\b(?:correspond\w*|e-?mail|orcid)\b|通讯作者/i;
const identifier = /\b(?:doi|arxiv|https?)\b|\b10\.\d{4,9}\s*\//i;
const leadingNotice =
  /\b(?:permission|copyright|license|licence|attribution|creative commons|open access|preprint|under review|published|accepted|received|submitted|proceedings|conference|journal|transactions|symposium|workshop|manuscript|vol(?:ume)?\.?|issn|isbn|doi|arxiv)\b|©|版权|许可|预印本|会议|期刊|录用|收稿/i;

// PDF fonts can represent accents as separate glyphs. Compare whole family
// names, tolerating affiliation numbers, punctuation and diacritics.
function authorWords(text: string): string[] {
  return (
    text
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[\p{M}ˇ˘´`¸]/gu, "")
      .match(/\p{L}+/gu) ?? []
  );
}

// Keep names within their own author unit. A comma can separate a list of
// complete names or invert one name ("Chen, Alice"). Never pair words across
// a line break, another author, or a contact/affiliation field.
function bylineNames(line: string) {
  const people: string[][] = [];
  for (const group of line.split(/\band\b|[;&|•、]/i)) {
    const parts = group
      .split(",")
      .map((part) =>
        contact.test(part) || institution.test(part) || identifier.test(part)
          ? []
          : authorWords(part),
      );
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
  return people.some((words) => {
    const printed =
      words.at(-1) === family
        ? words.slice(0, -1)
        : words[0] === family
          ? words.slice(1)
          : undefined;
    if (!printed) return false;
    if (!given.length) return true;
    return (
      printed.length > 0 &&
      printed.every((word, i) => {
        const expected = given[i];
        if (!expected) return word.length === 1; // Additional middle initial
        return (
          word === expected ||
          ((word.length === 1 || expected.length === 1) && word[0] === expected[0])
        );
      })
    );
  });
}

// Never split a flattened line on spaces to guess name boundaries.
// Require an independently stamped arXiv match and the complete ordered
// byline, each full name occupying a separate printed text run.
function matchesCompleteArxivByline(
  authors: string[],
  byline: string[],
  textRows: string[][] | undefined,
  expectedPreprint: string | undefined,
  stamp: string | undefined,
  source?: { requested: string; actual: string },
) {
  return Boolean(
    expectedPreprint &&
      expectedPreprint === normalizeArxivId(stamp) &&
      (!source ||
        (expectedPreprint === normalizeArxivId(source.requested) &&
          expectedPreprint === normalizeArxivId(source.actual))) &&
      authors.length > 1 &&
      byline[0] === authors.join(" ") &&
      authors.every(
        (name) =>
          authorWords(name).filter((word) => word.length > 1).length >= 2 &&
          !contact.test(name) &&
          !institution.test(name) &&
          !identifier.test(name),
      ) &&
      textRows?.some(
        (row) =>
          row.length === authors.length &&
          row.every((run, index) => run === authors[index]),
      ),
  );
}

function stripArxivStamps(page: string, expectedPreprint: string | undefined, fail: () => never) {
  // The rotated arXiv stamp can be at either end of the extracted text.
  const stamps = [
    ...page.matchAll(/\barXiv:\s*(\S+)\s+\[[^\]\n]+\]\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}/gi),
  ];
  const stamp = stamps[0]?.[1];
  if (
    stamps.some(
      (m) =>
        !normalizeArxivId(m[1]) ||
        normalizeArxivId(m[1]) !== (expectedPreprint ?? normalizeArxivId(stamp)),
    )
  )
    fail();
  let cleaned = page;
  for (const match of stamps) cleaned = cleaned.replace(match[0], "");
  return { cleaned, stamps, stamp };
}

// Shared heading-field verification built on inspectPdfHeading (59ce72e).
// Both download verification and local research/plan evidence use the same
// article-vs-citation ownership and conflict boundaries.
function verifyHeadingIdentity(
  page: string,
  expectedTitle: string,
  expectedDoi: string | undefined,
  documentDois: string[],
  expectedPreprint: string | undefined,
  stamp: string | undefined,
  fail: () => never,
) {
  const { contents, titleLength, byline, fields } = inspectPdfHeading(page, expectedTitle);
  if (contents) fail();
  const metadataMatch = !!expectedDoi && documentDois.includes(expectedDoi);
  // A printed field can disprove a match but never replaces XMP evidence.
  // Keep unresolved identifiers for conflict checks, even if the title,
  // author and a different identifier all match.
  const uncertain: string[] = [];
  for (const field of fields) {
    if (field.role === "citation") continue;
    if (field.kind === "arxiv") {
      const actual = normalizeArxivId(field.value);
      if (actual && (expectedPreprint || stamp) && actual !== (expectedPreprint ?? normalizeArxivId(stamp)))
        fail();
      continue;
    }
    const doi = normalizeDoi(field.value);
    if (!doi) fail();
    if (field.role === "article") documentDois.push(doi);
    else uncertain.push(doi);
  }
  if (expectedDoi && documentDois.some((doi) => doi !== expectedDoi))
    throw new PdfVerificationError("PDF_DOI_MISMATCH", "PDF 内的 DOI 与这篇论文不匹配");
  if (new Set([...documentDois, ...uncertain, ...(expectedDoi ? [expectedDoi] : [])]).size > 1)
    fail();
  return { titleLength, byline, metadataMatch };
}

function hasLeadingTopTitle(top: string, expectedTitle: string) {
  const title = compact(expectedTitle);
  if (title.length < 12) return false;
  if (compact(top).startsWith(title)) return true;
  // Allow only a recognized publisher masthead or permission notice (such as
  // arXiv/Google permission headers) above the wrapped title in the top region.
  const lines = top
    .normalize("NFKC")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (let start = 1; start < Math.min(6, lines.length); start++) {
    let text = "";
    for (let i = start; i < lines.length; i++) {
      text += compact(lines[i]!);
      if (text === title) {
        return leadingNotice.test(lines.slice(0, start).join(" "));
      }
      if (!title.startsWith(text)) break;
    }
  }
  return false;
}

export async function verifyBrowserPdf(
  bytes: Buffer,
  paper: Pick<Paper, "doi" | "title" | "authors" | "arxivId" | "externalUrl" | "uniqueKey">,
  source?: { requested: string; actual: string },
) {
  const { firstPageText, identifiers, pageCount, textRows } = await inspectPdf(bytes, "identity");
  const expectedDoi = normalizeDoi(paper.doi);
  const documentDois = identifiers.flatMap((value) => normalizeDoi(value) ?? []);
  let cover = false;
  // The primary PDF address is one candidate, not an identifier of every
  // alternate file. Compare only this request and its final destination
  // with the paper's own bibliographic identities.
  const { doi, arxivId, uniqueKey, externalUrl } = paper;
  const ids = attachmentIds(
    { doi, arxivId, uniqueKey, externalUrl },
    { externalUrl: source?.requested, oaPdfUrl: source?.actual },
  );
  if (ids.conflict) unverified();

  const { cleaned, stamp } = stripArxivStamps(firstPageText, ids.preprint, () => unverified());
  let page = cleaned;

  if (source && /Version:\s*Accepted\s+Version/i.test(page.slice(0, 1200))) {
    const links = page.slice(0, 1200).match(/https?:\/\/(?:dx\.)?doi\.org\/\S+/gi) ?? [];
    if (!expectedDoi || pageCount < 2 || links.length !== 1 || normalizeDoi(links[0]) !== expectedDoi)
      unverified();
    page = await extractPageInWorker(bytes, 2);
    cover = true;
  }
  const { titleLength, byline, metadataMatch } = verifyHeadingIdentity(
    page,
    paper.title,
    expectedDoi,
    documentDois,
    ids.preprint,
    stamp,
    () => unverified(),
  );
  if (!page.trim() || (!metadataMatch && titleLength < 12)) unverified();
  if ((source || !metadataMatch) && byline === undefined) unverified();
  if (source && !metadataMatch && !cover) {
    const people = byline!.flatMap(bylineNames);
    const id = normalizeArxivId(arxivId);
    const matches =
      paper.authors.some((name) => matchesAuthor(people, name)) ||
      matchesCompleteArxivByline(paper.authors, byline!, textRows, id, stamp, source);
    if (paper.authors.length ? !matches : !(stamp && ids.preprint)) unverified();
  }
  return { match: metadataMatch || cover ? ("doi" as const) : ("title" as const), stamp, cover };
}

// Record the host that served the verified bytes, without signed paths,
// query strings or credentials. A local PDF generation is not an edition.
export function describePdfCopy(
  source: { actual: string; version?: string },
  verified: Awaited<ReturnType<typeof verifyBrowserPdf>>,
) {
  const host = new URL(source.actual).hostname;
  const arxiv = verified.stamp;
  const stage = verified.cover
    ? "accepted"
    : arxiv || normalizeArxivId(source.actual) || source.version === "submittedVersion"
      ? "preprint"
      : source.version === "acceptedVersion"
        ? "accepted"
        : source.version === "publishedVersion"
          ? "published"
          : "unknown";
  return { host, stage, ...(arxiv && { arxiv }) };
}

export async function verifyResearchPdf(bytes: Buffer, paper: Paper) {
  const fail: () => never = () => unverified("无法核对 PDF 所属文献");
  const { firstPageText, identifiers, printedPage, textRows } = await inspectPdf(
    bytes,
    "source-identity",
  );
  const ids = attachmentIds(paper);
  const expectedDoi = ids.dois[0] ?? normalizeDoi(paper.doi);
  const documentDois = identifiers.flatMap((value) => normalizeDoi(value) ?? []);
  if (ids.conflict) fail();
  const { cleaned: page, stamps, stamp } = stripArxivStamps(
    printedPage ?? firstPageText,
    ids.preprint,
    fail,
  );

  let top = firstPageText;
  for (const match of stamps) top = top.replace(match[0], "");
  if (!hasLeadingTopTitle(top, paper.title)) fail();

  const { titleLength, byline, metadataMatch } = verifyHeadingIdentity(
    page,
    paper.title,
    expectedDoi,
    documentDois,
    ids.preprint,
    stamp,
    fail,
  );
  if (!page.trim() || (!metadataMatch && titleLength < 12) || !byline) fail();
  const people = byline.flatMap(bylineNames);
  const matches =
    paper.authors.some((name) => matchesAuthor(people, name)) ||
    matchesCompleteArxivByline(paper.authors, byline, textRows, ids.preprint, stamp);
  if (people.length && paper.authors.length && !matches) fail();
}
