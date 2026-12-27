import type { z } from "zod";
import { apiError } from "@/shared";
import useSWR from "swr";

export type RequestOptions = {
  signal?: AbortSignal;
  headers?: Record<string, string>;
  fetcher?: typeof libraryFetch;
};

async function readResponseJson(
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
export async function libraryFetch(path: string, init: RequestInit = {}) {
  if (
    typeof document === "undefined" ||
    !/^\/api\/(papers|radar|collections|steward|work-items|work-artifacts|reader|watches|library-views|directions|tasks|gallery|desk)(?:[/?#]|$)/.test(path)
  )
    return fetch(path, init);
  const session = document.documentElement.dataset.librarySession;
  const headers = new Headers(init.headers);
  const owner = headers.get("X-Library-Session");
  if (!session || (owner !== null && owner !== session)) throw new LibraryChanged();
  if (init.method && !["GET", "HEAD"].includes(init.method.toUpperCase())) {
    const head = await fetch("/api/collections", {
      method: "HEAD",
      cache: "no-store",
      signal: init.signal,
      redirect: "error",
    });
    if (
      !head.ok ||
      head.headers.get("X-Library-Session") !== session ||
      document.documentElement.dataset.librarySession !== session
    )
      throw new LibraryChanged();
    init.signal?.throwIfAborted();
  }
  headers.set("X-Library-Session", session);
  return fetch(path, { ...init, headers, redirect: "error" });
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
