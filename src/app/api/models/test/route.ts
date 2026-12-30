import { requestLocale } from "@/i18n/server/request";
import { z } from "zod";
import { modelId } from "@/components/steward/chat-contract";
import {
  AI_PROVIDER_IDS,
  ModelConfigError,
  testProviderConnection,
} from "@/server/ai/models";
import { body, failure } from "@/server/http";

const testSchema = z.strictObject({
  provider: z.enum(AI_PROVIDER_IDS),
  model: modelId.optional(),
  apiKey: z.string().max(4096).optional(),
  baseUrl: z.string().max(2048).optional(),
});

function testErrorResponse(error: unknown) {
  if (error instanceof ModelConfigError) {
    return failure(400, "INVALID_INPUT", error.message);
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
  return failure(500, "INTERNAL_ERROR", "模型测试暂时不可用");
}

export async function POST(request: Request) {
  try {
    const input = await body(request, testSchema, 16_384);
    return Response.json(await testProviderConnection(input, {
      signal: request.signal, locale: requestLocale(request),
    }));
  } catch (error) {
    return testErrorResponse(error);
  }
}
