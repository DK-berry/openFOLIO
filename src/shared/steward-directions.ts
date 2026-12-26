import { z } from "zod";

export const batchSize = 100;
export const directionBinding = z.strictObject({
  conversationId: z.string().min(1).max(128),
  callId: z.uuid(),
  grantId: z.uuid(),
  planId: z.uuid(),
});
export const directionDecision = directionBinding.extend({
  decision: z.literal("approve"),
  selectedIds: z
    .array(z.uuid())
    .min(1)
    .max(batchSize)
    .refine((ids) => new Set(ids).size === ids.length),
});
export const directionSource = z.enum(["linked", "keywords", "explicit"]);
export const directionOutcome = z.enum([
  "unselected",
  "applied",
  "skipped",
  "undone",
  "preserved",
]);
export const directionConflict = z.enum(["identity", "field", "proposal", "missing"]);
export const directionReview = directionBinding.extend({
  runId: z.uuid(),
  phase: z.enum(["preview", "applied", "undone"]),
  more: z.boolean(),
  rows: z
    .array(
      z.strictObject({
        id: z.uuid(),
        title: z.string(),
        from: z.array(z.string()),
        to: z.array(z.string()),
        source: directionSource,
        status: directionOutcome.or(z.literal("pending")),
        conflict: directionConflict.optional(),
      }),
    )
    .min(1)
    .max(batchSize),
});
export type DirectionReview = z.infer<typeof directionReview>;
