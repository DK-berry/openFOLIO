import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Paper } from "@/shared";
import type { ReaderEchoItemV1 } from "@/shared/reader-companion-v1";
import { currentSource, readerSource } from "@/shared/reader-source";
import { libraryFetch } from "../api";
import { citationRects, readPageText } from "./pdf-content";

// A page number alone is a hint. Never search neighboring pages or weaken
// the quote to make a stale, ambiguous or missing anchor appear to match.
export async function locateEcho(
  doc: PDFDocumentProxy,
  paper: Paper,
  item: ReaderEchoItemV1,
  session: string,
  signal: AbortSignal,
) {
  const { page, quote } = item;
  const source = readerSource.safeParse(item.source);
  if (
    !source.success || !currentSource(paper, source.data) ||
    item.kind !== "paper_snippet" || !item.hasLocalPdf || item.paperId !== paper.id ||
    !page || page > doc.numPages || source.data.pages.length !== 1 ||
    source.data.pages[0] !== page || item.id !== `paper_snippet:${paper.id}:${page}` ||
    (typeof paper.metadata.pageCount === "number" && paper.metadata.pageCount !== doc.numPages) ||
    typeof quote !== "string" || quote.trim().length < 20 || !item.excerpt.includes(quote)
  ) return null;

  const data = await readPageText(await doc.getPage(page));
  const rects = citationRects(data, { page, quote, context: { before: "", after: "" } });
  if (!rects.length) return null;

  // Recheck the opened attachment after PDF.js extraction, as in jumpFromAi.
  const check = await libraryFetch(
    `/api/papers/${encodeURIComponent(paper.id)}/pdf?v=${source.data.pdfSha256}`,
    { method: "HEAD", headers: { "X-Library-Session": session }, cache: "no-store", signal },
  );
  if (!check.ok || !check.headers.get("content-type")?.startsWith("application/pdf")) return null;
  const { width, height } = data.viewport;
  return { page, rects, size: { width, height } };
}
