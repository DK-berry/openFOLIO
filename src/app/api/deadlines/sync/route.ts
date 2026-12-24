import { respond } from "@/server/http";
import { syncDeadlines, SyncResultSchema } from "@/server/deadlines";
export function POST() {
  return respond(SyncResultSchema, syncDeadlines);
}
