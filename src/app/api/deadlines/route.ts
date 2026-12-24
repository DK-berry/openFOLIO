import { respond, parse } from "@/server/http";
import {
  listDeadlines,
  DeadlineQuerySchema,
  DeadlineListSchema,
} from "@/server/deadlines";
export function GET(request: Request) {
  return respond(DeadlineListSchema, (repo) =>
    listDeadlines(
      repo,
      parse(
        DeadlineQuerySchema,
        Object.fromEntries(new URL(request.url).searchParams),
      ),
    ),
  );
}
