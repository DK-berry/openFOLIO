import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import {
  patchScholar,
  deleteScholar,
  publicScholar,
} from "@/server/social/profiles";
import { body, parse, respond } from "@/server/http";
import {
  detailResponse,
  scholarDetail,
  registerV3SocialAndPulseHooks,
} from "@/server/social";
import { scholarKey, scholarUpdateInput, scholarRecord } from "@/shared/v6";
type Context = RouteContext<"/api/scholars/[openAlexId]">;

export async function GET(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(detailResponse, async (repo) => {
    registerV3SocialAndPulseHooks(repo);
    return scholarDetail(
      repo,
      parse(scholarKey, (await context.params).openAlexId),
    );
  });
}

export async function PATCH(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(z.strictObject({ scholar: scholarRecord }), async (repo) => {
    const id = parse(scholarKey, (await context.params).openAlexId);
    const input = await body(request, scholarUpdateInput, 65536);
    registerV3SocialAndPulseHooks(repo);
    const updated = patchScholar(repo, id, input);
    if (updated) return { scholar: publicScholar(updated) };
  });
}
export async function DELETE(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    z.strictObject({ ok: z.literal(true), deleted: scholarKey }),
    async (repo) => {
      const id = parse(scholarKey, (await context.params).openAlexId);
      registerV3SocialAndPulseHooks(repo);
      return deleteScholar(repo, id);
    },
  );
}
