import { z } from "zod";
import {
  diagnosticEvent,
  diagnosticsCapacity,
  diagnosticUpperBoundsMs,
  type DiagnosticsV1,
} from "./diagnostics-v1";

export const diagnosticsPlatform = z.enum(["darwin", "win32", "linux", "other"]);
export const diagnosticsArch = z.enum(["arm64", "x64", "ia32", "arm", "other"]);
export const diagnosticsSyncModuleId = z.enum([
  "patrol",
  "news",
  "serendipity",
  "deadlines",
  "backup",
  "downloads",
]);
export const diagnosticsSyncStage = z.enum([
  "index",
  "primary",
  "fallback",
  "fetch",
  "parse",
  "score",
  "import",
  "schedule",
  "network",
  "backup",
  "watch",
  "other",
]);

const eventSummary = z.strictObject({
  count: z.int().min(1).max(diagnosticsCapacity),
  maxBucket: z.int().min(0).max(diagnosticUpperBoundsMs.length),
});

export const redactedDiagnosticsReportV1 = z.strictObject({
  schemaVersion: z.literal(1),
  appVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/),
  build: z.string().regex(/^(?:dev|[a-f0-9]{1,12})$/i),
  runtimeMode: z.enum(["desktop", "web"]),
  os: z.strictObject({
    platform: diagnosticsPlatform,
    arch: diagnosticsArch,
    release: z.string().regex(/^(?:unknown|\d+(?:\.\d+){0,3})$/),
  }),
  nodeVersion: z.string().regex(/^(?:unknown|\d+\.\d+\.\d+)$/),
  locale: z.enum(["zh-CN", "en-US"]),
  proxyMode: z.enum(["direct", "system", "manual"]),
  engine: z.strictObject({
    database: z.enum(["ok", "unavailable"]),
    totalEvents: z.int().min(0).max(diagnosticsCapacity),
    eventCounts: z.partialRecord(diagnosticEvent, eventSummary),
  }),
  aiSetup: z.strictObject({
    mode: z.enum(["none", "api", "ollama", "cli"]),
    installedCliCount: z.int().min(0).max(16),
  }),
  syncHealth: z.strictObject({
    overall: z.enum(["healthy", "degraded", "error", "unavailable"]),
    modules: z
      .array(
        z.strictObject({
          id: diagnosticsSyncModuleId,
          status: z.enum(["healthy", "degraded", "error", "idle"]),
          enabled: z.boolean(),
          issueCount: z.int().min(0).max(5),
          issueStages: z.array(diagnosticsSyncStage).max(5),
        }),
      )
      .max(6),
  }),
  errorSummary: z.array(z.string().regex(/^[a-z0-9:_-]{3,64}$/)).max(20),
});

export type RedactedDiagnosticsReportV1 = z.infer<
  typeof redactedDiagnosticsReportV1
>;

const REDACTION_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // Provider API keys & personal access tokens
  [
    /(?<![A-Za-z0-9_-])(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})/g,
    "[REDACTED_KEY]",
  ],
  // Bearer headers & explicit secret assignments
  [/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, "Bearer [REDACTED_TOKEN]"],
  [
    /\b(api[_-]?key|token|secret|password|authorization|cookie|openfolio_session_token)\s*([:=])\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi,
    "$1$2[REDACTED]",
  ],
  // Connector pairing codes (<port>.<64-hex>) or standalone 64-hex session secrets
  [/\b\d{2,5}\.[a-f0-9]{32,64}\b/gi, "[REDACTED_PAIR_CODE]"],
  [/\b[a-f0-9]{64}\b/gi, "[REDACTED_HEX_SECRET]"],
  // URL embedded credentials
  [/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED_CRED]@"],
  // Email addresses
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]"],
  // Windows user paths (backslash or forward slash, including quoted paths with spaces)
  [
    /[A-Za-z]:\\Users\\[^\\\r\n"']+((?:\\[^\\\r\n"']*)*)/gi,
    "<USER_HOME_WIN>",
  ],
  [
    /[A-Za-z]:\/Users\/[^/\r\n"']+((?:\/[^/\r\n"']*)*)/gi,
    "<USER_HOME_WIN>",
  ],
  // macOS & Linux user home paths
  [/\/Users\/[^/\s"'`]+(?:\/[^\s"'`]*)*/g, "<USER_HOME>"],
  [/\/home\/[^/\s"'`]+(?:\/[^\s"'`]*)*/g, "<USER_HOME>"],
  [/file:\/\/[^\s"'`]+/gi, "<REDACTED_FILE_URI>"],
];

/**
 * Defense-in-depth sanitizer for any diagnostic text before it leaves the app.
 * Strips API keys, tokens, pairing codes, user paths (macOS/Linux/Windows),
 * emails, URL credentials, and any explicitly supplied secret literals.
 */
export function redactDiagnosticText(
  input: string,
  extraSecrets?: readonly string[],
): string {
  let out = input;
  if (extraSecrets) {
    const ordered = [...new Set(extraSecrets.filter((s) => s.length >= 6))].sort(
      (a, b) => b.length - a.length,
    );
    for (const secret of ordered) {
      if (out.includes(secret)) {
        out = out.split(secret).join("[REDACTED]");
      }
    }
  }
  for (const [pattern, replacement] of REDACTION_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function summarizeDiagnosticEvents(
  snapshot: DiagnosticsV1,
): RedactedDiagnosticsReportV1["engine"]["eventCounts"] {
  const counts: RedactedDiagnosticsReportV1["engine"]["eventCounts"] = {};
  for (const entry of snapshot.events) {
    const prev = counts[entry.event];
    if (prev) {
      prev.count += 1;
      if (entry.bucket > prev.maxBucket) prev.maxBucket = entry.bucket;
    } else {
      counts[entry.event] = { count: 1, maxBucket: entry.bucket };
    }
  }
  return counts;
}

export function normalizePlatform(
  raw: string,
): RedactedDiagnosticsReportV1["os"]["platform"] {
  if (raw === "darwin" || raw === "win32" || raw === "linux") return raw;
  return "other";
}

export function normalizeArch(
  raw: string,
): RedactedDiagnosticsReportV1["os"]["arch"] {
  if (raw === "arm64" || raw === "x64" || raw === "ia32" || raw === "arm")
    return raw;
  return "other";
}

export function normalizeOsRelease(raw: string): string {
  const match = /^\d+(?:\.\d+){0,3}/.exec(raw.trim());
  return match ? match[0] : "unknown";
}

export function normalizeSyncStage(
  raw: string,
): z.infer<typeof diagnosticsSyncStage> {
  const parsed = diagnosticsSyncStage.safeParse(raw);
  return parsed.success ? parsed.data : "other";
}

export function formatRedactedDiagnosticsReport(
  report: RedactedDiagnosticsReportV1,
): string {
  const validated = redactedDiagnosticsReportV1.parse(report);
  const lines: string[] = [
    "openFOLIO Redacted Diagnostics (v1)",
    "---",
    `App: ${validated.appVersion} (${validated.build}) · Mode: ${validated.runtimeMode}`,
    `OS: ${validated.os.platform}/${validated.os.arch} (release ${validated.os.release}) · Node: ${validated.nodeVersion}`,
    `Locale: ${validated.locale} · Proxy: ${validated.proxyMode}`,
    `Engine DB: ${validated.engine.database} · Events recorded: ${validated.engine.totalEvents}`,
    `AI Setup: ${validated.aiSetup.mode} (detected CLIs: ${validated.aiSetup.installedCliCount})`,
    `Sync Health: ${validated.syncHealth.overall}`,
  ];

  const moduleLines = validated.syncHealth.modules.map((mod) => {
    const stages = mod.issueStages.length
      ? ` [${mod.issueStages.join(",")}]`
      : "";
    return `  - ${mod.id}: ${mod.status}${mod.enabled ? "" : " (disabled)"}${mod.issueCount ? `, issues=${mod.issueCount}${stages}` : ""}`;
  });
  if (moduleLines.length) {
    lines.push("Modules:");
    lines.push(...moduleLines);
  }

  const eventEntries = Object.entries(validated.engine.eventCounts).filter(
    (entry): entry is [string, { count: number; maxBucket: number }] =>
      Boolean(entry[1]),
  );
  if (eventEntries.length) {
    lines.push("Runtime Events (bucket 0<=10ms .. 6>30s):");
    for (const [name, stat] of eventEntries) {
      lines.push(`  - ${name}: count=${stat.count}, maxBucket=${stat.maxBucket}`);
    }
  }

  lines.push(
    `Error Summary: ${validated.errorSummary.length ? validated.errorSummary.join(", ") : "none"}`,
  );
  lines.push(
    "Privacy: No API keys, local paths, usernames, paper titles, or notes included.",
  );

  return redactDiagnosticText(lines.join("\n"));
}
