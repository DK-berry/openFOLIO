import { z } from "zod";
import { modelId } from "@/components/steward/chat-contract";
import {
  AI_PROVIDER_IDS,
  ModelConfigError,
  getModelsPayload,
  saveModels,
} from "@/server/ai/models";
import { body, failure } from "@/server/http";

const providerIdSchema = z.enum(AI_PROVIDER_IDS);

const modelsUpdateSchema = z.strictObject({
  activeChatProvider: providerIdSchema.optional(),
  activeChatModel: modelId.optional(),
  activeReaderProvider: providerIdSchema.optional(),
  activeReaderModel: modelId.optional(),
  allowPlaintextDev: z.boolean().optional(),
  providerUpdate: z
    .strictObject({
      id: providerIdSchema,
      apiKey: z.string().max(4096).optional(),
      baseUrl: z.string().max(2048).optional(),
      model: z.union([modelId, z.string().trim().length(0)]).optional(),
      clearKey: z.boolean().optional(),
    })
    .optional(),
});

function modelErrorResponse(error: unknown) {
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
  return failure(500, "INTERNAL_ERROR", "模型配置暂时不可用");
}

export function GET() {
  return Response.json(getModelsPayload());
}

export async function PUT(request: Request) {
  try {
    const input = await body(request, modelsUpdateSchema, 16_384);
    return Response.json(
      await saveModels({
        activeChatProvider: input.activeChatProvider,
        activeChatModel: input.activeChatModel,
        activeReaderProvider: input.activeReaderProvider,
        activeReaderModel: input.activeReaderModel,
        providerUpdate: input.providerUpdate,
      }),
    );
  } catch (error) {
    return modelErrorResponse(error);
  }
}
