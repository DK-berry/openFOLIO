import { z } from "zod";
import {
  compatibleScholar as scholar,
  scholarKey as openAlexId,
} from "@/shared/v6";
import { parse, respond } from "@/server/http";
import { enrichScholarLinks } from "@/server/social";

type Context = RouteContext<"/api/scholars/[openAlexId]/enrich">;

export function POST(_request: Request, context: Context) {
  return respond(z.strictObject({ scholar }), async (repo) => {
    const id = parse(openAlexId, (await context.params).openAlexId);
    const enriched = await enrichScholarLinks(repo, id);
    if (enriched) return { scholar: enriched };
  });
}
