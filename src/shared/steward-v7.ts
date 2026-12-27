import { z } from "zod";
import { directionReview } from "./steward-directions";
import {
  chatTurn,
  chatHistory,
  turnMetadata,
  toolTraceItemSchema,
} from "@/components/steward/chat-contract";
export const planStepSchema = z.strictObject({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(120),
  status: z.enum(["pending", "in_progress", "done", "skipped", "failed"]),
  detail: z.string().max(240).optional(),
  awaitingApproval: z.boolean().optional(),
  elapsedMs: z.number().int().nonnegative().optional(),
});

export const toolDisplayItemSchema = z.strictObject({
  title: z.string().max(300),
  subtitle: z.string().max(200).optional(),
  paperId: z.string().max(128).optional(),
  href: z.httpUrl().max(4096).optional(),
});

export const artifactKindSchema = z.enum([
  "comparison_matrix",
  "literature_brief",
  "gap_analysis",
  "submission_advice",
  "weekly_digest",
]);

export const researchArtifactSchema = z.strictObject({
  id: z.string().min(1).max(128),
  kind: artifactKindSchema,
  title: z.string().min(1).max(200),
  summary: z.string().max(400),
  markdown: z.string().max(120_000),
  paperIds: z.array(z.string()).default([]),
  createdAt: z.iso.datetime(),
  pinned: z.boolean().default(false),
});

export const toolActivityItem = toolTraceItemSchema.extend({
  callId: z.string().optional(),
  elapsedMs: z.int().nonnegative().optional(),
  filterSummaryZh: z.string().max(240).optional(),
  displayItems: z.array(toolDisplayItemSchema).max(20).optional(),
});
export const chatTurnV7 = chatTurn.extend({
  directionReviews: z.array(directionReview).optional(),
  steps: z.array(planStepSchema).max(10).optional(),
  artifactIds: z.array(z.string()).optional(),
  toolActivities: z.array(toolActivityItem).optional(),
});
export const chatHistoryV7 = chatHistory.extend({
  recoveredDirections: z.array(z.object({ messageId: z.uuid(), review: directionReview })).optional(),
  turns: z.array(z.object({ runId: z.uuid(), turnId: z.string(), turn: chatTurnV7 })),
});
export const chatEventV7 = z.discriminatedUnion("type", [
  // 既有事件保留
  z.object({ type: z.literal("meta"), turnId: z.string(), modelInfo: turnMetadata }),
  z.object({
    type: z.literal("tool_start"),
    callId: z.string().optional(),
    tool: z.string(),
    labelZh: z.string(),
    intentSummaryZh: z.string().optional(),
  }),
  z.object({
    type: z.literal("tool_done"),
    callId: z.string().optional(),
    tool: z.string(),
    labelZh: z.string(),
    ok: z.boolean(),
    summary: z.string(),
    elapsedMs: z.number().int().nonnegative().optional(),
    filterSummaryZh: z.string().max(240).optional(),
    displayItems: z.array(toolDisplayItemSchema).max(20).optional(),
  }),
  z.object({
    type: z.literal("delta"),
    text: z.string(),
    reset: z.boolean().optional(),
  }),
  // v0.7.0 新增事件
  z.object({ type: z.literal("plan_update"), steps: z.array(planStepSchema).max(10) }),
  z.object({ type: z.literal("artifact"), artifact: researchArtifactSchema }),
  z.object({
    type: z.literal("memory_suggestion"),
    suggestion: z.strictObject({
      id: z.string(),
      category: z.enum(["direction", "method", "dislike", "venue", "reading_style"]),
      content: z.string().max(300),
      reason: z.string().max(200),
    }),
  }),
  z.object({ type: z.literal("done"), turn: chatTurnV7 }),
  z.object({
    type: z.literal("error"),
    reason: z.string(),
    turn: chatTurnV7.optional(),
  }),
]);

export type PlanStep = z.infer<typeof planStepSchema>;
export type ResearchArtifact = z.infer<typeof researchArtifactSchema>;
export type ChatEventV7 = z.infer<typeof chatEventV7>;
export type ChatTurnV7 = z.infer<typeof chatTurnV7>;
export type ToolActivityItem = z.infer<typeof toolActivityItem>;
