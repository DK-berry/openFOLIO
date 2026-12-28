import { checkBrowserLibrary } from "@/server/library-session";
import { respond, body, getId, type Context } from "@/server/http";
import { direction, directionPatch } from "@/shared";

export function GET(_request: Request, context: Context) {
  return respond(direction, async (repo) =>
    repo.getDirection(await getId(context)),
  );
}
export async function PATCH(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(direction, async (repo) =>
    repo.updateDirection(
      await getId(context),
      await body(request, directionPatch),
    ),
  );
}
export async function DELETE(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(direction, async (repo) =>
    repo.removeDirection(await getId(context)),
  );
}
