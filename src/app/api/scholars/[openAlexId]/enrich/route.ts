import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import {
  compatibleScholar as scholar,
  scholarKey as openAlexId,
} from "@/shared/v6";
import { parse, respond } from "@/server/http";
import { enrichScholarLinks } from "@/server/social";

type Context = RouteContext<"/api/scholars/[openAlexId]/enrich">;

export async function POST(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(z.strictObject({ scholar }), async (repo) => {
    const id = parse(openAlexId, (await context.params).openAlexId);
    const enriched = await enrichScholarLinks(repo, id);
    if (enriched) return { scholar: enriched };
  });
}
