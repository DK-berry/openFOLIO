import { uiActionSchema } from "@/shared/v6";
import { z } from "zod";
import {
  aiModelConfigItem,
  aiModelProviderId,
  aiModelsResponse,
  stewardMessage,
} from "@/shared";

// The models API also accepts local OpenAI-compatible endpoints.
export const stewardModelsResponse = aiModelsResponse.extend({
  providers: z.array(
    aiModelConfigItem.extend({
      baseUrl: z.url({ protocol: /^https?$/ }).max(4096),
    }),
  ),
});

export const modelIdMaxLength = 120;
export const modelId = z.string().trim().min(1).max(modelIdMaxLength)
  .regex(/^[a-z0-9][a-z0-9._:/@+~-]*$/i, "模型 ID 仅支持字母、数字和 . _ : / @ + ~ -");
export const deepSeekFlash = "deepseek-flash";
export const modelsDiscoveryResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  models: stewardModelsResponse,
});

export const providerDisplayNames = {
  deepseek: "DeepSeek",
  openai: "OpenAI GPT",
  gemini: "Google Gemini",
} as const;

export const paperContext = z.strictObject({
  id: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(4096),
  venue: z.string().trim().max(256).nullish(),
  year: z
    .union([
      z.number().int().min(1000).max(9999),
      z.string().trim().min(1).max(16),
    ])
    .nullish(),
  abstract: z.string().trim().max(12_000).nullish(),
  aiTldr: z.string().trim().max(2000).nullish(),
  aiTransferNote: z.string().trim().max(2000).nullish(),
  externalUrl: z.httpUrl().max(4096).nullish(),
});

export const modelInfoSchema = z.object({
  provider: aiModelProviderId.or(z.literal("ollama")),
  model: z.string(),
  label: z.string(),
  mode: z.string().optional(),
  providerLabel: z.string().optional(),
  requestedModel: z.string().optional(),
  actualModel: z.string().nullable().optional(),
  executionMode: z.enum(["online", "local_fallback", "error"]).optional(),
  errorReason: z.string().nullable().optional(),
});

export const turnMetadata = modelInfoSchema.extend({
  providerLabel: z.string(),
  requestedModel: z.string(),
  actualModel: z.string().nullable(),
  executionMode: z.enum(["online", "local_fallback", "error"]),
  errorReason: z.string().nullable(),
});

export type TurnMetadata = z.infer<typeof turnMetadata>;

const chatMessage = stewardMessage.extend({
  modelInfo: turnMetadata.nullish(),
});

const modelLabels = new Map(
  Object.entries({
    [deepSeekFlash]: "DeepSeek V4.1 Flash (1214)",
    "deepseek-v4.1-flash-1214": "DeepSeek V4.1 Flash (1214)",
    "deepseek-v4-pro": "DeepSeek V4 Pro",
    "deepseek-v4-pro-0813": "DeepSeek V4 Pro",
    "deepseek-chat": "DeepSeek Chat",
    "deepseek-reasoner": "DeepSeek Reasoner",
    "gpt-4o": "GPT-4o",
    "gpt-4.1": "GPT-4.1",
    "gpt-5": "GPT-5",
    "o3-mini": "OpenAI o3-mini",
    "gemini-2.5-pro": "Gemini 2.5 Pro",
    "gemini-2.5-flash": "Gemini 2.5 Flash",
  }),
);

export function modelDisplayName(model: string, fallback = model) {
  return modelLabels.get(model.trim().toLowerCase()) ?? fallback;
}

export const toolTraceItemSchema = z.object({
  tool: z.string(),
  labelZh: z.string(),
  ok: z.boolean(),
  summary: z.string(),
});

export const chatInput = z.strictObject({
  message: z.string().trim().min(1).max(1000),
  paperContext: paperContext.optional(),
  provider: aiModelProviderId.optional(),
  model: modelId.optional(),
  turnId: z.string().trim().min(1).max(128).optional(),
  stream: z.boolean().optional(),
});

export const chatHistory = z.strictObject({
  messages: z.array(chatMessage),
  llmConfigured: z.boolean(),
});

export const chatTurn = z.strictObject({
  viewLink: z
    .object({ label: z.string(), path: z.literal("/settings#models") })
    .optional(),
  userMessage: chatMessage,
  assistantMessage: chatMessage,
  toolCalls: z.array(chatMessage),
  mutated: z.boolean(),
  uiActions: z.array(uiActionSchema).optional(),
  mutatedResources: z.array(z.string()).optional(),
  modelInfo: modelInfoSchema.optional(),
  toolTrace: z.array(toolTraceItemSchema).optional(),
});

export const persistedChatTurn = chatTurn.extend({
  modelInfo: turnMetadata,
  uiActions: z.array(uiActionSchema),
  mutatedResources: z.array(z.string()),
  toolTrace: z.array(toolTraceItemSchema),
});

export type PersistedChatTurn = z.infer<typeof persistedChatTurn>;

export const chatEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("meta"),
    turnId: z.string(),
    modelInfo: turnMetadata,
  }),
  z.object({
    type: z.literal("tool_start"),
    tool: z.string(),
    labelZh: z.string(),
  }),
  z.object({ type: z.literal("tool_done"), ...toolTraceItemSchema.shape }),
  z.object({
    type: z.literal("delta"),
    text: z.string(),
    reset: z.boolean().optional(),
  }),
  z.object({ type: z.literal("done"), turn: chatTurn }),
  z.object({
    type: z.literal("error"),
    reason: z.string(),
    turn: chatTurn.optional(),
  }),
]);
export type ChatEvent = z.infer<typeof chatEvent>;

export const clearedChat = z.strictObject({ ok: z.literal(true) });

const actionPaper = z.object({
  title: z.string(),
  externalUrl: z.httpUrl().optional(),
});

export const chatAction = z.object({
  ok: z.boolean(),
  data: z
    .object({
      enabled: z.array(z.string()).optional(),
      paused: z.array(z.string()).optional(),
      failedVenueAbbrs: z.array(z.string()).optional(),
      examples: z.array(actionPaper).optional(),
      items: z.array(actionPaper).optional(),
    })
    .nullable()
    .catch(null),
});

export type PaperContext = z.infer<typeof paperContext>;
export type ModelInfo = z.infer<typeof modelInfoSchema>;
export type ToolTraceItem = z.infer<typeof toolTraceItemSchema>;
export type ChatTurn = z.infer<typeof chatTurn>;
