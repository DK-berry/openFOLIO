import { body, respond } from "@/server/http";
import {
  getPatrolStatus,
  updatePatrolConfig,
} from "@/server/pipeline/scheduler";
import { patrolStatus, patrolUpdateInput } from "@/shared";

export function GET() {
  return respond(patrolStatus, (repo) => getPatrolStatus(repo));
}

export function PUT(request: Request) {
  return respond(patrolStatus, async (repo) =>
    updatePatrolConfig(repo, await body(request, patrolUpdateInput, 16 * 1024)),
  );
}
