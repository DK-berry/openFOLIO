import { z } from "zod";
export const modelChannelId = z.enum([
  "agy",
  "codex",
  "gemini",
  "claude",
  "ollama",
  "deepseek_api",
  "gemini_api",
  "openai_api",
]);

export const modelEndpointRef = z.strictObject({
  channel: modelChannelId,
  model: z.string().trim().max(120).default(""),
  effort: z.enum(["low", "medium", "high"]).optional(),
});

export const modelRoutingConfig = z.strictObject({
  version: z.literal(2),
  unified: z.boolean().default(false),
  fast: modelEndpointRef,
  deep: modelEndpointRef,
});

export type ModelEndpointRef = z.infer<typeof modelEndpointRef>;
export type ModelRoutingConfig = z.infer<typeof modelRoutingConfig>;
export const fastRoles = [
  "scorer",
  "triage",
  "recommend",
  "news",
  "translate",
] as const;
export type ModelRole =
  | (typeof fastRoles)[number]
  | "reader"
  | "steward"
  | "chat"
  | "synthesis"
  | "matrix"
  | "weekly_digest";
export function tier(role: ModelRole) {
  return fastRoles.some((r) => r === role) ? "fast" : "deep";
}
