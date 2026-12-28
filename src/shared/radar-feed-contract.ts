import { z } from "zod";

export const RADAR_PAGE_SIZE = 40;
export const CURATED_THRESHOLD = 65;
export const RADAR_LATEST_COUNT =
  "/api/radar/counts?stream=latest&status=new&minScore=65&includeUnscored=1&itemScore=1";
export const RADAR_BACKFILL_COUNT =
  "/api/radar/counts?stream=backfill&status=new";

export const radarCounts = z.object({
  curatedNew: z.number().optional(),
  totalAll: z.number().optional(),
  total: z.number(),
  directions: z.array(z.object({ id: z.string(), count: z.number() })),
  statuses: z
    .partialRecord(z.enum(["new", "saved", "dismissed", "snoozed"]), z.number())
    .optional(),
});

export const radarPageMeta = z.object({
  total: z.number(),
  lowCount: z.number(),
  pageSize: z.number(),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
});
