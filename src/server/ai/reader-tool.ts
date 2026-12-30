import { createHash, createHmac, randomBytes } from "node:crypto";
import type { RegionRecipient } from "@/shared/reader-regions";
import type { ModelEndpointRef } from "@/shared/model-routing";
import { capabilitiesFor, capabilityIdentity } from "./capabilities";
import { resolveAiConfig, type ResolvedAiConfig } from "./provider";
import { routing } from "./routing";

// Different route bundles share this process, but the credential-scoped
// cache key must never become a reusable client identifier.
const engine = globalThis as typeof globalThis & { readerKey?: Buffer };
const key = engine.readerKey ??= randomBytes(32);

export function readerModel() {
  if (process.env.FOLIO_DISABLE_LLM === "1") return;
  try {
    return resolveAiConfig({ role: "reader" });
  } catch {
    // Local reading remains available without a working adapter.
  }
}

function target(config: ResolvedAiConfig, ref: ModelEndpointRef) {
  return createHmac("sha256", key)
    .update(JSON.stringify([ref.channel, ref.model, ref.effort, capabilityIdentity(config)]))
    .digest("hex");
}

export function recipient(config = readerModel()): RegionRecipient | null {
  if (!config) return null;
  const endpoint = routing().deep;
  const { channel, model, image, text, checkedAt, reason } = capabilitiesFor(config);
  const destination = target(config, endpoint);
  return {
    endpoint,
    model,
    host: endpoint.channel.endsWith("_api") ? URL.parse(config.baseUrl)?.host : undefined,
    label: channel === model ? model : channel + " · " + model,
    image, text, checkedAt, reason,
    target: destination,
    // A sample changes the evidence, so the user must confirm a new ID.
    id: createHash("sha256").update(JSON.stringify([destination, checkedAt, image, text, reason])).digest("hex"),
  };
}

export function matchesReader(id: string, ref: ModelEndpointRef, config?: ResolvedAiConfig) {
  const actual = readerModel();
  if (!actual) return false;
  const who = recipient(actual);
  return who?.id === id && who.target === target(config ?? actual, ref);
}
