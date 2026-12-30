import { z } from "zod";
import { modelChannelId } from "./model-routing";

export const capabilityLifetimeMs = 24 * 60 * 60_000;

const ability = z.enum(["verified", "unknown", "unsupported"]);

export const modelCapabilities = z.object({
  channel: modelChannelId,
  model: z.string(),
  effort: z.enum(["low", "medium", "high"]).optional(),
  text: ability,
  image: ability,
  request: z.enum(["untested", "succeeded", "failed"]),
  checkedAt: z.iso.datetime().optional(),
  reason: z.enum([
    "offline", "credentials", "missing", "login", "auth", "unreachable",
    "timeout", "rate", "request", "textMismatch", "imageMismatch",
    "imageUnsupported", "adapter", "expired", "changed", "cli",
  ]).optional(),
});

export const capabilityRoutes = z.object({
  fast: modelCapabilities,
  deep: modelCapabilities,
  selected: modelCapabilities.optional(),
});

export type ModelCapabilities = z.infer<typeof modelCapabilities>;
