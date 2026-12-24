import { respond, body } from "@/server/http";
import { jobTicket } from "@/shared";
import { backfillRequest } from "@/server/pipeline/backfill";
import { enqueueBackfill } from "@/server/pipeline/ports";

export function POST(request: Request) {
  return respond(
    jobTicket,
    async (repo) =>
      enqueueBackfill(repo, await body(request, backfillRequest, 256 * 1024)),
    202,
  );
}
