import type { Paper } from "@/shared";
import { quoteIndex } from "@/shared/reader-source";
import type { EvidenceRef } from "@/shared/research-assistant-v2";
import { physicalPageText } from "@/server/db/reading-source";

// Final, read-only confirmation after verifyEvidence. Even a self-consistent
// legacy parsed document can have incorrect page numbers. Never rebind a
// citation to a different page, silently rewrite the cache or guess a match.
export async function confirmPhysicalQuote(
  paper: Paper | undefined,
  ref: EvidenceRef | null,
): Promise<"verified" | "needs_review"> {
  if (
    !paper ||
    ref?.sourceKind !== "pdf_quote" ||
    ref.paperId !== paper.id ||
    !Number.isSafeInteger(ref.page) ||
    ref.page < 1
  )
    return "needs_review";
  try {
    const text = await physicalPageText(paper, ref.pdfSha256, ref.page);
    const at = quoteIndex(text, ref.quote);
    if (at >= 0 && quoteIndex(text, ref.quote, at + 1) < 0) return "verified";
  } catch {
    // Missing, changed, oversized, unparseable, or outside the page tree.
  }
  return "needs_review";
}
