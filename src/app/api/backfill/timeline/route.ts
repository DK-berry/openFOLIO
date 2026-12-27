import { checkBrowserLibrary } from "@/server/library-session";
import { archiveYearsQuery } from "@/shared/backfill-range";
import { archiveQuery } from "@/server/analytics/backfill-status";
import {
  backfillOverviewQuery,
  backfillTimelineOverview,
} from "@/shared/backfill-timeline";
import { getBackfillTimelineOverview } from "@/server/analytics/backfill-timeline";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { backfillTimeline, backfillTimelineItem, id } from "@/shared";
import { InvalidInput, parse, respond } from "@/server/http";

const filters = z.object({
  year: z
    .string()
    .regex(/^(?:\d{4}|classic)$/)
    .optional(),
  directionId: id.optional(),
  venueId: id.optional(),
  years: archiveYearsQuery.optional(),
  yearFrom: z
    .string()
    .regex(/^\d{4}$/)
    .optional(),
  yearTo: z
    .string()
    .regex(/^\d{4}$/)
    .optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(5000).optional(),
});

const cursorSchema = z.tuple([z.number(), z.string().nullable(), id]);
const maxPageBytes = 1_950_000;

function decodeCursor(encoded: string) {
  if (!/^[\w-]{1,512}$/.test(encoded)) throw new InvalidInput("时间线游标无效");
  try {
    return cursorSchema.parse(
      JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")),
    );
  } catch {
    throw new InvalidInput("时间线游标无效");
  }
}

type TimelineItem = z.infer<typeof backfillTimelineItem>;
type TimelineRow = Omit<
  TimelineItem,
  | "authors"
  | "matchedDirectionIds"
  | "matchedScholarIds"
  | "classic"
  | "publicationDate"
  | "entryScore"
  | "externalUrl"
  | "venueTier"
> & {
  publicationDate: string | null;
  externalUrl: string | null;
  venueTier: string | null;
  entryScore: number;
  firstAuthor: string | null;
  directions: string;
  scholars: string;
  isClassic: number;
};

export async function GET(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  const url = new URL(request.url);
  if (url.searchParams.get("mode") === "overview")
    return respond(backfillTimelineOverview, (repo) =>
      getBackfillTimelineOverview(
        repo,
        parse(backfillOverviewQuery, archiveQuery(request)),
      ),
    );
  let next: TimelineRow | undefined;
  const response = await respond(backfillTimeline, ({ db }) => {
    const { year, years, yearFrom, yearTo, directionId, venueId, cursor, limit } =
      parse(filters, archiveQuery(request));
    const pageSize = limit ?? (cursor ? 5000 : undefined);
    const [score, previousDate, previousId] = cursor ? decodeCursor(cursor) : [];
    const date = sql`coalesce(nullif(e.publication_date, ''), i.published_at)`;
    const directionList = sql`coalesce(e.direction_ids_json, i.matched_direction_ids_json)`;
    const rows = db.all<TimelineRow>(sql`
      SELECT i.id, i.title, json_extract(i.authors_json, '$[0]') AS firstAuthor,
        i.venue_id AS venueId, i.published_at AS publishedAt, e.publication_date AS publicationDate,
        i.citation_count AS citationCount, i.ai_score AS aiScore, e.score AS entryScore,
        CASE WHEN i.external_url LIKE 'https://%' OR i.external_url LIKE 'http://%' THEN i.external_url END AS externalUrl,
        i.venue_tier AS venueTier,
        ${directionList} AS directions, e.scholar_ids_json AS scholars,
        i.triage_status AS triageStatus, e.classic AS isClassic
      FROM radar_entries AS e JOIN radar_items AS i ON i.id = e.radar_item_id
      WHERE e.stream = 'backfill'
        ${
          year === "classic"
            ? sql`AND e.classic = 1`
            : year
              ? sql`AND ${date} >= ${year} AND ${date} < ${year + "\uffff"}`
              : sql.empty()
        }
        ${years ? sql`AND CAST(substr(${date},1,4) AS INTEGER) IN (SELECT value FROM json_each(${JSON.stringify(years)}))` : sql.empty()}
        ${yearFrom ? sql`AND ${date} >= ${yearFrom}` : sql.empty()}
        ${yearTo ? sql`AND ${date} < ${yearTo + "\uffff"}` : sql.empty()}
        ${
          directionId
            ? sql`AND EXISTS (
          SELECT 1 FROM json_each(${directionList}) WHERE value = ${directionId}
        )`
            : sql.empty()
        }
        ${venueId ? sql`AND i.venue_id = ${venueId}` : sql.empty()}
        ${
          cursor
            ? sql`AND (
          e.score < ${score}
          OR (e.score = ${score} AND (
            (e.publication_date IS ${previousDate} AND e.radar_item_id > ${previousId})
            OR (${previousDate} IS NOT NULL AND (e.publication_date < ${previousDate} OR e.publication_date IS NULL))
          ))
        )`
            : sql.empty()
        }
      ORDER BY e.score DESC, e.publication_date DESC, e.radar_item_id
      ${pageSize ? sql`LIMIT ${pageSize + 1}` : sql.empty()}
    `);
    const items: TimelineItem[] = [];
    let bytes = Buffer.byteLength('{"items":[]}');
    for (const row of rows) {
      const {
        firstAuthor,
        directions,
        scholars,
        isClassic,
        publicationDate,
        entryScore,
        externalUrl,
        venueTier,
        ...item
      } = row;
      const projected: TimelineItem = {
        ...item,
        authors: firstAuthor ? [firstAuthor] : [],
        matchedDirectionIds: JSON.parse(directions) as string[],
        ...(scholars !== "[]" && {
          matchedScholarIds: JSON.parse(scholars) as string[],
        }),
        ...(isClassic === 1 && { classic: true as const }),
        ...(publicationDate &&
          publicationDate !== item.publishedAt && { publicationDate }),
        ...(entryScore !== item.aiScore && { entryScore }),
        ...(externalUrl && { externalUrl }),
        ...(venueTier && { venueTier }),
      };
      if (pageSize) {
        bytes +=
          Buffer.byteLength(JSON.stringify(projected)) + Number(items.length > 0);
        if (items.length === pageSize || (items.length > 0 && bytes > maxPageBytes)) {
          next = rows[items.length - 1];
          break;
        }
      }
      items.push(projected);
    }
    return { items };
  });
  if (next && response.ok) {
    url.searchParams.set(
      "cursor",
      Buffer.from(
        JSON.stringify([next.entryScore, next.publicationDate, next.id]),
      ).toString("base64url"),
    );
    response.headers.set("Link", `<${url.pathname}${url.search}>; rel="next"`);
  }
  return response;
}
