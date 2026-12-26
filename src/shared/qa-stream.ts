import { z } from "zod";
import { citationSchema as citation, readerSource } from "./reader-source";

export const qaResponseSchema = z.strictObject({
  answer: z.string().min(1),
  citations: z.array(citation),
  source: readerSource.nullable().optional(),
  selection: citation.optional(),
  omittedCitations: z.int().nonnegative().optional(),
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
