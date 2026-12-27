import { checkBrowserLibrary } from "@/server/library-session";
import { respond, body } from "@/server/http";
import { jobTicket } from "@/shared";
import { backfillRequest } from "@/server/pipeline/backfill";
import { enqueueBackfill } from "@/server/pipeline/ports";

export async function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    jobTicket,
    async (repo) =>
      enqueueBackfill(repo, await body(request, backfillRequest, 256 * 1024)),
    202,
  );
}
