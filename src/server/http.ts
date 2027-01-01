import { z } from "zod";
import type { PdfFailureReason } from "@/shared/pdf-access";
import { apiError, resourceId, type ApiError } from "@/shared";
import { repository, type Repository } from "./db";
import { recordDiagnostic } from "./diagnostics";

import { BodyTooLarge, readBounded } from "./outbound";

export type Context = { params: Promise<{ id: string }> };
export type FailureReason =
  | ApiError["error"]["code"]
  | "UPDATE_UNAVAILABLE"
  | "UPDATE_NEXT_GENERATION"
  | "DIRECTION_CONFLICT"
  | "DIRECTION_REQUIRED"
  | "LIBRARY_CHANGED"
  | "SOURCE_CHANGED"
  | "BODY_TOO_LARGE"
  | PdfFailureReason
  | "INVALID_JSON"
  | "FORBIDDEN_LOCAL"
  | "LOCALE_SAVE_FAILED";
export function reasonHeaders(reason: FailureReason) {
  return { "X-OpenFOLIO-Reason": reason, "Cache-Control": "no-store" };
}
export class InvalidInput extends Error {
  constructor(
    message: string,
    readonly issues?: string[],
    readonly status = 400,
    readonly reason?: FailureReason,
  ) {
    super(message);
  }
}
export function localDecision(r: Request) {
  const url = new URL(r.url),
    host = r.headers.get("host") ?? url.host,
    origin = r.headers.get("origin");
  if (
    !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
    (origin && origin !== `${url.protocol}//${host}`) ||
    r.headers.get("sec-fetch-site") === "cross-site"
  )
    throw new InvalidInput(
      "请在本机应用内操作",
      undefined,
      403,
      "FORBIDDEN_LOCAL",
    );
}

export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success)
    throw new InvalidInput(
      "请求参数无效",
      result.error.issues.map((i) =>
        [i.path.join("."), i.message].filter(Boolean).join(" "),
      ),
    );
  return result.data;
}
export async function requestBytes(request: Request, limit: number) {
  try {
    return await readBounded(request.body, limit, request.signal);
  } catch (error) {
    if (error instanceof BodyTooLarge)
      throw new InvalidInput("请求体过大", undefined, 413, "BODY_TOO_LARGE");
    throw new InvalidInput("无法读取请求体");
  }
}

export async function multipartBody(request: Request, limit: number) {
  const bytes = await requestBytes(request, limit);
  try {
    return await new Response(new Uint8Array(bytes), {
      headers: { "content-type": request.headers.get("content-type") ?? "" },
    }).formData();
  } catch {
    throw new InvalidInput("无法解析上传表单");
  }
}

async function readJson(request: Request, limit: number, allowEmpty = false) {
  const text = (await requestBytes(request, limit)).toString("utf8");
  if (allowEmpty && !text.trim()) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new InvalidInput("无法解析 JSON", undefined, 400, "INVALID_JSON");
  }
}

export async function optionalJson<T>(
  request: Request,
  schema: z.ZodType<T>,
  limit = 16_384,
) {
  const input = await readJson(request, limit, true);
  return input === undefined ? undefined : parse(schema, input);
}

export async function body<T>(
  request: Request,
  schema: z.ZodType<T>,
  limit = 2_000_000,
) {
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    throw new InvalidInput(
      "请使用 JSON 请求体",
      undefined,
      415,
      "UNSUPPORTED_MEDIA_TYPE",
    );
  return parse(schema, await readJson(request, limit));
}
export async function getId(context: Context) {
  return parse(resourceId, await context.params).id;
}
export function failure(
  status: number,
  code: ApiError["error"]["code"],
  message: string,
  issues?: string[],
  reason: FailureReason = code,
) {
  return Response.json(apiError.parse({ error: { code, message, issues } }), {
    status,
    headers: reasonHeaders(reason),
  });
}

export function isBusy(error: unknown): boolean {
  for (let n = 0; n < 5 && error instanceof Error; n++) {
    if (
      "code" in error &&
      /^SQLITE_(BUSY|LOCKED)(_|$)/.test(String(error.code))
    )
      return true;
    error = error.cause;
  }
  return false;
}
export async function respond<T>(
  schema: z.ZodType<T>,
  work: (repo: Repository) => T | undefined | Promise<T | Response | undefined>,
  status: number | ((value: T) => number) = 200,
) {
  const started = performance.now();
  try {
    const result = await work(repository());
    if (result instanceof Response) return result;
    if (result === undefined) return failure(404, "NOT_FOUND", "未找到该记录");
    return Response.json(schema.parse(result), {
      status: typeof status === "number" ? status : status(result),
    });
  } catch (error) {
    if (error instanceof InvalidInput)
      return failure(
        error.status,
        error.status === 415 ? "UNSUPPORTED_MEDIA_TYPE" : "INVALID_INPUT",
        error.message,
        error.issues,
        error.reason,
      );
    const cause = error instanceof Error && error.cause ? error.cause : error;
    if (isBusy(error)) {
      recordDiagnostic("database-busy", performance.now() - started);
      const response = failure(503, "DATABASE_BUSY", "数据库繁忙，请稍后重试");
      response.headers.set("Retry-After", "1");
      return response;
    }
    if (
      cause instanceof Error &&
      "code" in cause &&
      String(cause.code).startsWith("SQLITE_CONSTRAINT")
    ) {
      return failure(409, "CONFLICT", "记录已存在或关联的记录不存在");
    }
    recordDiagnostic("api-failure", performance.now() - started);
    return failure(500, "INTERNAL_ERROR", "本地数据暂时不可用");
  }
}
