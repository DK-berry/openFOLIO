import { publisherConfigUpdateInput } from "@/shared/v6";
import { body, failure, getId, type Context } from "@/server/http";
import {
  clearPublisherSession,
  getPublisherState,
  saveManualPublisherSession,
} from "@/server/publishers/session";
import { publisherErrorResponse } from "@/server/publishers/route-error";

export async function GET(_request: Request, context: Context) {
  let publisherId: string;
  try {
    publisherId = await getId(context);
  } catch {
    return failure(400, "INVALID_INPUT", "无效的出版商 ID");
  }
  try {
    return Response.json(getPublisherState(publisherId), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return publisherErrorResponse(error);
  }
}

export async function PUT(request: Request, context: Context) {
  let publisherId: string;
  try {
    publisherId = await getId(context);
  } catch {
    return failure(400, "INVALID_INPUT", "无效的出版商 ID");
  }
  try {
    const input = await body(request, publisherConfigUpdateInput, 262144);
    return Response.json(await saveManualPublisherSession(publisherId, input));
  } catch (error) {
    return publisherErrorResponse(error);
  }
}

export async function DELETE(_request: Request, context: Context) {
  let publisherId: string;
  try {
    publisherId = await getId(context);
  } catch {
    return failure(400, "INVALID_INPUT", "无效的出版商 ID");
  }
  try {
    const state = await clearPublisherSession(publisherId);
    return Response.json({ ok: true, ...state });
  } catch (error) {
    return publisherErrorResponse(error);
  }
}
