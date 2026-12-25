import { archiveQuery } from "@/server/analytics/backfill-status";
import { z } from "zod";
import { getInsights, insightsQuery, type Insights } from "@/server/analytics/insights";
import { parse, respond, InvalidInput } from "@/server/http";

export function GET(request: Request) {
  return respond(z.custom<Insights>(), (repo) =>
    getInsights(repo, parse(insightsQuery, insightsScope(request))),
  );
}

function insightsScope(request: Request) {
  const q = archiveQuery(request);
  if (
    new URL(request.url).searchParams.getAll("yearRange").length > 1 ||
    (q.year && q.yearRange)
  )
    throw new InvalidInput("年份条件冲突");
  if (q.year) q.yearRange = q.year;
  return q;
}
