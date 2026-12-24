import { failure } from "@/server/http";
import { PublisherError } from "./session";

export function publisherErrorResponse(error: unknown) {
  if (error instanceof PublisherError) {
    if (error.status === 404) {
      return failure(404, "NOT_FOUND", error.message);
    }
    if (error.status === 409) {
      return failure(409, "CONFLICT", error.message);
    }
    if (error.status === 400) {
      return failure(400, "INVALID_INPUT", error.message);
    }
    return failure(500, "INTERNAL_ERROR", error.message);
  }
  if (
    error &&
    typeof error === "object" &&
    "status" in error &&
    typeof (error as { status?: unknown }).status === "number"
  ) {
    const status = (error as { status: number }).status;
    const message = error instanceof Error ? error.message : "请求参数无效";
    const issues =
      "issues" in error && Array.isArray((error as { issues?: unknown }).issues)
        ? (error as { issues: string[] }).issues
        : undefined;
    return failure(
      status === 415 || status === 413 ? status : 400,
      status === 415 ? "UNSUPPORTED_MEDIA_TYPE" : "INVALID_INPUT",
      message,
      issues,
    );
  }
  return failure(500, "INTERNAL_ERROR", "出版商会话服务暂时不可用");
}
