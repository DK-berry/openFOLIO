import { respond } from "@/server/http";
import { triggerPatrol } from "@/server/pipeline/scheduler";
import { jobTicket } from "@/shared";

export function POST() {
  return respond(jobTicket, (repo) => triggerPatrol(repo), 202);
}
