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

// Limit printed metadata to the article heading. A bibliography or a DOI
// mentioned by an author in running text cannot establish document identity.
function headingOf(page: string) {
  const heading = page.slice(0, 2000)
    .split(/^\s*(?:a\s*b\s*s\s*t\s*r\s*a\s*c\s*t\b|摘要|references\b|bibliography\b|参考文献|(?:\d+\.?\s+)?(?:introduction|methods?|results?|related work|discussion)\s*$|正文|引言)/im)[0]!;
  if (/(?:table\s+of\s+contents|^\s*(?:contents|目\s*录)\s*$|\.{4,}\s*\d+\s*$)/im.test(heading))
    unverified();
  return heading;
}

function titleEnd(heading: string, expected: string) {
  const lines = heading.split("\n");
  const title = compact(expected);
  if (!title) return;
  // Allow a publisher masthead or permission notice before a wrapped title.
  for (let start = 0; start < Math.min(6, lines.length); start++) {
    let text = "";
    for (let i = start; i < lines.length; i++) {
      text += compact(lines[i]!);
      if (text === title) return lines.slice(i + 1).join("\n");
      if (!title.startsWith(text)) break;
    }
  }
}

// PDF fonts can represent accents as separate glyphs. Compare whole family
// names, tolerating affiliation numbers, punctuation and diacritics.
function authorWords(text: string): string[] {
  return text.normalize("NFKD").toLowerCase().replace(/[\p{M}ˇ˘´`¸]/gu, "")
    .match(/\p{L}+/gu) ?? [];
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
  const heading = headingOf(page);
  const shortStamps = heading.matchAll(/^[ \t]*arXiv:[ \t]*(\S+)[ \t]*$/gim);
  for (const line of shortStamps) {
    const actual = normalizeArxivId(line[1]);
    if (actual && (ids.preprint || stamp) && actual !== (ids.preprint ?? normalizeArxivId(stamp)))
      unverified();
  }
  const metadataMatch = !!expectedDoi && documentDois.includes(expectedDoi);
  // A printed DOI in the masthead can contradict the record. A matching
  // link alone may be a citation and cannot overrule an unrelated byline.
  const byline = titleEnd(heading, paper.title);
  const masthead = byline === undefined ? heading : heading.slice(0, heading.length - byline.length)
    + byline.split("\n", 2).join("\n");
  const printed = masthead.matchAll(/^\s*(?:doi\s*:?\s*)?(?:https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)\s*$/gim);
  for (const m of printed) {
    const doi = normalizeDoi(m[1]);
    if (doi) documentDois.push(doi);
  }
  if (expectedDoi && documentDois.some(doi => doi !== expectedDoi))
    throw new PdfVerificationError("PDF_DOI_MISMATCH", "PDF 内的 DOI 与这篇论文不匹配");
  if (!page.trim() || (!metadataMatch && compact(paper.title).length < 12)) unverified();
  if ((source || !metadataMatch) && byline === undefined) unverified();
  if (source && !metadataMatch && !cover) {
    const names = authorWords(byline!.slice(0, 900));
    const matches = paper.authors.some(name => {
      const family = authorWords(name.split(",")[0]!).at(-1);
      if (!family) return false;
      const given = authorWords(name.includes(",") ? name.split(",")[1]! : name).at(0);
      if (!given || given === family) return names.includes(family);
      const initial = given[0]!;
      return names.some((word, i) => word === family &&
        (names[i - 1]?.startsWith(initial) || names[i + 1]?.startsWith(initial) ||
          names.slice(Math.max(0, i - 3), i).includes(given)));
    });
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
