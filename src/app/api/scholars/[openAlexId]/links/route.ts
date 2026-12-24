import { z } from "zod";
import {
  compatibleScholar as scholar,
  scholarKey as openAlexId,
} from "@/shared/v6";
import { body, parse, respond } from "@/server/http";
import { linksPatchInput, updateScholarLinks } from "@/server/social";

type Context = RouteContext<"/api/scholars/[openAlexId]/links">;

export function PATCH(request: Request, context: Context) {
  return respond(z.strictObject({ scholar }), async (repo) => {
    const id = parse(openAlexId, (await context.params).openAlexId);
    const patch = await body(request, linksPatchInput, 16384);
    const updated = updateScholarLinks(repo, id, patch);
    if (updated) return { scholar: updated };
  });
}
