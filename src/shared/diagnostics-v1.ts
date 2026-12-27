import { z } from "zod";

// The shell also emits these duration buckets before Next has loaded. Bucket 6
// is the overflow bucket. Neither exact timings nor a wall clock leave memory.
export const diagnosticUpperBoundsMs = [10, 50, 250, 1000, 5000, 30000] as const;
export const diagnosticsCapacity = 256;
export const diagnosticEvent = z.enum([
  "native-spawn",
  "native-healthy",
  "native-ready",
  "background-failure",
  "drain-complete",
  "pdf-timeout",
  "database-busy",
  "api-failure",
]);
export const diagnosticEntry = z.strictObject({
  event: diagnosticEvent,
  bucket: z.int().min(0).max(diagnosticUpperBoundsMs.length),
});
export const diagnosticsV1 = z.strictObject({
  version: z.literal(1),
  events: z.array(diagnosticEntry).max(diagnosticsCapacity),
});
export type DiagnosticsV1 = z.infer<typeof diagnosticsV1>;
