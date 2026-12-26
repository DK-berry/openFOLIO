import { localDecision, respond } from "@/server/http";
import { triggerPatrol } from "@/server/pipeline/scheduler";
import { jobTicket } from "@/shared";

export function POST(request?: Request) {
  return respond(
    jobTicket,
    (repo) => {
      if (request) localDecision(request);
      const fresh = request && new URL(request.url).searchParams.get("fresh") === "1";
      return triggerPatrol(repo, Date.now(), fresh);
    },
    202,
  );
}
