import { respond, body, getId, type Context } from "@/server/http";
import { venue, venuePatch } from "@/shared";

export function GET(_request: Request, context: Context) {
  return respond(venue, async (repo) => repo.getVenue(await getId(context)));
}
export function PATCH(request: Request, context: Context) {
  return respond(venue, async (repo) =>
    repo.updateVenue(await getId(context), await body(request, venuePatch)),
  );
}
export function DELETE(_request: Request, context: Context) {
  return respond(venue, async (repo) => repo.removeVenue(await getId(context)));
}
