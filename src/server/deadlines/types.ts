import type { z } from "zod";
import type {
  ConferenceDeadlineItemSchema,
  ReleaseWatchSchema,
  MilestoneSchema,
  DeadlineQuerySchema,
} from "./schemas";
export type ConferenceDeadlineItem = z.infer<
  typeof ConferenceDeadlineItemSchema
>;
export type Milestone = z.infer<typeof MilestoneSchema>;
export type ReleaseWatch = z.infer<typeof ReleaseWatchSchema> & {
  archiveUrl?: string;
  pendingSince?: string;
  deferredSince?: string;
  lastTrigger?: "auto" | "manual";
};
export type DeadlineQuery = z.infer<typeof DeadlineQuerySchema>;
export type Edition = Pick<ConferenceDeadlineItem, "year" | "milestones"> &
  Partial<
    Pick<
      ConferenceDeadlineItem,
      | "place"
      | "dateText"
      | "websiteUrl"
      | "acceptRateSummary"
      | "coreRank"
      | "ccfRank"
      | "fullName"
    >
  >;
export type Series = Pick<
  ConferenceDeadlineItem,
  "venueKey" | "title" | "fullName" | "category" | "ccfRank" | "websiteUrl"
>;
export const DAY = 86_400_000;
