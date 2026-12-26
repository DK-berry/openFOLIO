import { checkLookup, lookupQuery } from "@/server/library-session";
import {archiveQuery} from "@/server/analytics/backfill-status";
import { z } from "zod";
import { parse, respond } from "@/server/http";
import { radarCounts } from "@/shared/radar-feed-contract";
import { feedFilters } from "../filters";

const filters = feedFilters.extend({
  groupDirections: z.literal("1").optional(),
  groupStatuses: z.literal("1").optional(),
});

export async function GET(request: Request) {
  const rejected=checkLookup(request);
  if (rejected) return rejected;
  return respond(radarCounts, (repo) => {
    const { groupDirections, groupStatuses, ...scope } = parse(
      filters,
      { ...archiveQuery(request), ...lookupQuery(request) },
    );
    return repo.radarFeed.count(
      scope,
      Boolean(groupDirections),
      Boolean(groupStatuses),
    );
  });
}
