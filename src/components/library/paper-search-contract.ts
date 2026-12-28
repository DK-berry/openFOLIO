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
