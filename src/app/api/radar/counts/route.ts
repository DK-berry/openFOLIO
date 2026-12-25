import {archiveQuery} from "@/server/analytics/backfill-status";
import { z } from "zod";
import { parse, respond } from "@/server/http";
import { radarCounts } from "@/shared/radar-feed-contract";
import { feedFilters } from "../filters";

const filters = feedFilters.extend({
  groupDirections: z.literal("1").optional(),
  groupStatuses: z.literal("1").optional(),
});

export function GET(request: Request) {
  return respond(radarCounts, (repo) => {
    const { groupDirections, groupStatuses, ...scope } = parse(
      filters,
      archiveQuery(request),
    );
    return repo.radarFeed.count(
      scope,
      Boolean(groupDirections),
      Boolean(groupStatuses),
    );
  });
}
