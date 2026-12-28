import { z } from "zod";
import {
  authorProfile,
  count,
  date,
  httpUrl,
  id,
  label,
  year,
  type AuthorProfile,
} from "./domain";
import { jobProgress, scholar } from "./v3";

export { authorProfile, type AuthorProfile };

const day = z.iso.date();
const timestamp = z.iso.datetime();

export const sharedWork = z.strictObject({
  title: z.string(),
  year: year.nullable().default(null),
  doi: z.string().nullable().default(null),
  venue: z.string().nullable().default(null),
});

export const scholarEdge = z.strictObject({
  id,
  sourceScholarId: id,
  targetScholarId: id,
  weight: count,
  sharedWorks: z.array(sharedWork).default([]),
  updatedAt: timestamp,
});

export const scholarGraphResponse = z.strictObject({
  nodes: z.array(scholar),
  edges: z.array(scholarEdge),
  missingLinksCount: count,
});

export const newsItem = z.strictObject({
  id,
  day,
  category: label,
  firstSeenAt: timestamp.nullish(),
  batchSlot: z.string().nullish(),
  isNew: z.boolean().optional(),
  userAction: z.enum(["click", "like", "dismiss"]).nullish(),
  personalizedReason: z.string().nullish(),
  headlineZh: z.string(),
  summaryZh: z.string().nullable().default(null),
  sourceName: label,
  sourceUrl: httpUrl,
  publishedAt: date.nullable().default(null),
  rank: count.default(0),
  createdAt: timestamp,
});

export const newsResponse = z.strictObject({
  day,
  items: z.array(newsItem),
  sourcesChecked: z.array(z.string()),
  failedSources: z.array(z.string()),
  generatedAt: timestamp,
});

export const matrixRow = z.strictObject({
  id,
  paperId: id,
  directionId: id.nullable().default(null),
  problemZh: z.string().default(""),
  theoryAnchor: z.string().default(""),
  methodZh: z.string().default(""),
  datasetEval: z.string().default(""),
  limitationZh: z.string().default(""),
  researchGapZh: z.string().default(""),
  mode: z.string().default("llm"),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const evidenceStatus = z.enum(["personal", "bound", "stale", "needs_review"]);

export const synthesisCitation = z.strictObject({
  quote: z.string().optional(),
  pdfVersion: z.int().positive().optional(),
  pdfSha256: z.string().optional(),
  evidenceStatus: evidenceStatus.optional(),
  paperId: id,
  title: z.string(),
  authors: z.array(z.string()),
  year: year.nullable().optional(),
  page: z.int().positive().nullable().optional(),
});

export const synthesisRequest = z.strictObject({
  question: z.string().trim().min(1).max(2000),
  paperIds: z.array(id).max(50).optional(),
  directionId: id.optional(),
  style: z.enum(["related_work", "nsfc_review"]).optional(),
  includeCritiques: z.boolean().optional(),
});

export const synthesisResponse = z.strictObject({
  answerMd: z.string(),
  citations: z.array(synthesisCitation),
  reviewerCritiques: z.array(z.string()),
  mode: z.string(),
});

export const patrolTime = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "巡检时间格式须为 HH:MM");

export const patrolStatus = z.strictObject({
  enabled: z.boolean(),
  times: z.array(patrolTime),
  timezone: z.string(),
  lastPatrolAt: timestamp.nullable(),
  nextPatrolAt: timestamp.nullable(),
  lastSummary: z.string().nullable(),
  activeJob: jobProgress.nullable(),
  retryJob: jobProgress.nullable().optional(),
});

export const patrolUpdateInput = z
  .strictObject({
    enabled: z.boolean().optional(),
    times: z.array(patrolTime).max(6).optional(),
  })
  .refine((v) => v.enabled !== undefined || v.times !== undefined, {
    message: "至少提供 enabled 或 times",
  });

export const harvestedScholar = z.strictObject({
  id,
  openAlexId: id,
  displayName: z.string(),
});

export type SharedWork = z.infer<typeof sharedWork>;
export type ScholarEdge = z.infer<typeof scholarEdge>;
export type ScholarGraphResponse = z.infer<typeof scholarGraphResponse>;
export type MatrixRow = z.infer<typeof matrixRow>;
export type SynthesisCitation = z.infer<typeof synthesisCitation>;
export type SynthesisRequest = z.infer<typeof synthesisRequest>;
export type SynthesisResponse = z.infer<typeof synthesisResponse>;
export type PatrolStatus = z.infer<typeof patrolStatus>;
export type PatrolUpdateInput = z.infer<typeof patrolUpdateInput>;
export type HarvestedScholar = z.infer<typeof harvestedScholar>;
