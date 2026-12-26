import { getId, localDecision, respond, type Context } from "@/server/http";
import { retryPatrol } from "@/server/pipeline/scheduler";
import { jobTicket } from "@/shared";

export async function POST(request: Request, context: Context) {
  return respond(
    jobTicket,
    async (repo) => {
      localDecision(request);
      return retryPatrol(repo, await getId(context));
    },
    202,
  );
}
