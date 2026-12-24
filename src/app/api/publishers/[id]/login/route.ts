import { z } from "zod";
import { failure, getId, optionalJson, type Context } from "@/server/http";
import {
  cancelInteractivePublisherLogin,
  completeInteractivePublisherLogin,
  openPublisherPortal,
  reopenScienceDirectHome,
  startInteractivePublisherLogin,
} from "@/server/publishers/session";
import { publisherErrorResponse } from "@/server/publishers/route-error";

const loginBodySchema = z.strictObject({
  action: z
    .enum(["complete", "cancel", "reopen_sciencedirect", "open_portal"])
    .optional(),
  startedAt: z.iso.datetime().optional(),
  mode: z.enum(["managed", "default_browser"]).optional(),
});

export async function POST(request: Request, context: Context) {
  let publisherId: string;
  try {
    publisherId = await getId(context);
  } catch {
    return failure(400, "INVALID_INPUT", "无效的出版商 ID");
  }
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const input = await optionalJson(request, loginBodySchema);
      if (input) {
        const { action, startedAt, mode } = input;
        switch (action) {
          case "complete":
            return Response.json(
              await completeInteractivePublisherLogin(publisherId, startedAt),
            );
          case "cancel":
            return Response.json(
              await cancelInteractivePublisherLogin(publisherId, startedAt),
            );
          case "reopen_sciencedirect":
            return Response.json(
              await reopenScienceDirectHome(publisherId, startedAt),
            );
          case "open_portal":
            return Response.json(
              await openPublisherPortal(publisherId, startedAt),
            );
          default:
            return Response.json(
              await startInteractivePublisherLogin(publisherId, mode),
            );
        }
      }
    }
    const result = await startInteractivePublisherLogin(publisherId);
    return Response.json(result);
  } catch (error) {
    return publisherErrorResponse(error);
  }
}
