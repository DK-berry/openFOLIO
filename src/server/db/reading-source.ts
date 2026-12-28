import { statSync } from "node:fs";
import { createHash } from "node:crypto";
import type { Paper } from "@/shared";
import type { Anchor } from "@/shared/desk";
import { pageText } from "@/shared/reader-source";
import { InvalidInput } from "../http";
import { verifyResearchPdf } from "../pipeline/pdf-identity";
import { extractPageInWorker, withPdfBudget } from "../pipeline/pdf-worker";
import {
  MAX_PDF_BYTES,
  openPaperPdf,
  readParsedDocument,
  resolvePaperPdfPath,
} from "../pipeline/pdf";

export function changed(): never {
  throw new InvalidInput(
    "原 PDF 已更换或无法核对，请重新打开论文",
    undefined,
    409,
  );
}

export function checkSource(paper: Paper, version: string, page: number) {
  const pages = paper.metadata.pageCount;
  if (
    paper.pdfStatus !== "ready" ||
    version !== paper.metadata.pdfSha256 ||
    (typeof pages === "number" && page > pages)
  )
    changed();
  return resolvePaperPdfPath(paper) ?? changed();
}

// Avoid re-reading all attachments when rendering the list. Never serialize
// local identifiers into a client response. A different file requires review.
export function sourceIdentity(pdfPath: string | null) {
  try {
    const path = resolvePaperPdfPath({ pdfPath });
    if (!path) return null;
    const stat = statSync(path, { bigint: true });
    if (!stat.isFile() || stat.size > MAX_PDF_BYTES || stat.size < 8)
      return null;
    return createHash("sha256")
      .update(
        [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/"),
      )
      .digest("hex");
  } catch {
    return null;
  }
}

// A local file can change outside the app. Hash the verified descriptor once
// per file identity, never hold its bytes or a mutable path in the cache.
const verified = new Set<string>();
export async function verifyAttachment(
  paper: Paper,
  version: string,
  page: number,
) {
  const file = await openPaperPdf(checkSource(paper, version, page)).catch(
    changed,
  );
  try {
    await verifyOpenAttachment(file, version);
  } finally {
    await file.close();
  }
}

export async function verifyOpenAttachment(
  file: Awaited<ReturnType<typeof openPaperPdf>>,
  version: string,
) {
  const signature = async () => {
    const stat = await file.stat({ bigint: true });
    if (stat.size > MAX_PDF_BYTES || stat.size < 8) changed();
    return [
      version,
      stat.dev,
      stat.ino,
      stat.size,
      stat.mtimeNs,
      stat.ctimeNs,
    ].join("/");
  };
  const key = await signature();
  if (verified.has(key)) return;
  const hash = createHash("sha256");
  for await (const chunk of file.createReadStream({
    autoClose: false,
    start: 0,
    end: MAX_PDF_BYTES - 1,
  }))
    hash.update(chunk);
  if (hash.digest("hex") !== version || (await signature()) !== key) changed();
  if (verified.size >= 128) verified.clear();
  verified.add(key);
}

// Match against this paper's parsed page, never a passage submitted by
// another window, a neighbouring page, or generated notes. Ignore only layout.
export function readContext(paper: Paper, anchor: Anchor) {
  checkSource(paper, anchor.version, anchor.page);
  const parsed = readParsedDocument(paper, 8 * 1024 * 1024);
  if (
    !parsed ||
    parsed.pageStatus === "needs_review" ||
    parsed.paperId !== paper.id ||
    parsed.sha256 !== anchor.version ||
    parsed.pageCount < anchor.page ||
    parsed.pageCount !== parsed.pages.length
  )
    changed();
  const source = parsed.pages[anchor.page - 1];
  if (!source || source.page !== anchor.page || source.text.length > 256000)
    changed();
  const text = pageText(source.text);
  if (!anchor.selection) return { before: text.slice(0, 520), after: "" };
  const quote = pageText(anchor.selection.text);
  if (!quote.trim()) throw unmatched();
  if (!text.includes(quote)) return checkTextLayer(paper, anchor, quote);
  return around(text, quote);
}

const unmatched = () =>
  new InvalidInput("无法在这页核对选文，请缩短选区或直接放入本页");

function around(text: string, quote: string) {
  const start = text.indexOf(quote);
  if (start < 0) throw unmatched();
  const end = start + quote.length;
  if (text.indexOf(quote, start + 1) !== -1) return { before: "", after: "" };
  return {
    before: text.slice(Math.max(0, start - 180), start),
    after: text.slice(end, end + 180),
  };
}

// Old builtin extracts may split words at PDF kerning instructions or lack
// a font's ligature map. Re-read only the requested page with the same text
// engine as the viewer. Never guess a glyph or erase spaces between words.
async function checkTextLayer(paper: Paper, anchor: Anchor, quote: string) {
  const text = await physicalPageText(paper, anchor.version, anchor.page);
  const first = text.indexOf(quote);
  if (first < 0 || text.indexOf(quote, first + 1) !== -1) throw unmatched();
  return around(text, quote);
}

// Unlike the parsed cache, this is bound to the physical page tree of
// the attachment whose bytes match the requested version.
export function physicalPageText(
  paper: Paper, version: string, page: number, expectedPages?: number, matchPaper = false,
) {
  const limit = 8 * 1024 * 1024;
  return withPdfBudget(async () => {
    const file = await openPaperPdf(checkSource(paper, version, page)).catch(changed);
    try {
      const { size } = await file.stat();
      if (size < 8 || size > limit) throw unmatched();
      const bytes = Buffer.alloc(size);
      let at = 0;
      while (at < size) {
        const { bytesRead } = await file.read(bytes, at, size - at, at);
        if (!bytesRead) changed();
        at += bytesRead;
      }
      if (createHash("sha256").update(bytes).digest("hex") !== version)
        changed();
      if (matchPaper) await verifyResearchPdf(bytes, paper);
      const layer = await extractPageInWorker(bytes, page, expectedPages).catch(() => {
        throw unmatched();
      });
      return pageText(layer);
    } finally {
      await file.close();
    }
  }, { bytes: limit });
}
