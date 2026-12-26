import { checkBrowserLibrary, checkLookup } from "@/server/library-session";
import { respond, body, getId, type Context } from "@/server/http";
import { radarPatch } from "@/shared";
import { storedRadarItem } from "@/server/db/publication-links";

export function GET(request: Request, context: Context) {
  const rejected = checkLookup(request);
  if (rejected) return rejected;
  return respond(storedRadarItem, async (repo) =>
    repo.radarFeed.detail(await getId(context)),
  );
}
export function PATCH(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(storedRadarItem, async (repo) =>
    repo.triage(
      await getId(context),
      (await body(request, radarPatch)).triageStatus,
    ),
  );
}
