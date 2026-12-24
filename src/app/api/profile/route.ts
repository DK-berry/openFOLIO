import { respond, body } from "@/server/http";
import { profile, profileInput } from "@/shared";
export function GET() {
  return respond(profile, (repo) => repo.profile());
}
export function PUT(request: Request) {
  return respond(profile, async (repo) =>
    repo.setProfile(await body(request, profileInput)),
  );
}
