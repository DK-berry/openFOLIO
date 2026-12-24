import { respond, body } from "@/server/http";
import { direction, directionInput, directionList } from "@/shared";

export function GET() {
  return respond(directionList, (repo) => repo.listDirections());
}
export function POST(request: Request) {
  return respond(
    direction,
    async (repo) => repo.addDirection(await body(request, directionInput)),
    201,
  );
}
