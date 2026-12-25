import { z } from "zod";
import { repository, type Repository } from "./db";
import { InvalidInput, getId, body, type Context } from "./http";
export { body, InvalidInput, getId, type Context };
export function endpoint(
  work: (repo: Repository) => unknown | Promise<unknown>,
  status = 200,
) {
  return (async () => {
    try {
      const value = await work(repository());
      if (value instanceof Response) return value;
      if (value === undefined)
        return Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
      return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
    } catch (error) {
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
      return Response.json(
        {
          error: {
            code:
              code === 409
                ? "CONFLICT"
                : code === 500
                  ? "INTERNAL_ERROR"
                  : "INVALID_INPUT",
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
        { status: code },
      );
    }
  })();
}
