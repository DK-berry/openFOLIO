import { z } from "zod";
export const memoryCategory = z.enum([
  "direction",
  "method",
  "dislike",
  "venue",
  "reading_style",
]);
export const memorySource = z.enum([
  "manual",
  "steward_chat",
  "triage_feedback",
  "library_rating",
]);
export const memoryInput = z.strictObject({
  category: memoryCategory,
  content: z.string().trim().min(1).max(300),
});
export const researchMemory = memoryInput.extend({
  id: z.string(),
  revision: z.int().positive().optional(),
  source: memorySource,
  sourceDetail: z.string().nullish(),
  enabled: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export const memorySuggestion = memoryInput.extend({
  id: z.string(),
  reason: z.string().max(200),
  scope: z.enum(["subtopic", "direction", "method", "venue"]).optional(),
  parentDirection: z.string().trim().max(120).optional(),
  sampleCount: z.int().positive().optional(),
});
export type ResearchMemory = z.infer<typeof researchMemory>;
export type MemorySuggestion = z.infer<typeof memorySuggestion>;
