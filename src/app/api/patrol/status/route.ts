import { requestLocale } from "@/i18n/server/request";
import { body, respond } from "@/server/http";
import {
  getPatrolStatus,
  updatePatrolConfig,
} from "@/server/pipeline/scheduler";
import { patrolStatus, patrolUpdateInput } from "@/shared";

export function GET(request?: Request) {
  return respond(patrolStatus, (repo) =>
    getPatrolStatus(repo, Date.now(), requestLocale(request)),
  );
}

export function PUT(request: Request) {
  return respond(patrolStatus, async (repo) =>
    updatePatrolConfig(
      repo,
      await body(request, patrolUpdateInput, 16 * 1024),
      Date.now(),
      requestLocale(request),
    ),
  );
}
