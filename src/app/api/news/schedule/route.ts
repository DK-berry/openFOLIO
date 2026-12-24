import { newsScheduleConfig } from "@/shared/v5";
import { body, respond } from "@/server/http";
import {
  getNewsSchedule,
  scheduleUpdate,
  updateNewsSchedule,
} from "@/server/news/scheduler";

export function GET() {
  return respond(newsScheduleConfig, getNewsSchedule);
}
export function PUT(request: Request) {
  return respond(newsScheduleConfig, async (repo) =>
    updateNewsSchedule(repo, await body(request, scheduleUpdate, 4096)),
  );
}
