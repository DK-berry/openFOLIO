import { z } from "zod";
import {
  count,
  date,
  fields,
  httpUrl,
  id,
  job,
  label,
  radarItem,
  paperImportance,
} from "./domain";

const day = z.iso.date();
const timestamp = z.iso.datetime();
const timestamps = { createdAt: timestamp, updatedAt: timestamp };
const stream = z.enum(["latest", "backfill"]);
export const radarStream = z.enum(["latest", "backfill", "all"]);
// Year precision is preserved on archive entries. RadarItem.publishedAt remains nullable.
const publicationDate = z.union([day, z.string().regex(/^\d{4}$/)]).nullable();
export const radarEntry = z.strictObject({
  id,
  radarItemId: id,
  stream,
  day,
  publicationDate,
  score: z.number().min(0).max(100),
  recommendReason: z.string().min(1),
  directionIds: z.array(id),
  scholarIds: z.array(id),
  classic: z.boolean(),
  ...timestamps,
});
export const radarFeedItem = radarItem.extend({
  savedPaper: z.object({ id, importance: paperImportance }).optional(),
  stream: stream.optional(),
  entryDay: day.optional(),
  publicationDate: publicationDate.optional(),
  entryScore: radarEntry.shape.score.optional(),
  recommendReason: radarEntry.shape.recommendReason.optional(),
  matchedScholarIds: z.array(id).optional(),
  classic: z.boolean().optional(),
  rawVenue: z.string().nullish().optional(),
  venueAbbr: z.string().nullish().optional(),
});

export const jobTicket = z.strictObject({
  jobId: id,
  status: job.shape.status,
  stream,
  deduplicated: z.boolean(),
});
export const venueFailure = z.strictObject({
  id,
  abbr: z.string(),
  reason: z.string(),
});
export const jobProgress = z.strictObject({
  jobId: id,
  stream,
  status: job.shape.status,
  phase: z.enum([
    "queued",
    "fetch",
    "filter",
    "score",
    "commit",
    "done",
    "failed",
  ]),
  completedVenues: count,
  totalVenues: count,
  currentVenue: z.string().nullable(),
  scanned: count,
  filtered: count,
  scored: count,
  inserted: count,
  duplicates: count,
  updated: count,
  failedVenues: z.array(venueFailure),
  partial: z.boolean(),
  remainingVenues: count.optional(),
  remainingScores: count.optional(),
  reusedVenues: count.optional(),
  reusedScores: count.optional(),
  continuedBy: id.optional(),
  updatedAt: timestamp,
  failureReason: z.enum(["cancelled","recovery","other"]).optional(),
  lastError: z.string().nullable(),
  result: fields.nullable(),
});
// Read legacy progress snapshots without rewriting historical job payloads.
export function jobFailureReason(job: Pick<JobProgress,"failureReason"|"lastError">) {
  if(job.failureReason) return job.failureReason;
  if(job.lastError==="已取消") return "cancelled";
  if(job.lastError==="任务恢复失败，请重新启动。") return "recovery";
  return "other";
}
export function isIncompletePatrol(job: JobProgress) {
  return job.stream === "latest" && jobFailureReason(job) !== "cancelled" &&
    (job.status === "failed" || (job.status === "succeeded" && job.partial));
}

export const backfillStatus = z.strictObject({
  total: count,
  byYear: z.strictObject({
    "2026": count,
    "2025": count,
    "2024": count,
    pre2024: count,
  }),
  classics: count,
  activeJob: jobProgress.nullable(),
  lastJob: jobProgress.nullable(),
  minYear: count.optional(),maxYear: count.optional(),
  yearCoverage:z.array(z.object({year:count,status:z.enum(["complete","partial","failed","unavailable","pending"]),paperCount:count,coveredVenues:count,totalVenues:count,unavailableVenues:count.optional(),totalScanned:count.optional(),matchedCount:count.optional(),lastError:z.string().nullable().optional()})).optional(),
  yearHistogram: z.record(z.string(), count).optional(),
  byDirection: z.record(z.string(), count).optional(),
  byVenueCount: count.optional(),
});

export const scholar = z.strictObject({
  id,
  openAlexId: id,
  displayName: label,
  displayNameZh: label.nullable(),
  orcid: z.string().nullable(),
  affiliation: z.string().nullable(),
  hIndex: count.nullable(),
  worksCount: count.nullable(),
  citedByCount: count.nullable(),
  topics: z.array(label),
  group: label,
  followedAt: timestamp.nullable(),
  lastSyncedAt: timestamp.nullable(),
  homepageUrl: httpUrl.nullable().default(null),
  googleScholarUrl: httpUrl.nullable().default(null),
  dblpUrl: httpUrl.nullable().default(null),
  linksCheckedAt: timestamp.nullable().default(null),
  ...timestamps,
});
export const scholarSearchCandidate = scholar.extend({
  matchedWork: z.boolean().optional(),
  representativeWorks: z
    .array(z.object({ title: z.string(), url: httpUrl }))
    .optional(),
});
export const pulseItem = z.strictObject({
  id,
  source: z.enum(["hf", "github", "scholar", "arxiv"]),
  externalId: z.string(),
  day,
  canonicalKey: z.string(),
  title: z.string(),
  summaryZh: z.string().nullable(),
  url: httpUrl,
  publishedAt: date.nullable(),
  observedAt: timestamp,
  evidence: z.record(z.string(), z.unknown()),
  ...timestamps,
});
export const pulseBrief = z.strictObject({
  day,
  sections: z.array(
    z.strictObject({
      topic: z.enum(["论文", "开源", "关注"]),
      picks: z.array(
        z.strictObject({
          itemId: id,
          factIds: z.array(id),
          directionId: id.nullable(),
          action: z.enum(["读摘要", "看代码", "看原文"]),
        }),
      ),
    }),
  ),
});
export const pulseResponse = z.strictObject({
  day,
  items: z.array(pulseItem),
  brief: pulseBrief.nullable(),
  partial: z.boolean(),
  failedSources: z.array(pulseItem.shape.source).optional(),
});

export type RadarEntry = z.infer<typeof radarEntry>;
export type RadarFeedItem = z.infer<typeof radarFeedItem>;
export type JobTicket = z.infer<typeof jobTicket>;
export type JobProgress = z.infer<typeof jobProgress>;
export type Scholar = z.infer<typeof scholar>;
export type ScholarSearchCandidate = z.infer<typeof scholarSearchCandidate>;
export type PulseItem = z.infer<typeof pulseItem>;
export type PulseBrief = z.infer<typeof pulseBrief>;
export type PulseResponse = z.infer<typeof pulseResponse>;
