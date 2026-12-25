import type { z } from "zod";
import { apiError } from "@/shared";
import useSWR from "swr";

export type RequestOptions = {
  signal?: AbortSignal;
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

export async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  method = "GET",
  data?: unknown,
  options?: RequestOptions,
): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: data !== undefined ? { "Content-Type": "application/json" } : undefined,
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
    throw new Error(`服务端返回了无效响应（HTTP ${response.status}），请稍后重试`);
  }
  return schema.parse(body.value);
}

export function useResource<T>(path: string | null, schema: z.ZodType<T>) {
  return useSWR(path, (url) => request(url, schema), {
    keepPreviousData: false,
    shouldRetryOnError: false,
  });
}
