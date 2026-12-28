import { z } from "zod";
import type { Paper } from "./domain";
import { elsevierDoi } from "./elsevier-doi";

export const pdfCopy = z.object({
  host: z.string().max(253),
  arxiv: z.string().max(128).optional(),
  stage: z.enum(["preprint", "accepted", "published", "unknown"]),
});

export const pdfFailureReasons = [
  "PDF_DENIED", "PDF_UNAVAILABLE", "PDF_NOT_PDF", "PDF_LOCAL", "PDF_MISSING",
  "PDF_INVALID", "PDF_UNVERIFIED", "PDF_DOI_MISMATCH", "PDF_TOO_LARGE", "PDF_CONFLICT",
] as const;
export type PdfFailureReason = (typeof pdfFailureReasons)[number];

// The generation prevents a stale A → B → A replacement. Older imports
// may have no digest yet. Their immutable path still identifies the file.
export function replacementToken(paper: Pick<Paper, "id" | "pdfPath" | "metadata">) {
  if (!paper.pdfPath) return undefined;
  const { pdfVersion, pdfSha256 } = paper.metadata;
  return [paper.id, typeof pdfVersion === "number" ? pdfVersion : 0,
    typeof pdfSha256 === "string" ? pdfSha256 : paper.pdfPath].join(":");
}

// Page coordinates require a versioned PDF.js load. A legacy path alone
// can authorize an explicit replacement, but cannot identify rendered bytes.
export function annotationToken(paper: Pick<Paper, "id" | "pdfPath" | "pdfStatus" | "metadata">) {
  const { pdfVersion, pdfSha256 } = paper.metadata;
  if (paper.pdfStatus !== "ready" || typeof pdfVersion !== "number" ||
      !Number.isSafeInteger(pdfVersion) || pdfVersion < 1 ||
      typeof pdfSha256 !== "string" || !/^[a-f0-9]{64}$/.test(pdfSha256)) return;
  return replacementToken(paper);
}

const ARXIV_URL_RE =
  /^https?:\/\/(?:(?:www|export)\.)?arxiv\.org\/(?:abs|pdf|html)\/((?:[a-z-]+(?:\.[a-z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?)(?:\.pdf)?(?:[?#].*)?$/i;

function cleanArxivId(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^arxiv:\s*/i, "")
    .replace(/\.pdf$/i, "")
    .trim();
  if (
    /^(?:[a-z-]+(?:\.[a-z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?$/i.test(cleaned)
  ) {
    return cleaned;
  }
  return null;
}

export function extractArxivIdFromUrl(url?: string | null): string | null {
  if (!url) return null;
  const match = ARXIV_URL_RE.exec(url.trim());
  return match?.[1] ? match[1] : null;
}

function normalizeAcademicPdfUrl(url: string): string {
  const trimmed = url.trim();
  const arxivId = extractArxivIdFromUrl(trimmed);
  if (arxivId) {
    return `https://arxiv.org/pdf/${arxivId}.pdf`;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.hostname.toLowerCase() === "openreview.net" &&
      parsed.pathname === "/forum" &&
      parsed.searchParams.get("id")
    ) {
      return `https://openreview.net/pdf?id=${encodeURIComponent(parsed.searchParams.get("id")!)}`;
    }
  } catch {
    // Keep original URL if parsing fails
  }
  return trimmed;
}

export function deriveOaPdfCandidates(
  paper: Pick<Paper, "oaPdfUrl" | "arxivId"> &
    Partial<Pick<Paper, "externalUrl">>,
  overrideUrl?: string,
): string[] {
  const candidates: string[] = [];
  const pushUnique = (url: string | null | undefined) => {
    if (!url) return;
    const trimmed = url.trim();
    if (!trimmed || candidates.includes(trimmed)) return;
    candidates.push(trimmed);
  };

  if (overrideUrl) {
    pushUnique(normalizeAcademicPdfUrl(overrideUrl));
  }
  if (paper.oaPdfUrl) {
    pushUnique(normalizeAcademicPdfUrl(paper.oaPdfUrl));
  }

  const arxivId =
    cleanArxivId(paper.arxivId) ??
    extractArxivIdFromUrl(paper.oaPdfUrl) ??
    extractArxivIdFromUrl(paper.externalUrl);
  if (arxivId) {
    pushUnique(`https://arxiv.org/pdf/${arxivId}.pdf`);
  }

  if (paper.externalUrl) {
    const normalizedExternal = normalizeAcademicPdfUrl(paper.externalUrl);
    if (normalizedExternal !== paper.externalUrl.trim()) {
      pushUnique(normalizedExternal);
    }
  }

  return candidates;
}

export function deriveOaPdfUrl(
  paper: Pick<Paper, "oaPdfUrl" | "arxivId"> &
    Partial<Pick<Paper, "externalUrl">>,
): string | null {
  return deriveOaPdfCandidates(paper)[0] ?? null;
}

// Offer exactly the sources the local download pipeline can attempt.
// Publisher access is conditional and must not be labelled open access.
export function pdfAccess(paper: Pick<Paper, "oaPdfUrl" | "arxivId" | "externalUrl" | "doi"> & Partial<Pick<Paper, "metadata">>) {
  if (deriveOaPdfUrl(paper) || paper.metadata?.radarPdfCandidate === true) return "open";
  return elsevierDoi(paper.doi) ? "publisher" : null;
}
