import { createHash, randomInt } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { capabilityLifetimeMs, modelCapabilities, type ModelCapabilities } from "@/shared/model-capabilities";
import type { ModelEndpointRef } from "@/shared/model-routing";
import { clearAccountCache, inspectAccount, knownSignedOut, locate } from "../desktop/accounts";
import { selectionFor, type Account } from "../desktop/runtime";
import { UnsupportedImageInput } from "../desktop/antigravity-image";
import { InvalidInput } from "../http";
import { getModelsDataDir } from "./models";
import { AiUpstreamError, chatJson, resolveAiConfig, type ResolvedAiConfig } from "./provider";
import { probeImage } from "./probe-image";

const history = z.record(z.string(), modelCapabilities);
const file = () => join(getModelsDataDir(), "model-checks.json");
const running = new Set<string>();

function loadChecks(): Record<string, ModelCapabilities> {
  try {
    return history.parse(JSON.parse(readFileSync(file(), "utf8")));
  } catch {
    return {};
  }
}

function writeChecks(checks: Record<string, ModelCapabilities>) {
  mkdirSync(getModelsDataDir(), { recursive: true });
  const path = file();
  writeFileSync(path + ".tmp", JSON.stringify(checks), { mode: 0o600 });
  renameSync(path + ".tmp", path);
}

function storeCheck(key: string, result: ModelCapabilities) {
  const entries = Object.entries(loadChecks()).filter(([id]) => id !== key).slice(-31);
  writeChecks({ ...Object.fromEntries(entries), [key]: result });
}

// The CLI owns its credentials. Starting sign-in can change the account without
// changing the executable; do not carry checks or in-flight samples across it.
// Next route bundles in the same local engine must see the same cancellation.
const engine = globalThis as typeof globalThis & { cliCheckSessions?: Map<string, AbortController> };
const cliSessions = engine.cliCheckSessions ??= new Map<string, AbortController>();

export function resetCliChecks(channel: Account) {
  cliSessions.get(channel)?.abort();
  cliSessions.delete(channel);
  const entries = Object.entries(loadChecks());
  const kept = entries.filter(([, result]) => result.channel !== channel);
  if (kept.length !== entries.length) writeChecks(Object.fromEntries(kept));
}

function cli(config: ResolvedAiConfig) {
  const mode = config.selection?.mode;
  return mode && mode !== "api" && mode !== "ollama" ? mode : undefined;
}

// Scope a check to the actual destination and settings. Never store provider
// output, sample data, secrets, endpoint URLs or installation paths.
export function capabilityIdentity(config: ResolvedAiConfig) {
  const mode = cli(config);
  const path = mode && locate(mode);
  const stamp = path ? statSync(path, { throwIfNoEntry: false })?.mtimeMs : undefined;
  return createHash("sha256").update(JSON.stringify([
    config.provider, config.model, config.baseUrl, config.effort, config.apiKey, path, stamp, mode === "agy" ? "acp-image" : undefined,
  ])).digest("hex");
}

function unknown(ref: ModelEndpointRef, reason?: ModelCapabilities["reason"]): ModelCapabilities {
  return { channel: ref.channel, model: ref.model, text: "unknown", image: "unknown", request: "untested", reason };
}

export function capabilitiesFor(config: ResolvedAiConfig): ModelCapabilities {
  const mode = cli(config);
  const ref: ModelEndpointRef = {
    channel: mode ?? (config.provider === "ollama" ? "ollama" : `${config.provider}_api`),
    model: config.model,
  };
  if (process.env.FOLIO_DISABLE_LLM === "1") return unknown(ref, "offline");
  if (mode && !locate(mode)) return unknown(ref, "missing");
  if (mode && knownSignedOut(mode)) return unknown(ref, "login");
  if (!config.apiKey && !config.selection && config.provider !== "ollama") return unknown(ref, "credentials");
  const last = loadChecks()[capabilityIdentity(config)];
  if (!last?.checkedAt) return unknown(ref);
  const age = Date.now() - Date.parse(last.checkedAt);
  if (age < 0 || age >= capabilityLifetimeMs) return unknown(ref, "expired");
  return last;
}

export function routeCapabilities(ref: ModelEndpointRef, role: "reader" | "scorer") {
  if (process.env.FOLIO_DISABLE_LLM === "1") return unknown(ref, "offline");
  try {
    // Include the queried effort so a late response for a previous assignment
    // cannot certify another effort of the same tool in the UI.
    const evidence = capabilitiesFor(resolveAiConfig({ ...ref, role }));
    return { ...evidence, effort: ref.effort };
  } catch {
    return unknown(ref, "missing");
  }
}

function failure(error: unknown, timedOut: boolean, desktop: boolean): ModelCapabilities["reason"] {
  if (timedOut || (error instanceof Error && error.name === "TimeoutError")) return "timeout";
  if (error instanceof UnsupportedImageInput) return "imageUnsupported";
  if (error instanceof AiUpstreamError) {
    if (error.rejectedImage) return "imageUnsupported";
    if ([401, 403].includes(error.status)) return "auth";
    if ([408, 504].includes(error.status)) return "timeout";
    if (error.status === 429) return "rate";
    return "request";
  }
  return desktop ? "cli" : "unreachable";
}

async function measure(config: ResolvedAiConfig, result: ModelCapabilities, signal: AbortSignal, current: () => boolean) {
  const mode = cli(config);
  const system = "This is a capability check. Return only the requested JSON object. Do not use tools.";
  const options = { resolved: config, system, schema: z.unknown(), signal, maxTokens: 128, timeoutMs: 30_000 };
  const code = "OF" + randomInt(100000, 1000000);
  const text = await chatJson({ ...options, prompt: `Return this exact JSON object: {"code":"${code}"}` });
  result.request = "succeeded";
  if (!z.strictObject({ code: z.literal(code) }).safeParse(text.data).success) {
    result.reason = "textMismatch";
    return;
  }
  result.text = "verified";
  signal.throwIfAborted();
  if (!current()) {
    result.reason = "changed";
    return;
  }
  if (mode && mode !== "codex" && mode !== "agy") {
    result.image = "unsupported";
    result.reason = "adapter";
    return;
  }
  const { bytes, colors } = probeImage();
  const image = await chatJson({
    ...options,
    image: { mimeType: "image/png", bytes },
    prompt: "Read all six squares from left to right. Colors may repeat. Return JSON with one key colors, an array of six lowercase strings chosen from red, green, blue, yellow, black, white. Ignore the gray gaps.",
  });
  const answer = z.strictObject({ colors: z.array(z.string()).length(colors.length) }).safeParse(image.data);
  if (answer.success && colors.every((color, i) => color === answer.data.colors[i])) {
    result.image = "verified";
  } else {
    result.reason = "imageMismatch";
  }
}

export async function checkCapabilities(
  ref: ModelEndpointRef,
  signal: AbortSignal,
  matchesPreview?: (config?: ResolvedAiConfig) => boolean,
) {
  signal.throwIfAborted();
  // Reject a stale or mismatched selection before inspecting even a local CLI.
  if (matchesPreview && !matchesPreview()) return unknown(ref, "changed");
  const choice = selectionFor(ref);
  if (process.env.FOLIO_DISABLE_LLM === "1") return unknown(ref, "offline");
  if (choice.mode !== "api" && choice.mode !== "ollama") {
    if (!globalThis.openfolio) return unknown(ref, "missing");
    if (choice.mode === "codex") clearAccountCache(choice.mode);
    const account = inspectAccount(choice.mode);
    if (!account.installed) return unknown(ref, "missing");
    if (account.authorized === false) return unknown(ref, "login");
    const session = cliSessions.get(choice.mode) ?? new AbortController();
    cliSessions.set(choice.mode, session);
    signal = AbortSignal.any([signal, session.signal]);
  }
  const config = resolveAiConfig({ ...ref, role: "reader" });
  if (!config.apiKey && !config.selection) return unknown(ref, "credentials");
  const key = capabilityIdentity(config);
  const current = () => key === capabilityIdentity(resolveAiConfig({ ...ref, role: "reader" })) &&
    (!matchesPreview || matchesPreview(config));
  signal.throwIfAborted();
  if (!current()) return unknown(ref, "changed");
  if (running.has(key)) throw new InvalidInput("检测正在进行", undefined, 409);
  running.add(key);
  const result = unknown({ ...ref, model: config.model });
  const timeout = AbortSignal.timeout(45_000);
  try {
    try {
      await measure(config, result, AbortSignal.any([signal, timeout]), current);
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof z.ZodError) {
        result.request = "succeeded";
        result.reason = result.text === "verified" ? "imageMismatch" : "textMismatch";
      } else {
        if (result.request === "untested") result.request = "failed";
        result.reason = failure(error, timeout.aborted, Boolean(cli(config)));
        if (result.reason === "imageUnsupported") result.image = "unsupported";
      }
    }
    signal.throwIfAborted();
    if (result.reason === "changed" || !current()) return unknown(ref, "changed");
    result.checkedAt = new Date().toISOString();
    storeCheck(key, result);
    return result;
  } finally {
    running.delete(key);
  }
}
