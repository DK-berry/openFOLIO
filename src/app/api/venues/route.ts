import { respond, body } from "@/server/http";
import { venue, venueInput, venueList } from "@/shared";

export function GET() {
  return respond(venueList, (repo) => repo.listVenues());
}
export function POST(request: Request) {
  return respond(
    venue,
    async (repo) => repo.addVenue(await body(request, venueInput)),
    201,
  );
}
