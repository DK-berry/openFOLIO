import { z } from "zod";
import { radarFeedItem } from "@/shared/v3";

export const ArrivalTagSchema = z.string().optional();
export const TaggedRadarListSchema = z.array(
  radarFeedItem.extend({ arrivalTag: ArrivalTagSchema }),
);

export const CategorySchema = z.enum([
  "AI",
  "DM",
  "NLP",
  "HCI",
  "EdTech",
  "CV",
  "Systems",
]);
export const RankSchema = z.enum(["A", "B", "C", "N"]);
export const MilestoneSchema = z.object({
  type: z.enum([
    "abstract",
    "submission",
    "review_release",
    "rebuttal",
    "notification",
    "camera_ready",
    "conference",
  ]),
  label: z.string(),
  dateIso: z.iso.datetime(),
  rawDate: z.string(),
  timezone: z.string(),
  comment: z.string().nullable(),
});
const count = z.int().nonnegative();
export const ReleaseWatchSchema = z.object({
  status: z.enum([
    "upcoming",
    "awaiting_public_list",
    "syncing",
    "synced",
    "error",
  ]),
  errorStage: z
    .enum(["index", "primary", "fallback", "parse", "score", "import"])
    .optional(),
  deferredCount: count.optional(),
  lastCheckedAt: z.iso.datetime().nullable(),
  lastSyncedAt: z.iso.datetime().nullable(),
  acceptedTotal: count,
  matchedCount: count,
  importedCount: count,
  sourceUsed: z.string().nullable(),
  note: z.string().nullable(),
  enabled: z.boolean(),
});
export const ConferenceDeadlineItemSchema = z.object({
  id: z.string(),
  venueKey: z.string(),
  venueId: z.string().nullable(),
  title: z.string(),
  fullName: z.string(),
  year: z.int(),
  category: CategorySchema,
  ccfRank: RankSchema,
  ccfNote: z.string().nullable(),
  coreRank: z.string().nullable(),
  isTracked: z.boolean(),
  domainCore: z.boolean(),
  milestones: z.array(MilestoneSchema),
  nextMilestone: MilestoneSchema.extend({ daysRemaining: count }).nullable(),
  place: z.string().nullable(),
  dateText: z.string().nullable(),
  websiteUrl: z.httpUrl().nullable(),
  openreviewUrl: z.httpUrl().nullable(),
  papercopilotUrl: z.httpUrl().nullable(),
  acceptRateSummary: z.string().nullable(),
  releaseWatch: ReleaseWatchSchema,
});
const scope = z.enum(["tracked", "all"]).optional();
const id = z.string().min(1).max(256).optional();
export const CalendarQuerySchema = z.strictObject({ scope, id });
export const DeadlineQuerySchema = CalendarQuerySchema.extend({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  category: CategorySchema.optional(),
  ccfRank: RankSchema.optional(),
  q: z.string().trim().max(100).optional(),
});
export const DeadlineListSchema = z.object({
  items: z.array(ConferenceDeadlineItemSchema),
  stats: z.object({
    total: count,
    tracked: count,
    upcoming: count,
    awaitingPublicList: count,
  }),
});
export const SyncResultSchema = z.object({
  updated: count,
  failed: z.array(z.string()),
});
export const ReleaseCheckSchema = z
  .strictObject({ id, enabled: z.boolean().optional() })
  .refine((v) => v.enabled === undefined || !!v.id);
export const ReleaseListSchema = z.object({
  items: z.array(
    ReleaseWatchSchema.extend({
      id: z.string(),
      title: z.string(),
      venueId: z.string().nullable(),
      year: z.int().nullable(),
    }),
  ),
});
