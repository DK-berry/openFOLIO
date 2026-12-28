import { checkBrowserLibrary } from "@/server/library-session";
import { respond, body, getId, type Context } from "@/server/http";
import { venue, venuePatch } from "@/shared";

export function GET(_request: Request, context: Context) {
  return respond(venue, async (repo) => repo.getVenue(await getId(context)));
}
export async function PATCH(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(venue, async (repo) =>
    repo.updateVenue(await getId(context), await body(request, venuePatch)),
  );
}
export async function DELETE(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(venue, async (repo) => repo.removeVenue(await getId(context)));
}
