import type { z } from "zod";
import { documentLocale, type Locale } from "@/i18n/core/locale";
import { createT } from "@/i18n/core/translate";
import en from "@/i18n/messages/errors/en-US";
import zh from "@/i18n/messages/errors/zh-CN";
import type { Spec } from "@/i18n/messages/errors/spec";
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
  /^\/api\/(ui-preferences|models\/capabilities|papers|radar|collections|steward|work-items|work-artifacts|reader|reading-plans|watches|library-views|directions|tasks|reminders|scholars|news|memory|backfill|profile|jobs|venues|desktop\/(?:diagnostics|storage-ledger)|gallery|desk)(?:[/?#]|$)/;

const LONG_RUNNING_PATH_RE =
  /\/(?:pdf|download|import|sync|enrich|enrich-all|start|recommend|chat|events|caption|caption-batch|organize|refresh|test|backup|restore|reading-plans)(?:[/?#]|$)/i;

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
    if (
      explicitTimeout &&
      canTimeout &&
      typeof AbortSignal.any === "function"
    ) {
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

export type UiFault = Readonly<{
  status: number;
  reason?: string;
  code?: string;
}>;

export function decodeFault(
  status: number,
  json?: unknown,
  headers?: Headers,
): UiFault {
  const error =
    json && typeof json === "object" && "error" in json ? json.error : null;
  const code =
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
      ? error.code
      : undefined;
  // Only recognized legacy conflicts can become UI copy. Never echo arbitrary
  // server diagnostics, model output, paths or request data from older builds.
  const detail =
    typeof error === "string"
      ? error
      : error && typeof error === "object" && "message" in error
        ? error.message
        : undefined;
  const legacy =
    status !== 409
      ? undefined
      : detail === zh.ALREADY_QUEUED
        ? "ALREADY_QUEUED"
        : detail === zh.MEMORY_CHANGED
          ? "MEMORY_CHANGED"
          : undefined;
  return { status, code, reason: headers?.get("X-OpenFOLIO-Reason") ?? legacy };
}

const CLIENT_ONLY_FAULT_CODES = new Set([
  "CONFLICT",
  "INVALID_INPUT",
  "NOT_FOUND",
]);

export const errors = (locale: Locale = documentLocale()) =>
  createT<Spec>(locale, locale === "en-US" ? en : zh);
export function formatFault(
  { status, reason, code }: UiFault,
  locale = documentLocale(),
): string {
  const messages = locale === "en-US" ? en : zh;
  for (const item of [reason, code]) {
    if (status >= 500 && item && CLIENT_ONLY_FAULT_CODES.has(item)) continue;
    if (item && /^[A-Z_]+$/.test(item) && Object.hasOwn(messages, item))
      return messages[item as keyof Spec];
  }
  const t = errors(locale);
  if (status >= 500) return t("unavailable", { status });
  if (status === 404) return t("NOT_FOUND");
  if (status === 401 || status === 403) return t("denied", { status });
  return t("failed", { status });
}
export function formatHttpErrorMessage(
  status: number,
  json?: unknown,
  headers?: Headers,
): string {
  return formatFault(decodeFault(status, json, headers));
}

export class ApiFault extends Error {
  constructor(readonly fault: UiFault) {
    super(formatFault(fault));
  }
}
export class LibraryChanged extends Error {
  constructor() {
    super(errors(documentLocale())("LIBRARY_CHANGED"));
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

  if (
    !LIBRARY_PROTECTED_PATH_RE.test(path) &&
    !(
      /^\/api\/ui-locale(?:[/?#]|$)/.test(path) &&
      rest.method?.toUpperCase() === "PUT"
    )
  ) {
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
  if (!response.ok) throw new Error(errors(documentLocale())("download"));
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
    throw new ApiFault(
      decodeFault(
        response.status,
        body.ok ? body.value : undefined,
        response.headers,
      ),
    );
  }
  if (!body.ok) {
    throw new Error(
      errors(documentLocale())("invalid", { status: response.status }),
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
