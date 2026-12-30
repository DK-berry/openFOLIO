import { requestLocale } from "@/i18n/server/request";
import { withSchedulingState } from "@/server/scheduling";
import { body, respond } from "@/server/http";
import {
  getPatrolStatus,
  updatePatrolConfig,
} from "@/server/pipeline/scheduler";
import { patrolStatus, patrolUpdateInput } from "@/shared";

export async function GET(request?: Request) {
  return withSchedulingState(await respond(patrolStatus, (repo) =>
    getPatrolStatus(repo, Date.now(), requestLocale(request)),
  ));
}

export async function PUT(request: Request) {
  return withSchedulingState(await respond(patrolStatus, async (repo) =>
    updatePatrolConfig(
      repo,
      await body(request, patrolUpdateInput, 16 * 1024),
      Date.now(),
      requestLocale(request),
    ),
  ));
}
