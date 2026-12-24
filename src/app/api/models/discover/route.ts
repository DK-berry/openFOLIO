import { z } from "zod";
import {
  AI_PROVIDER_IDS,
  discoverProviderModels,
  ModelConfigError,
} from "@/server/ai/models";
import { body, failure } from "@/server/http";

export const runtime = "nodejs";

const inputSchema = z.strictObject({
  provider: z.enum(AI_PROVIDER_IDS),
  apiKey: z.string().max(4096).optional(),
  baseUrl: z.string().max(2048).optional(),
});

export async function POST(request: Request) {
  try {
    const input = await body(request, inputSchema, 16_384);
    return Response.json(
      await discoverProviderModels(input, { signal: request.signal }),
    );
  } catch (error) {
    if (error instanceof ModelConfigError)
      return failure(400, "INVALID_INPUT", error.message);
    if (error && typeof error === "object" && "status" in error) {
      if (error.status === 415)
        return failure(415, "UNSUPPORTED_MEDIA_TYPE", "请使用 JSON 请求体");
      if (error.status === 413)
        return failure(413, "INVALID_INPUT", "请求体过大");
      return failure(400, "INVALID_INPUT", "供应商或请求参数无效");
    }
    return failure(500, "INTERNAL_ERROR", "暂时无法保存模型列表");
  }
}
