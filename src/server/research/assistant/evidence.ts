import {
  evidenceRef,
  type EvidenceRef,
  type RecentSelection,
} from "@/shared/research-assistant-v2";
import { pageText, quoteIndex } from "@/shared/reader-source";

// Server-only projection from work/evidence.material after attachment
// verification. No attachment bytes, paths or client-supplied page text.
export type LocalMaterial = {
  libraryScope: string;
  paperId: string;
  stamp: string;
  abstract: string | null;
  pdfSha256?: string;
  pages: readonly { page: number; text: string }[];
};

// Verifies provenance and literal support only. Never certify a generated
// interpretation of the quote or use a summary as original source text.
export function verifyEvidence(
  snapshot: RecentSelection,
  doc: LocalMaterial | undefined,
  candidate: unknown,
): EvidenceRef | null {
  const ref = evidenceRef.safeParse(candidate).data;
  if (!ref || !doc || doc.libraryScope !== snapshot.libraryScope || doc.paperId !== ref.paperId)
    return null;
  const paper = snapshot.papers.find((p) => p.id === ref.paperId);
  if (!paper || paper.stamp !== doc.stamp) return null;
  if (ref.sourceKind === "pdf_quote" && doc.pdfSha256 !== ref.pdfSha256) return null;
  const text =
    ref.sourceKind === "abstract" ? doc.abstract : doc.pages.find((p) => p.page === ref.page)?.text;
  const quote = pageText(ref.quote);
  if (!text) return null;
  const original = pageText(text);
  const first = quoteIndex(original, quote);
  if (first < 0) return null;
  // The v2 evidence reference carries no surrounding context or occurrence.
  if (ref.sourceKind === "pdf_quote" && quoteIndex(original, quote, first + 1) >= 0) return null;
  return { ...ref, quote };
}
