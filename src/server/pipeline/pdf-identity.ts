import { inspectPdf } from "./pdf-worker";
import { PdfError } from "./pdf";
import { normalizeArxivId, normalizeDoi } from "@/shared/identifiers";
import { attachmentIds } from "../papers/attachment-identity";
import type { Paper } from "@/shared";

function compact(title: string) {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export async function verifyBrowserPdf(
  bytes: Buffer,
  paper: Pick<Paper, "doi" | "title">,
): Promise<"doi" | "title"> {
  const { firstPageText, identifiers } = await inspectPdf(bytes, "identity");
  const documentDois = identifiers.flatMap((value) => normalizeDoi(value) ?? []);

  const expectedDoi = normalizeDoi(paper.doi);
  if (expectedDoi && documentDois.length) {
    if (documentDois.every((doi) => doi === expectedDoi) && firstPageText.trim()) return "doi";
    throw new PdfError("PDF 内的 DOI 与这篇论文不匹配，或文件没有可读取的首页正文");
  }

  // Match a full title in the first-page heading, including titles wrapped
  // over multiple lines. A mention in the abstract or references is not proof.
  const expectedTitle = compact(paper.title);
  const heading =
    firstPageText.slice(0, 2000).split(/^\s*a\s*b\s*s\s*t\s*r\s*a\s*c\s*t\b/im)[0] ?? "";
  const lines = heading.split("\n").map(compact).filter(Boolean);
  if (
    expectedTitle.length >= 12 &&
    lines.some((_, index) => {
      let candidate = "";
      for (const line of lines.slice(index)) {
        candidate += line;
        if (candidate === expectedTitle) return true;
        if (!expectedTitle.startsWith(candidate)) break;
      }
      return false;
    })
  )
    return "title";

  throw new PdfError("无法从 PDF 的 DOI 或首页标题核对这篇论文，请选择对应的论文 PDF");
}

// Reading-line front matter primitives from 5409a8e. Local evidence has
// no download URL pair. Preserve the stricter leading-title boundary and
// treat a missing byline separately from a conflicting byline.
function unverified(): never {
  throw new PdfError("无法核对 PDF 所属文献");
}
const institution =
  /\b(?:affiliations?|department|faculty|school|institute|university|laboratory|centre|center|group)\b|大学|学院|研究所/i;
const contact = /@|\b(?:correspond\w*|e-?mail|orcid)\b|通讯作者/i;
const identifier = /\b(?:doi|arxiv|https?)\b|\b10\.\d{4,9}\s*\//i;

// Some articles have no separate Abstract line. Stop at running text or a
// citation, but keep multiline addresses, dates and correspondence in scope.
function startsBody(line: string) {
  if (
    /^(?:(?:source|data availability)\s*:|(?:see|cf\.|based on|adapted from|for related|prior work)\s|参见|详见|本文|我们)/i.test(
      line,
    )
  )
    return true;
  if (
    contact.test(line) ||
    institution.test(line) ||
    /^(?:received|accepted|published|article doi|doi\b|journal\b)/i.test(line)
  )
    return false;
  return (
    /^\[\d+\]/.test(line) ||
    /\bet al\.\s*\(?\d{4}\b/i.test(line) ||
    /^(?:we|this (?:work|study|paper|article)|our (?:study|results|analysis))\b/i.test(line) ||
    /\b(?:see also|available at|builds? on|based on|reported in|cited in)\b/i.test(line)
  );
}

function headingOf(page: string, expected: string) {
  const heading = page
    .slice(0, 8192)
    .normalize("NFKC")
    .split(
      /^\s*(?:\d+\.?\s+)?(?:a\s*b\s*s\s*t\s*r\s*a\s*c\s*t\b|摘要|references\b|bibliography\b|参考文献|(?:introduction|methods?|results?|related work|discussion)\s*(?:$|:)|正文|引言)/im,
    )[0]!;
  if (/(?:table\s+of\s+contents|^\s*(?:contents|目\s*录)\s*$|\.{4,}\s*\d+\s*$)/im.test(heading))
    unverified();
  // PDF line wrapping can split a DOI after the slash or a hyphen. Keep
  // the suffix with the field so it cannot supply a name on its own.
  const lines = heading
    .replace(/(\b10\.\d{4,9}[ \t]*\/(?:\S*-)?)\s*\n\s*(?=\S)/g, "$1")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const title = compact(expected);
  // Allow a publisher masthead or permission notice before a wrapped title.
  for (let start = 0; title && start < Math.min(6, lines.length); start++) {
    let text = "";
    for (let i = start; i < lines.length; i++) {
      text += compact(lines[i]!);
      if (text === title) {
        const rest = lines.slice(i + 1);
        const body = rest.findIndex(startsBody);
        const byline = body < 0 ? rest : rest.slice(0, body);
        return { metadata: [...lines.slice(0, start), ...byline].join("\n"), byline };
      }
      if (!title.startsWith(text)) break;
    }
  }
  return { metadata: heading, byline: undefined };
}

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

export async function verifyResearchPdf(bytes: Buffer, paper: Paper) {
  const { firstPageText, identifiers, printedPage } = await inspectPdf(bytes, "source-identity");
  const ids = attachmentIds(paper);
  const expectedDoi = ids.dois[0] ?? normalizeDoi(paper.doi);
  const documentDois = identifiers.flatMap((value) => normalizeDoi(value) ?? []);
  if (ids.conflict) unverified();
  let page = printedPage ?? firstPageText;
  // The rotated arXiv stamp can be at either end of the extracted text.
  const stamps = [
    ...page.matchAll(/\barXiv:\s*(\S+)\s+\[[^\]\n]+\]\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}/gi),
  ];
  const stamp = stamps[0]?.[1];
  if (
    stamps.some(
      (m) =>
        !normalizeArxivId(m[1]) ||
        normalizeArxivId(m[1]) !== (ids.preprint ?? normalizeArxivId(stamp)),
    )
  )
    unverified();
  for (const match of stamps) page = page.replace(match[0], "");

  let top = firstPageText;
  for (const match of stamps) top = top.replace(match[0], "");
  const title = compact(paper.title);
  if (title.length < 12 || !compact(top).startsWith(title)) unverified();
  const { metadata, byline } = headingOf(page, paper.title);
  const shortStamps = metadata.matchAll(/^[ \t]*arXiv:[ \t]*(\S+)[ \t]*$/gim);
  for (const line of shortStamps) {
    const actual = normalizeArxivId(line[1]);
    if (actual && (ids.preprint || stamp) && actual !== (ids.preprint ?? normalizeArxivId(stamp)))
      unverified();
  }
  // A printed DOI in the masthead can contradict the record. A matching
  // link alone may be a citation and cannot overrule an unrelated byline.
  const printed = metadata.matchAll(
    /\b(?:https?:\/\/(?:(?:dx|www)\.)?doi\.org\/)?10\.\d{4,9}\s*\/\s*\S+/gi,
  );
  for (const m of printed) {
    const doi = normalizeDoi(m[0].replace(/\s/g, ""));
    if (!doi) unverified();
    documentDois.push(doi);
  }
  if (expectedDoi && documentDois.some((doi) => doi !== expectedDoi)) unverified();
  if (!byline || new Set(documentDois).size > 1) unverified();
  const people = byline.flatMap(bylineNames);
  if (
    people.length &&
    paper.authors.length &&
    !paper.authors.some((name) => matchesAuthor(people, name))
  )
    unverified();
}
