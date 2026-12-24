import * as http from "node:http";
import * as https from "node:https";

const MAX_FEED_BYTES = 4_000_000;

export class FeedHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter?: string | null,
  ) {
    super(`HTTP ${status}`);
  }
}

function proxyUrl(...values: (string | undefined)[]) {
  for (const value of values) {
    const proxy = value?.trim();
    if (!proxy || !URL.canParse(proxy)) continue;
    if (/^https?:$/.test(new URL(proxy).protocol)) return proxy;
  }
  return undefined;
}

export function createFeedFetcher(env = process.env) {
  const explicit = proxyUrl(env.FOLIO_PROXY_URL);
  const all = proxyUrl(env.all_proxy, env.ALL_PROXY);
  const httpProxy = proxyUrl(env.http_proxy, env.HTTP_PROXY);
  const httpsProxy = proxyUrl(env.https_proxy, env.HTTPS_PROXY);
  if (!explicit && !all && !httpProxy && !httpsProxy) {
    return {
      async text(
        url: string,
        headers: Record<string, string>,
        timeout: AbortSignal | number,
      ) {
        const signal =
          typeof timeout === "number" ? AbortSignal.timeout(timeout) : timeout;
        const response = await fetch(url, { headers, signal });
        if (!response.ok) {
          await response.body?.cancel();
          throw new FeedHttpError(
            response.status,
            response.headers.get("retry-after"),
          );
        }
        return response.text();
      },
      close() {},
    };
  }

  // Node's per-agent proxyEnv provides CONNECT and NO_PROXY matching without
  // altering the global fetch dispatcher used by other Folio services.
  const proxyEnv = {
    NODE_ENV: env.NODE_ENV,
    HTTP_PROXY: explicit ?? httpProxy ?? all,
    HTTPS_PROXY: explicit ?? httpsProxy ?? httpProxy ?? all,
    NO_PROXY: env.no_proxy ?? env.NO_PROXY,
  };
  const httpAgent = new http.Agent({ proxyEnv, keepAlive: true });
  const httpsAgent = new https.Agent({ proxyEnv, keepAlive: true });

  async function request(
    url: URL,
    headers: Record<string, string>,
    signal: AbortSignal,
    redirects = 0,
  ): Promise<string> {
    const secure = url.protocol === "https:";
    if (!secure && url.protocol !== "http:")
      throw new Error("Invalid feed URL");
    return new Promise((resolve, reject) => {
      const get = secure ? https.get : http.get;
      get(
        url,
        { agent: secure ? httpsAgent : httpAgent, signal, headers },
        (res) => {
          const status = res.statusCode ?? 0;
          const redirect = res.headers.location;
          if (
            [301, 302, 303, 307, 308].includes(status) &&
            redirect &&
            redirects < 5
          ) {
            res.resume();
            res.on("error", reject);
            try {
              resolve(
                request(new URL(redirect, url), headers, signal, redirects + 1),
              );
            } catch (error) {
              reject(error);
            }
            return;
          }
          if (status < 200 || status >= 300) {
            res.destroy();
            reject(new FeedHttpError(status, res.headers["retry-after"]));
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_FEED_BYTES) {
              res.destroy(new Error("Feed response too large"));
              return;
            }
            chunks.push(chunk);
          });
          res.on("error", reject);
          res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        },
      ).on("error", reject);
    });
  }
  return {
    text: (
      url: string,
      headers: Record<string, string>,
      signal: AbortSignal | number,
    ) =>
      request(
        new URL(url),
        headers,
        typeof signal === "number" ? AbortSignal.timeout(signal) : signal,
      ),
    close() {
      httpAgent.destroy();
      httpsAgent.destroy();
    },
  };
}

type Gate = { tail: Promise<void>; next: number };
const gates = new Map<string, Gate>();
const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryAfter(value: string) {
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  return Math.max(0, Date.parse(value) - Date.now());
}

export function createNewsFeedFetcher(env = process.env) {
  const transport = createFeedFetcher(env);
  return {
    close: transport.close,
    async text(
      url: string,
      headers: Record<string, string>,
      timeout: number | AbortSignal,
    ) {
      const host = new URL(url).hostname;
      let gate = gates.get(host);
      if (!gate) {
        gate = { tail: Promise.resolve(), next: 0 };
        gates.set(host, gate);
      }
      const previous = gate.tail;
      const lock = Promise.withResolvers<void>();
      gate.tail = lock.promise;
      await previous;
      try {
        for (let attempt = 0; ; attempt++) {
          const delay = gate.next - Date.now();
          if (delay > 0) await wait(delay);
          const signal =
            typeof timeout === "number"
              ? AbortSignal.timeout(timeout)
              : timeout;
          signal.throwIfAborted();
          gate.next = Date.now() + 1200;
          try {
            return await transport.text(url, headers, signal);
          } catch (error) {
            if (
              !(error instanceof FeedHttpError) ||
              error.status !== 429 ||
              !error.retryAfter
            )
              throw error;
            const ms = retryAfter(error.retryAfter);
            if (!(ms <= 8000)) throw error;
            gate.next = Math.max(gate.next, Date.now() + ms);
            if (attempt) throw error;
          }
        }
      } finally {
        lock.resolve();
      }
    },
  };
}
