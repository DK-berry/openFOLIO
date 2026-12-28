import { validIssn } from "@/shared/issn";
import { normalizeDoi } from "@/shared/identifiers";
import { evidenceList } from "@/shared/publication-status";
import { z } from "zod";
import {
  count,
  httpUrl,
  id,
  label,
  paper,
  paperImportance,
  year,
} from "@/shared";

const copyVersion = z.enum(["publishedVersion", "acceptedVersion", "submittedVersion"]);
const publication = {
  evidence: evidenceList.optional(),
  title: label.refine((value) => /[\p{L}\p{N}]/u.test(value)),
  authors: z.array(label).max(300).default([]),
  abstract: z.string().trim().max(80_000).optional(),
  doi: z
    .string()
    .trim()
    .max(512)
    .refine(value => Boolean(normalizeDoi(value)), "DOI 无效")
    .optional(),
  arxivId: z
    .string()
    .trim()
    .max(128)
    .regex(
      /^(?:(?:arxiv:\s*|https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/))?(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?(?:\.pdf)?$/i,
    )
    .optional(),
  venueName: label.optional(),
  venueIssns: z.array(z.string().refine(validIssn)).max(8).optional(),
  year: year.optional(),
  url: httpUrl.optional(),
  openAccessPdfUrl: httpUrl.optional(),
  openAccessPdfVersion: copyVersion.optional(),
  openAccessPdfAlternatives: z.array(z.strictObject({ doi: z.string().max(512), url: httpUrl, version: copyVersion.optional() })).max(2).optional(),
  citationCount: count.optional(),
};

export const paperSearchPublication = z.strictObject(publication);

export const paperSearchAddInput = paperSearchPublication.extend({
  importance: paperImportance.default(2),
  collectionIds: z.array(id).max(100).default([]),
  downloadOaPdf: z.boolean().default(true),
});

export const paperSearchCandidate = z.strictObject({
  ...publication,
  uniqueKey: label,
  inLibrary: z.boolean(),
  existingPaperId: id.optional(),
  inRadar: z.boolean(),
  existingRadarId: id.optional(),
  matchedDirectionIds: z.array(id),
});

export const paperSearchResponse = z.strictObject({
  results: z.array(paperSearchCandidate),
  venueStatus: z.enum(["ambiguous", "partial", "unavailable"]).optional(),
  unavailableSources: z.array(
    z.enum(["OpenAlex", "Crossref", "Semantic Scholar", "arXiv"]),
  ),
});

export const paperSearchAddResponse = z.strictObject({
  ok: z.literal(true),
  paper,
  alreadyExists: z.boolean(),
  pdfQueuedOrReady: z.boolean(),
});

export type PaperSearchCandidate = z.infer<typeof paperSearchCandidate>;
export type PaperSearchAddInput = z.infer<typeof paperSearchAddInput>;

const ARXIV_DOI_RE = /^10\.48550\/arxiv\./i;
const PRIMARY_SEARCH_SOURCES = ["OpenAlex", "Semantic Scholar", "Crossref"] as const;

type PreprintCandidateFields = Pick<
  PaperSearchCandidate,
  "doi" | "arxivId" | "venueName" | "venueIssns" | "openAccessPdfVersion"
>;

/**
 * Identifies unrefereed preprint search candidates without mislabeling formally
 * published records that merely offer an author-submitted green-OA PDF copy.
 */
export function isPreprintCandidate(candidate: PreprintCandidateFields): boolean {
  const hasFormalDoi = Boolean(candidate.doi && !ARXIV_DOI_RE.test(candidate.doi));
  const hasVenueIssns = Boolean(candidate.venueIssns && candidate.venueIssns.length > 0);
  if (hasFormalDoi || hasVenueIssns) return false;
  if (candidate.openAccessPdfVersion === "submittedVersion") return true;
  return Boolean(
    candidate.arxivId &&
      (!candidate.venueName || /^arxiv\b/i.test(candidate.venueName.trim())),
  );
}

/**
 * True when all three primary publication indices were unreachable and every
 * returned result comes from a preprint fallback.
 */
export function isPreprintOnlyFallback(
  unavailableSources: ReadonlyArray<string>,
  candidates: ReadonlyArray<PreprintCandidateFields>,
): boolean {
  return (
    candidates.length > 0 &&
    PRIMARY_SEARCH_SOURCES.every((source) => unavailableSources.includes(source)) &&
    candidates.every((candidate) => isPreprintCandidate(candidate))
  );
}
