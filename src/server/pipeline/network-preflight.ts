import { getOpenAlexApiKey, getOpenAlexMailto, getOpenAlexUserAgent } from "../connectors/openalex";

export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 3_000;

export type NetworkPreflightResult = {
  ok: boolean;
  endpoint?: string;
  reason?: string;
  latencyMs: number;
};

export type NetworkPreflightProbe = (
  timeoutMs: number,
) => Promise<NetworkPreflightResult>;

let testPreflightProbe: NetworkPreflightProbe | null = null;

export function setNetworkPreflightForTests(
  probe: NetworkPreflightProbe | null,
) {
  testPreflightProbe = probe;
}

function isTestEnv(): boolean {
  return process.env.VITEST === "true" || process.env.NODE_ENV === "test";
}

function buildPreflightTargets(): Array<{
  name: string;
  url: string;
  headers: Record<string, string>;
}> {
  const mailto = getOpenAlexMailto();
  const openAlexUrl = new URL("https://api.openalex.org/works");
  openAlexUrl.searchParams.set("per-page", "1");
  openAlexUrl.searchParams.set("select", "id");
  openAlexUrl.searchParams.set("mailto", mailto);
  const apiKey = getOpenAlexApiKey();
  if (apiKey) openAlexUrl.searchParams.set("api_key", apiKey);

  const crossrefUrl = new URL("https://api.crossref.org/works");
  crossrefUrl.searchParams.set("rows", "0");
  crossrefUrl.searchParams.set("mailto", mailto);

  return [
    {
      name: "api.crossref.org",
      url: crossrefUrl.toString(),
      headers: {
        Accept: "application/json",
        "User-Agent": `Folio/4.0 (mailto:${mailto})`,
      },
    },
    {
      name: "api.openalex.org",
      url: openAlexUrl.toString(),
      headers: {
        Accept: "application/json",
        "User-Agent": getOpenAlexUserAgent(mailto),
      },
    },
  ];
}

async function defaultProbe(
  timeoutMs: number,
): Promise<NetworkPreflightResult> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(timeoutMs),
  ]);
  const targets = buildPreflightTargets();
  try {
    const endpoint = await Promise.any(
      targets.map(async (target) => {
        const res = await fetch(target.url, {
          method: "GET",
          headers: target.headers,
          signal,
        });
        void res.body?.cancel().catch(() => {});
        // Any 2xx/3xx/4xx response (including 401/429 quota responses) proves
        // DNS, proxy, and TLS connectivity to upstream academic APIs are ready.
        if (res.status > 0 && res.status < 500) {
          controller.abort();
          return target.name;
        }
        throw new Error(`HTTP ${res.status}`);
      }),
    );
    return {
      ok: true,
      endpoint,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  } catch {
    return {
      ok: false,
      reason: "network_offline",
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  }
}

export async function checkNetworkPreflight(options?: {
  timeoutMs?: number;
  probe?: NetworkPreflightProbe;
  force?: boolean;
}): Promise<NetworkPreflightResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PREFLIGHT_TIMEOUT_MS;
  if (options?.probe) return options.probe(timeoutMs);
  if (testPreflightProbe) return testPreflightProbe(timeoutMs);
  if (isTestEnv() && !options?.force) {
    return { ok: true, endpoint: "test-skip", latencyMs: 0 };
  }
  return defaultProbe(timeoutMs);
}
