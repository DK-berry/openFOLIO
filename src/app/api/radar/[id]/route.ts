import { respond, body, getId, type Context } from "@/server/http";
import { radarPatch } from "@/shared";
import { storedRadarItem } from "@/server/db/publication-links";

export function GET(_request: Request, context: Context) {
  return respond(storedRadarItem, async (repo) =>
    repo.radarFeed.detail(await getId(context)),
  );
}
export function PATCH(request: Request, context: Context) {
  return respond(storedRadarItem, async (repo) =>
    repo.triage(
      await getId(context),
      (await body(request, radarPatch)).triageStatus,
    ),
  );
}
