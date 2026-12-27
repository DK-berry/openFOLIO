import { checkBrowserLibrary } from "@/server/library-session";
import { respond } from "@/server/http";
import { backfillStatus } from "@/shared";
import { archiveQuery, getBackfillStatus } from "@/server/analytics/backfill-status";
export async function GET(request?: Request) {
  const denied = request && checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(backfillStatus, (repo) =>
    backfillStatus.parse(getBackfillStatus(repo, request ? archiveQuery(request) : {})),
  );
}
