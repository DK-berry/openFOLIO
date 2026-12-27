import { z } from "zod";
import { researchTask } from "@/shared/research-tasks";

export const deadlineReminderSchema = z.object({
  id: z.string(),
  editionId: z.string(),
  nodeKind: z.string(),
  title: z.string(),
  dateIso: z.string(),
  submitted: z.boolean(),
});

export const tasksPayloadSchema = z.object({
  tasks: z.array(researchTask),
  upcomingDeadlines: z.array(deadlineReminderSchema),
});

export type DeadlineReminder = z.infer<typeof deadlineReminderSchema>;

export const automationItemSchema = z.object({
  id: z.string(),
  kind: z.string(),
  enabled: z.boolean(),
  times: z.array(z.string()),
  weekday: z.number().optional(),
  condition: z.record(z.string(), z.unknown()).nullable().optional(),
  scheduleText: z.string(),
  lastRunAt: z.string().nullable(),
  lastStatus: z.string().optional(),
  lastSummary: z.string().nullable(),
  running: z.boolean(),
});

export const automationsListSchema = z.object({
  items: z.array(automationItemSchema),
});

export type AutomationItem = z.infer<typeof automationItemSchema>;
