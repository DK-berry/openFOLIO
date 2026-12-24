import { respond, body, getId, type Context } from "@/server/http";
import { direction, directionPatch } from "@/shared";

export function GET(_request: Request, context: Context) {
  return respond(direction, async (repo) =>
    repo.getDirection(await getId(context)),
  );
}
export function PATCH(request: Request, context: Context) {
  return respond(direction, async (repo) =>
    repo.updateDirection(
      await getId(context),
      await body(request, directionPatch),
    ),
  );
}
export function DELETE(_request: Request, context: Context) {
  return respond(direction, async (repo) =>
    repo.removeDirection(await getId(context)),
  );
}
