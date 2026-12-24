import { z } from "zod";
import {
  getInsights,
  insightsQuery,
  type Insights,
} from "@/server/analytics/insights";
import { parse, respond } from "@/server/http";

export function GET(request: Request) {
  return respond(z.custom<Insights>(), (repo) =>
    getInsights(
      repo,
      parse(
        insightsQuery,
        Object.fromEntries(new URL(request.url).searchParams),
      ),
    ),
  );
}
