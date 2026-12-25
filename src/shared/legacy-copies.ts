import { z } from "zod";
export const legacyCopyItemSchema = z.object({
  id: z
    .string()
    .regex(/^(?:restored-|\.imports\/)[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/),
  kind: z.enum(["restored_copy", "staged_candidate", "rolled_back"]),
  createdAt: z.iso.datetime().nullable(),
  sizeBytes: z.int().nonnegative(),
  paperCount: z.int().nonnegative().optional(),
  protected: z.boolean(),
  protectReason: z.enum(["active", "rollback_chain", "in_progress"]).optional(),
});
export const legacyCopiesResponseSchema = z.object({
  activeLibrary: z.string(),
  reclaimableBytes: z.int().nonnegative(),
  copies: z.array(legacyCopyItemSchema),
});
export const legacyCleanupInput = z.strictObject({
  ids: z.array(legacyCopyItemSchema.shape.id).min(1).max(50),
  confirm: z.literal(true),
});
export const legacyCleanupResponse = z.object({
  ok: z.literal(true),
  deletedIds: z.array(z.string()),
  skippedIds: z.array(z.string()),
  freedBytes: z.int().nonnegative(),
});
