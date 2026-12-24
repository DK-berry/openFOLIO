import { failure, getId, type Context } from "@/server/http";
import { testPublisherSession } from "@/server/publishers/session";
import { publisherErrorResponse } from "@/server/publishers/route-error";

export async function POST(_request: Request, context: Context) {
  let publisherId: string;
  try {
    publisherId = await getId(context);
  } catch {
    return failure(400, "INVALID_INPUT", "无效的出版商 ID");
  }
  try {
    return Response.json(await testPublisherSession(publisherId));
  } catch (error) {
    return publisherErrorResponse(error);
  }
}
