import { checkBrowserLibrary } from "@/server/library-session";
import { respond, body } from "@/server/http";
import { direction, directionInput, directionList } from "@/shared";

export function GET() {
  return respond(directionList, (repo) => repo.listDirections());
}
export async function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    direction,
    async (repo) => repo.addDirection(await body(request, directionInput)),
    201,
  );
}
