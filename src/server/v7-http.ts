import { z } from "zod";
import { repository, type Repository } from "./db";
import {
  reasonHeaders,
  isBusy,
  InvalidInput,
  getId,
  body,
  type Context,
} from "./http";
import { checkBrowserLibrary } from "./library-session";
import { recordDiagnostic } from "./diagnostics";
export { body, InvalidInput, getId, type Context };

// Check the page's library before endpoint opens a repository or reads a body.
export async function libraryEndpoint(
  request: Request | undefined,
  work: Parameters<typeof endpoint>[0],
  status = 200,
) {
  // Direct in-process readers may call GET() without a Request.
  return (request && checkBrowserLibrary(request)) ?? endpoint(work, status);
}

export function endpoint(
  work: (repo: Repository) => unknown | Promise<unknown>,
  status = 200,
) {
  return (async () => {
    const started = performance.now();
    try {
      const value = await work(repository());
      if (value instanceof Response) return value;
      if (value === undefined)
        return Response.json(
          { error: { code: "NOT_FOUND" } },
          { status: 404, headers: reasonHeaders("NOT_FOUND") },
        );
      return Response.json(value, {
        status,
        headers: { "Cache-Control": "no-store" },
      });
    } catch (error) {
      if (isBusy(error)) {
        recordDiagnostic("database-busy", performance.now() - started);
        return Response.json(
          {
            error: { code: "DATABASE_BUSY", message: "数据库繁忙，请稍后重试" },
          },
          {
            status: 503,
            headers: { ...reasonHeaders("DATABASE_BUSY"), "Retry-After": "1" },
          },
        );
      }
      const conflict =
        error instanceof Error &&
        "code" in error &&
        String(error.code).startsWith("SQLITE_CONSTRAINT");
      const code =
        error instanceof InvalidInput
          ? error.status
          : error instanceof z.ZodError
            ? 400
            : conflict
              ? 409
              : 500;
      if (code === 500)
        recordDiagnostic("api-failure", performance.now() - started);
      const baseCode =
        code === 502
          ? "UPDATE_UNAVAILABLE"
          : code === 409
            ? "CONFLICT"
            : code === 500
              ? "INTERNAL_ERROR"
              : "INVALID_INPUT";
      return Response.json(
        {
          error: {
            code: baseCode,
            message:
              error instanceof InvalidInput
                ? error.message
                : code === 409
                  ? "内容已变更，请刷新后重试"
                  : code === 500
                    ? "操作未完成"
                    : "请求参数无效",
          },
        },
        {
          status: code,
          headers: reasonHeaders(
            (error instanceof InvalidInput && error.reason) || baseCode,
          ),
        },
      );
    }
  })();
}
