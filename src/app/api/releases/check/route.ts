import { respond, optionalJson } from "@/server/http";
import {
  ReleaseListSchema,
  ReleaseCheckSchema,
} from "@/server/deadlines/schemas";
import {
  releaseStatus,
  checkReleases,
} from "@/server/deadlines/release-watcher";
export function GET() {
  return respond(ReleaseListSchema, (repo) => releaseStatus(repo));
}
export function POST(request: Request) {
  return respond(ReleaseListSchema, async (repo) =>
    checkReleases(repo, await optionalJson(request, ReleaseCheckSchema)),
  );
}
