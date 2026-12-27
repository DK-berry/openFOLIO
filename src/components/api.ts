import type { z } from "zod";
import { apiError } from "@/shared";
import useSWR from "swr";

export type LibraryFetchInit = RequestInit & {
  /** Override default request timeout in ms. Pass 0 to disable timeout. */
  timeoutMs?: number;
  /** Skip the pre-mutation HEAD /api/collections probe (only for keepalive beacons). */
  skipLibraryProbe?: boolean;
};

export type RequestOptions = {
  signal?: AbortSignal;
  headers?: Record<string, string>;
  fetcher?: typeof libraryFetch;
  timeoutMs?: number;
};

const LIBRARY_PROTECTED_PATH_RE =
  /^\/api\/(papers|radar|collections|steward|work-items|work-artifacts|reader|watches|library-views|directions|tasks|reminders|scholars|news|memory|backfill|profile|jobs|venues|desktop\/(?:diagnostics|storage-ledger)|gallery|desk)(?:[/?#]|$)/;

const LONG_RUNNING_PATH_RE =
  /\/(?:pdf|download|import|sync|enrich|enrich-all|start|recommend|chat|events|caption|caption-batch|organize|refresh|test|backup|restore)(?:[/?#]|$)/i;

export const DEFAULT_API_TIMEOUT_MS = 30_000;

function resolveDefaultTimeoutMs(
  path: string,
  init: LibraryFetchInit | undefined,
): number {
  if (init?.timeoutMs !== undefined) return init.timeoutMs;
  if (init?.keepalive) return 0;
  if (typeof FormData !== "undefined" && init?.body instanceof FormData) {
    return 0;
  }
  const accept = new Headers(init?.headers).get("accept") ?? "";
  if (accept.includes("text/event-stream")) return 0;
  if (LONG_RUNNING_PATH_RE.test(path)) return 0;
  return DEFAULT_API_TIMEOUT_MS;
}

function composeSignal(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number,
  explicitTimeout: boolean,
): AbortSignal | undefined {
  const canTimeout =
    timeoutMs > 0 &&
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function";
  if (callerSignal) {
    if (explicitTimeout && canTimeout && typeof AbortSignal.any === "function") {
      return AbortSignal.any([callerSignal, AbortSignal.timeout(timeoutMs)]);
    }
    return callerSignal;
  }
  return canTimeout ? AbortSignal.timeout(timeoutMs) : undefined;
}

export async function probeLibrarySession(options?: {
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ ok: boolean; session: string | null; response: Response }> {
  const signal = composeSignal(
    options?.signal,
    options?.timeoutMs ?? 10_000,
    options?.timeoutMs !== undefined,
  );
  const response = await fetch("/api/collections", {
    method: "HEAD",
    cache: "no-store",
    redirect: "error",
    ...(signal ? { signal } : {}),
  });
  return {
    ok: response.ok,
    session: response.headers.get("X-Library-Session"),
    response,
  };
}

export async function readResponseJson(
  response: Response,
): Promise<{ ok: true; value: unknown } | { ok: false }> {
  if (typeof response.text === "function") {
    const raw = await response.text();
    if (!raw.trim()) return { ok: false };
    try {
      return { ok: true, value: JSON.parse(raw) as unknown };
    } catch {
      return { ok: false };
    }
  }
  try {
    return { ok: true, value: await response.json() };
  } catch {
    return { ok: false };
  }
}

export function formatHttpErrorMessage(status: number, json?: unknown): string {
  if (json !== undefined) {
    const parsed = apiError.safeParse(json);
    if (parsed.success) return parsed.data.error.message;
    if (json && typeof json === "object" && "error" in json) {
      if (typeof json.error === "string" && json.error.trim()) {
        return json.error.trim();
      }
      if (
        json.error &&
        typeof json.error === "object" &&
        "message" in json.error &&
        typeof json.error.message === "string" &&
        json.error.message.trim()
      ) {
        return json.error.message.trim();
      }
    }
  }
  if (status >= 500) {
    return `服务暂时不可用（HTTP ${status}），请稍后重试`;
  }
  if (status === 404) {
    return "请求的资源不存在或已被移除";
  }
  if (status === 401 || status === 403) {
    return `无权访问该资源（HTTP ${status}）`;
  }
  return `请求失败（HTTP ${status}），请重试`;
}

export const libraryChangedMessage = "文库已切换，请刷新后重试";

export class LibraryChanged extends Error {
  constructor() {
    super(libraryChangedMessage);
  }
}

// A stale tab must not send a PDF, selection or edit to an engine which
// reused the previous port. The bodyless probe guards disclosure. The route
// checks the original session as well in case the server changes afterward.
export async function libraryFetch(path: string, init?: LibraryFetchInit) {
  if (typeof document === "undefined") {
    if (!init) return fetch(path);
    const { timeoutMs, skipLibraryProbe, ...rest } = init;
    void timeoutMs;
    void skipLibraryProbe;
    return fetch(path, rest);
  }
  const { timeoutMs, skipLibraryProbe, ...rest } = init ?? {};
  const effectiveTimeout = resolveDefaultTimeoutMs(path, init);
  const effectiveSignal = composeSignal(
    rest.signal,
    effectiveTimeout,
    timeoutMs !== undefined,
  );

  if (!LIBRARY_PROTECTED_PATH_RE.test(path)) {
    return fetch(
      path,
      effectiveSignal ? { ...rest, signal: effectiveSignal } : rest,
    );
  }

  const session = document.documentElement.dataset.librarySession;
  const headers = new Headers(rest.headers);
  const owner = headers.get("X-Library-Session");
  if (!session || (owner !== null && owner !== session))
    throw new LibraryChanged();
  if (
    rest.method &&
    !["GET", "HEAD"].includes(rest.method.toUpperCase()) &&
    !skipLibraryProbe &&
    !rest.keepalive
  ) {
    const head = await probeLibrarySession({ signal: effectiveSignal });
    if (
      !head.ok ||
      head.session !== session ||
      document.documentElement.dataset.librarySession !== session
    )
      throw new LibraryChanged();
    rest.signal?.throwIfAborted();
  }
  headers.set("X-Library-Session", session);
  return fetch(path, {
    ...rest,
    headers,
    ...(effectiveSignal ? { signal: effectiveSignal } : {}),
    redirect: "error",
  });
}

// Direct navigation cannot supply the session header. Download only the
// response from this library, without putting its session in a URL.
export async function downloadLibraryFile(path: string, filename: string) {
  const response = await libraryFetch(path, { cache: "no-store" });
  if (!response.ok) throw new Error("导出失败，请刷新文库后重试");
  const link = document.createElement("a");
  const url = URL.createObjectURL(await response.blob());
  try {
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  method = "GET",
  data?: unknown,
  options?: RequestOptions,
): Promise<T> {
  const response = await (options?.fetcher ?? libraryFetch)(path, {
    method,
    headers:
      data !== undefined
        ? { ...options?.headers, "Content-Type": "application/json" }
        : options?.headers,
    body: data !== undefined ? JSON.stringify(data) : undefined,
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
  });
  const body = await readResponseJson(response);
  if (!response.ok) {
    throw new Error(
      formatHttpErrorMessage(response.status, body.ok ? body.value : undefined),
    );
  }
  if (!body.ok) {
    throw new Error(
      `服务端返回了无效响应（HTTP ${response.status}），请稍后重试`,
    );
  }
  return schema.parse(body.value);
}

export function useResource<T>(
  path: string | null,
  schema: z.ZodType<T>,
  session?: string,
) {
  const options = session
    ? { headers: { "X-Library-Session": session } }
    : undefined;
  return useSWR(
    path,
    (url) => request(url, schema, "GET", undefined, options),
    {
      keepPreviousData: false,
      shouldRetryOnError: false,
    },
  );
}
