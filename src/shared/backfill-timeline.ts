import { archiveYearsQuery } from "@/shared/backfill-range";
import { z } from "zod";
import { backfillTimelineItem } from "./api";
import { id } from "./domain";

const year = z.string().regex(/^\d{4}$/);
export const backfillOverviewQuery = z
  .object({
    year: z
      .string()
      .regex(/^(?:\d{4}|classic)$/)
      .optional(),
    years: archiveYearsQuery.optional(),
    yearFrom: year.optional(),
    yearTo: year.optional(),
    directionId: id.optional(),
    venueId: id.optional(),
  })
  .refine(
    (value) => !value.yearFrom || !value.yearTo || value.yearFrom <= value.yearTo,
    {
      message: "起始年份不能晚于结束年份",
      path: ["yearTo"],
    },
  );

export const backfillTimelineOverview = z.object({
  mode: z.literal("overview"),
  axisMode: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("multi_year"), years: z.array(z.number()) }),
    z.object({
      kind: z.literal("single_year"),
      year: z.number(),
      months: z.array(z.number()),
    }),
  ]),
  columnStats: z.array(
    z.object({
      key: z.number(),
      label: z.string(),
      x: z.number(),
      total: z.number(),
      shown: z.number(),
      overflow: z.number(),
      compactCount: z.string(),
    }),
  ),
  directionCounts: z.record(z.string(), z.number()),
  nodes: z
    .array(
      z.object({
        item: backfillTimelineItem.extend({ venueAbbr: z.string().nullable() }),
        x: z.number(),
        y: z.number(),
        r: z.number(),
        year: z.number(),
        month: z.number(),
        priority: z.number(),
        hasFollowedAuthor: z.boolean(),
      }),
    )
    .max(340),
});

export type BackfillOverviewQuery = z.output<typeof backfillOverviewQuery>;
export type BackfillTimelineOverview = z.output<typeof backfillTimelineOverview>;
