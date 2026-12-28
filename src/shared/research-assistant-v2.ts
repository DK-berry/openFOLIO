import { z } from "zod";
import { id, label } from "./domain";
import { patrolTime } from "./v4";
import type { CreateWorkItemRequestV1 } from "./work-items-v1";

// Offsets cannot describe a recurring wall clock. Keep the captured IANA zone.
export const timeZone = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => {
    if (/^[+-]/.test(value)) return false;
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });

export const fieldWatchSpec = z
  .strictObject({
    topic: label.optional(),
    directionId: id.optional(),
    zone: timeZone,
    localTime: patrolTime.default("17:00"),
    weekday: z.literal(5).default(5),
    // Both choices must be resolved explicitly before a watch can be proposed.
    termMonths: z.literal(6).nullable(),
    publicationWindow: z.enum(["last_6_months", "any"]),
    includeExisting: z.boolean().default(false),
    skipRead: z.literal(true).default(true),
    sourceMode: z.literal("local").default("local"),
  })
  .refine((s) => Boolean(s.topic) !== Boolean(s.directionId));

export const readingPlanSpec = z.strictObject({
  limit: z.literal(30),
  order: z.literal("saved_desc"),
  groupBy: z.literal("question"),
  recommendCount: z.literal(5),
});

const request = z.strictObject({ v: z.literal(2), requestId: id });
export const researchRequestV2 = z.discriminatedUnion("template", [
  request.extend({ template: z.literal("field_watch"), spec: fieldWatchSpec }),
  request.extend({ template: z.literal("reading_plan"), spec: readingPlanSpec }),
]);

export type FieldWatchSpec = z.infer<typeof fieldWatchSpec>;
export type ResearchRequestV2 = z.infer<typeof researchRequestV2>;
export type CreateResearchWork = CreateWorkItemRequestV1 | z.input<typeof researchRequestV2>;
