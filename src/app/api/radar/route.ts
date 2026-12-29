import { checkLookup, lookupQuery } from "@/server/library-session";
import {archiveQuery} from "@/server/analytics/backfill-status";
import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { ArrivalTagSchema } from "@/server/deadlines/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  interleavesArchiveDirections,
  prioritizesFreshLatest,
} from "@/server/db/radar-feed";
import { storedRadarList } from "@/server/db/publication-links";
import { respond, body, parse } from "@/server/http";
import { radarItem, radarInput } from "@/shared";
import { RADAR_PAGE_SIZE } from "@/shared/radar-feed-contract";
import { feedFilters } from "./filters";

const taggedList = z.array(
  storedRadarList.element.extend({ arrivalTag: ArrivalTagSchema }),
);
const position = z.tuple([
  z.number(),
  z.number(),
  z.string(),
  z.string(),
  z.string(),
]);
const continuation = z.object({
  position,
  affinities: z.array(z.tuple([z.string(), z.number().min(-1).max(1)])),
  interests: z
    .array(z.tuple([z.string(), z.number().min(-1).max(1)]))
    .max(64)
    .optional(),
});
const filters = feedFilters.extend({
  arrivalTag: z.literal("1").optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
  cursor: z.string().max(8192).optional(),
});

function decodeCursor(cursor: string) {
  try {
    return JSON.parse(
      inflateRawSync(Buffer.from(cursor, "base64url"), {
        maxOutputLength: 256_000,
      }).toString("utf8"),
    );
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const rejected=checkLookup(request);
  if (rejected) return rejected;
  let meta: unknown;
  return respond(taggedList, (repo) => {
    const { cursor, limit, arrivalTag, ...scope } = parse(
      filters,
      { ...archiveQuery(request), ...lookupQuery(request) },
    );
    const pageSize =
      limit ?? (cursor || scope.relevance ? RADAR_PAGE_SIZE : undefined);
    const key = createHash("sha256")
      .update(
        JSON.stringify({
          ...scope,
          pageSize,
          ...(interleavesArchiveDirections(scope) && {
            order: "direction-rounds",
          }),
          ...(prioritizesFreshLatest(scope) && {
            order: "fresh-latest",
          }),
        }),
      )
      .digest("base64url")
      .slice(0, 16);
    // Freeze affinity weights for this traversal so saves and dismissals do
    // not reorder its remaining papers across the cursor boundary.
    const after = cursor
      ? parse(z.tuple([z.literal(key), continuation]), decodeCursor(cursor))[1]
      : undefined;
    const result = repo.radarFeed.page(scope, pageSize, after);
    meta = {
      ...result.meta,
      nextCursor: result.next
        ? deflateRawSync(JSON.stringify([key, result.next])).toString(
            "base64url",
          )
        : null,
    };
    // Existing /triage clients use a strict response schema.
    if (!arrivalTag) return result.items;
    const tags = repo.db.all<{ id: string; arrival_tag: string }>(sql`
      SELECT id, arrival_tag FROM radar_items
      WHERE arrival_tag IS NOT NULL AND id IN (
        SELECT value FROM json_each(${JSON.stringify(result.items.map((item) => item.id))})
      )
    `);
    const byId = new Map(tags.map((row) => [row.id, row.arrival_tag]));
    return result.items.map((item) =>
      byId.has(item.id) ? { ...item, arrivalTag: byId.get(item.id) } : item,
    );
  }).then((response) => {
    if (response.ok)
      response.headers.set("X-Folio-Feed-Meta", JSON.stringify(meta));
    return response;
  });
}

export function POST(request: Request) {
  return respond(
    radarItem,
    async (repo) => repo.addRadar(await body(request, radarInput)),
    201,
  );
}
