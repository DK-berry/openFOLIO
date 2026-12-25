import { z } from "zod";
import { patrolTime } from "./v4";
export const taskInput = z.strictObject({
  kind: z.enum(["reading", "custom"]),
  title: z.string().trim().min(1).max(300),
  radarItemId: z.string().trim().min(1).max(128).nullish(),
  sourceUrl: z
    .httpUrl()
    .max(4096)
    .refine((value) => !new URL(value).username && !new URL(value).password)
    .nullish(),
  paperId: z.string().trim().min(1).max(128).nullish(),
  dueDate: z.iso.date().nullish(),
  note: z.string().trim().max(4000).nullish(),
});
export const taskPatch = taskInput
  .pick({ title: true, dueDate: true, note: true })
  .partial()
  .extend({
    status: z.enum(["open", "done"]).optional(),
    completed: z.boolean().optional(),
    syncReadStatus: z.boolean().optional(),
  })
  .refine((v) => v.status === undefined || v.completed === undefined);
export const researchTask = taskInput.extend({
  id: z.string(),
  status: z.enum(["open", "done"]),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});
export type ResearchTask = z.infer<typeof researchTask>;
export const schedule = z.strictObject({
  times: z.array(patrolTime).min(1).max(6),
  weekday: z.int().min(0).max(6).optional(),
});
export const rulePatch = schedule
  .partial()
  .extend({
    enabled: z.boolean().optional(),
    slots: z.array(patrolTime).min(1).max(8).optional(),
  })
  .refine((v) => !!Object.keys(v).length && !(v.times && v.slots));
export const observationTemplate = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("scholar_publication"),
    scholarId: z.string().min(1).max(128).optional(),
  }),
  z.strictObject({
    kind: z.literal("direction_score"),
    directionId: z.string().min(1).max(128),
    minScore: z.int().min(0).max(100).default(85),
  }),
]);
export const customRule = z.strictObject({
  condition: observationTemplate,
  enabled: z.boolean().default(false),
  schedule: schedule.default({ times: ["09:00"] }),
});
