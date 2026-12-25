import { z } from "zod";

const citation = z.object({ page: z.int().positive(), quote: z.string().min(1) });
export const qaResponseSchema = z.strictObject({
  answer: z.string().min(1),
  citations: z.array(citation),
  mode: z.enum(["llm", "offline"]),
  tokens: z.int().nonnegative(),
});
export const qaStreamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("meta"),
    mode: qaResponseSchema.shape.mode,
    modelLabel: z.string().optional(),
    startedAt: z.iso.datetime(),
  }),
  z.object({
    type: z.literal("delta"),
    text: z.string(),
    reset: z.boolean().optional(),
  }),
  z.object({ type: z.literal("citation"), citation }),
  z.object({ type: z.literal("done"), turnId: z.string(), result: qaResponseSchema }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
    code: z.string().optional(),
  }),
]);
export type QaStreamEvent = z.infer<typeof qaStreamEventSchema>;
