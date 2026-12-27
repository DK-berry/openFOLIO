import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import {
  compatibleScholar as scholar,
  scholarKey as openAlexId,
} from "@/shared/v6";
import { body, parse, respond } from "@/server/http";
import {
  followInput,
  setFollow,
  registerV3SocialAndPulseHooks,
} from "@/server/social";

type Context = RouteContext<"/api/scholars/[openAlexId]/follow">;
function change(request: Request, context: Context, follow: boolean) {
  return respond(z.strictObject({ scholar }), async (repo) => {
    registerV3SocialAndPulseHooks(repo);
    const id = parse(openAlexId, (await context.params).openAlexId);
    const data =
      follow && request.body && request.headers.get("content-length") !== "0"
        ? await body(request, followInput, 16384)
        : {};
    const row = await setFollow(repo, id, follow, data);
    if (row) return { scholar: row };
  });
}
export async function PUT(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return change(request, context, true);
}
export async function DELETE(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return change(request, context, false);
}
