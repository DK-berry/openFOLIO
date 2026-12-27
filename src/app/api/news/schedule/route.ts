import { checkBrowserLibrary } from "@/server/library-session";
import { newsScheduleConfig } from "@/shared/v5";
import { body, respond } from "@/server/http";
import {
  getNewsSchedule,
  scheduleUpdate,
  updateNewsSchedule,
} from "@/server/news/scheduler";

export async function GET(request?: Request) {
  const denied = request && checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(newsScheduleConfig, getNewsSchedule);
}
export async function PUT(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(newsScheduleConfig, async (repo) =>
    updateNewsSchedule(repo, await body(request, scheduleUpdate, 4096)),
  );
}
