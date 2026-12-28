import type { Paper } from "@/shared";
import { quoteIndex } from "@/shared/reader-source";
import type { EvidenceRef } from "@/shared/research-assistant-v2";
import { physicalPageText } from "@/server/db/reading-source";
import { PdfVerificationError } from "@/server/pipeline/pdf";
import { fingerprintOf } from "./identity";

export type PhysicalQuoteAnchor = {
  offset: number;
  context: { before: string; after: string };
  binding: string;
};

export type PhysicalQuoteInspection =
  | { ok: true; anchor: PhysicalQuoteAnchor }
  | { ok: false; reason: "identity_conflict" | "page_mismatch" };

// A physical binding includes the surrounding words and PDF.js offsets,
// never offsets into cached layout text. Do not guess a different page.
export async function inspectPhysicalQuote(
  paper: Paper | undefined,
  ref: EvidenceRef | null,
  matchPaper = false,
): Promise<PhysicalQuoteInspection> {
  if (
    !paper ||
    ref?.sourceKind !== "pdf_quote" ||
    ref.paperId !== paper.id ||
    !Number.isSafeInteger(ref.page) ||
    ref.page < 1 ||
    paper.metadata.pdfPageIndexVersion !== 2 ||
    typeof paper.metadata.pdfVersion !== "number" ||
    paper.metadata.pdfVersion < 1 ||
    typeof paper.metadata.pageCount !== "number"
  )
    return { ok: false, reason: "page_mismatch" };
  try {
    const text = await physicalPageText(
      paper,
      ref.pdfSha256,
      ref.page,
      paper.metadata.pageCount,
      matchPaper,
    );
    if (
      matchPaper &&
      /^\s*(?:table of contents\b|contents\b|目录|目次|references\b|bibliography\b)/iu.test(text)
    )
      return { ok: false, reason: "page_mismatch" };
    const offset = quoteIndex(text, ref.quote);
    if (offset < 0 || quoteIndex(text, ref.quote, offset + 1) >= 0)
      return { ok: false, reason: "page_mismatch" };
    const end = offset + ref.quote.length;
    const context = {
      before: text.slice(Math.max(0, offset - 120), offset),
      after: text.slice(end, end + 120),
    };
    return {
      ok: true,
      anchor: {
        offset,
        context,
        binding: fingerprintOf([
          ref,
          paper.metadata.pdfVersion,
          paper.metadata.pdfPageIndexVersion,
          paper.metadata.pageCount,
          offset,
          context,
        ]),
      },
    };
  } catch (error) {
    if (error instanceof PdfVerificationError) {
      return { ok: false, reason: "identity_conflict" };
    }
    return { ok: false, reason: "page_mismatch" };
  }
}

export async function locatePhysicalQuote(
  paper: Paper | undefined,
  ref: EvidenceRef | null,
  matchPaper = false,
) {
  const result = await inspectPhysicalQuote(paper, ref, matchPaper);
  return result.ok ? result.anchor : null;
}

export async function confirmPhysicalQuote(
  paper: Paper | undefined,
  ref: EvidenceRef | null,
  expectedBinding?: string,
): Promise<"verified" | "needs_review"> {
  const anchor = await locatePhysicalQuote(paper, ref, expectedBinding !== undefined);
  return anchor && (expectedBinding === undefined || anchor.binding === expectedBinding)
    ? "verified"
    : "needs_review";
}
