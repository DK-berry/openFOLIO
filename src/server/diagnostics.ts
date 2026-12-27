import {
  diagnosticEntry,
  diagnosticEvent,
  diagnosticsCapacity,
  diagnosticUpperBoundsMs,
  type DiagnosticsV1,
} from "@/shared/diagnostics-v1";

// One ephemeral ring shared by boot.cjs and independently bundled handlers.
// Never accept context objects, arbitrary strings, identifiers or Error values.
const engine = globalThis as typeof globalThis & { openfolioDiagnostics?: unknown[] };

export function recordDiagnostic(
  event: DiagnosticsV1["events"][number]["event"],
  durationMs: number,
) {
  if (!Number.isFinite(durationMs) || durationMs < 0 || !diagnosticEvent.safeParse(event).success)
    return;
  const events = (engine.openfolioDiagnostics ??= []);
  const index = diagnosticUpperBoundsMs.findIndex((limit) => durationMs <= limit);
  events.push({ event, bucket: index < 0 ? diagnosticUpperBoundsMs.length : index });
  if (events.length > diagnosticsCapacity)
    events.splice(0, events.length - diagnosticsCapacity);
}

export function diagnosticSnapshot(): DiagnosticsV1 {
  const events: DiagnosticsV1["events"] = [];
  // Re-validate the native boundary, dropping the entire entry on any extra key.
  for (const raw of engine.openfolioDiagnostics?.slice(-diagnosticsCapacity) ?? []) {
    const parsed = diagnosticEntry.safeParse(raw);
    if (parsed.success) events.push(parsed.data);
  }
  return { version: 1, events };
}
