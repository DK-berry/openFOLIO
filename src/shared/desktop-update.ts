import { z } from "zod";
export const assetName = z
  .string()
  .regex(
    /^openFOLIO(?:_\d+\.\d+\.\d+_arm64\.dmg|-\d+\.\d+\.\d+-(?:darwin-aarch64\.app\.tar\.gz|windows-x86_64-setup\.exe))$/,
  );
export const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const progress = z.object({
  downloadedBytes: z.int().nonnegative(),
  totalBytes: z.int().nonnegative(),
  percent: z.int().min(0).max(100),
  speedBps: z.number().nonnegative(),
  etaSec: z.number().nonnegative(),
});
export const verified = z.object({
  fileName: assetName,
  sha256: digest,
  installToken: digest,
});
export const updateEvent = z.discriminatedUnion("type", [
  progress.extend({ type: z.literal("progress") }),
  verified.extend({ type: z.literal("verified") }),
  z.object({ type: z.literal("stage"), stage: z.literal("verifying") }),
  z.object({ type: z.literal("error"), reason: z.string() }),
]);

export const updateInfo = z.object({
  available: z.boolean(),
  nextGeneration: z.boolean().optional(),
  current: z.string(),
  latest: z.string(),
  releaseUrl: z
    .string()
    .regex(
      /^https:\/\/github\.com\/DK-berry\/openFOLIO\/releases\/(?:latest|tag\/v\d+\.\d+\.\d+)$/,
    )
    .optional(),
  publishedAt: z.iso.datetime({ offset: true }).nullish(),
  runId: digest.optional(),
  notesZh: z.string().optional(),
  notesEn: z.string().optional(),
  asset: z
    .object({ name: assetName, size: z.int().nonnegative().optional() })
    .optional(),
  metadataSource: z.enum(["github_api", "direct_fallback"]).optional(),
  fallbackReason: z.enum(["rate_limited", "api_unavailable"]).optional(),
  channel: z.enum(["signed", "community"]).optional(),
});
