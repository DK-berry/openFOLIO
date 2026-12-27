import { z } from "zod";

const bytes = z.int().nonnegative();
const totals = { databaseBytes: bytes, attachmentBytes: bytes, logicalBytes: bytes };
const library = z.strictObject({
  kind: z.enum(["base", "restored", "candidate", "unpublished"]),
  protectReason: z.enum(["active", "fallback", "rollback_chain", "pending", "retained"]),
  ...totals,
});
const generation = z.strictObject({
  generation: z.string().regex(/^v0\.\d+$/),
  libraries: z.array(library),
  ...totals,
});

// Logical lengths of SQLite (including sidecars) and attachment files only.
// A clone's logical size is not a measure of reclaimable disk space.
export const storageLedgerV1 = z.strictObject({
  version: z.literal(1),
  managed: z.boolean(),
  generations: z.array(generation),
  ...totals,
});
export type StorageLedgerV1 = z.infer<typeof storageLedgerV1>;
