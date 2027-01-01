import { release as osRelease } from "node:os";
import { requestLocale } from "@/i18n/server/request";
import { getModelsPayload } from "@/server/ai/models";
import { existingRepository } from "@/server/db";
import { inspectAccount } from "@/server/desktop/accounts";
import { accounts, proxyState, selected } from "@/server/desktop/runtime";
import { diagnosticSnapshot } from "@/server/diagnostics";
import { collectSyncHealth } from "@/server/sync-health-snapshot";
import {
  normalizeArch,
  normalizeOsRelease,
  normalizePlatform,
  normalizeSyncStage,
  redactedDiagnosticsReportV1,
  summarizeDiagnosticEvents,
  type RedactedDiagnosticsReportV1,
} from "@/shared/diagnostics-report";

const APP_VERSION = "0.19.2-beta.1";

const FAILURE_EVENTS = new Set([
  "background-failure",
  "pdf-timeout",
  "database-busy",
  "api-failure",
]);

function safeBuildId(): string {
  const raw = (process.env.OPENFOLIO_BUILD ?? "dev").trim().slice(0, 7);
  return /^(?:dev|[a-f0-9]{1,12})$/i.test(raw) ? raw : "dev";
}

function safeNodeVersion(): string {
  const match = /^\d+\.\d+\.\d+/.exec(process.versions.node ?? "");
  return match ? match[0] : "unknown";
}

function resolveProxyMode(isDesktop: boolean): "direct" | "system" | "manual" {
  if (!isDesktop) return "direct";
  const proxy = proxyState();
  if (proxy.override === "direct") return "direct";
  if (proxy.override) return "manual";
  if (proxy.effective || proxy.system) return "system";
  return "direct";
}

function resolveAiMode(isDesktop: boolean): "none" | "api" | "ollama" | "cli" {
  try {
    const choice = selected();
    if (choice.mode === "ollama") return "ollama";
    if (isDesktop && choice.mode !== "api") return "cli";
    const models = getModelsPayload();
    if (models.providers.some((p) => p.configured)) return "api";
  } catch {
    // Fall back safely without leaking config details.
  }
  return "none";
}

function checkDatabaseHealth(): "ok" | "unavailable" {
  try {
    const repo = existingRepository();
    if (!repo || !repo.isOpen()) return "unavailable";
    repo.health();
    return "ok";
  } catch {
    return "unavailable";
  }
}

export async function buildServerRedactedDiagnosticsReport(
  request: Request,
): Promise<RedactedDiagnosticsReportV1> {
  const isDesktop = Boolean(globalThis.openfolio);
  const snapshot = diagnosticSnapshot();
  const eventCounts = summarizeDiagnosticEvents(snapshot);
  const database = checkDatabaseHealth();
  const sync = await collectSyncHealth().catch(() => null);

  let installedCliCount = 0;
  if (isDesktop) {
    for (const id of accounts) {
      try {
        if (inspectAccount(id, { skipSubprocess: true }).installed) {
          installedCliCount += 1;
        }
      } catch {
        // Ignore probe failures.
      }
    }
  }

  const modules: RedactedDiagnosticsReportV1["syncHealth"]["modules"] = sync
    ? sync.modules.map((mod) => ({
        id: mod.id,
        status: mod.status,
        enabled: mod.enabled,
        issueCount: Math.min(5, mod.issues.length),
        issueStages: [
          ...new Set(mod.issues.map((item) => normalizeSyncStage(item.stage))),
        ].slice(0, 5),
      }))
    : [];

  const errorSummary: string[] = [];
  if (database !== "ok") {
    errorSummary.push("engine:database:unavailable");
  }
  for (const [event, stat] of Object.entries(eventCounts)) {
    if (!stat || !FAILURE_EVENTS.has(event)) continue;
    errorSummary.push(`engine:${event}:count-${stat.count}:b${stat.maxBucket}`);
  }
  if (!sync) {
    errorSummary.push("sync:unavailable");
  } else {
    for (const mod of modules) {
      if (mod.status === "error" || mod.status === "degraded") {
        const suffix = mod.issueStages[0] ? `:${mod.issueStages[0]}` : "";
        errorSummary.push(`sync:${mod.id}:${mod.status}${suffix}`);
      }
    }
  }

  return redactedDiagnosticsReportV1.parse({
    schemaVersion: 1,
    appVersion: APP_VERSION,
    build: safeBuildId(),
    runtimeMode: isDesktop ? "desktop" : "web",
    os: {
      platform: normalizePlatform(process.platform),
      arch: normalizeArch(process.arch),
      release: normalizeOsRelease(osRelease()),
    },
    nodeVersion: safeNodeVersion(),
    locale: requestLocale(request),
    proxyMode: resolveProxyMode(isDesktop),
    engine: {
      database,
      totalEvents: snapshot.events.length,
      eventCounts,
    },
    aiSetup: {
      mode: resolveAiMode(isDesktop),
      installedCliCount,
    },
    syncHealth: {
      overall: sync ? sync.overall : "unavailable",
      modules,
    },
    errorSummary: errorSummary.slice(0, 20),
  });
}
