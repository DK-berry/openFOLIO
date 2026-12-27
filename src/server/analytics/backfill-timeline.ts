import { dataRevision } from "../db/read-model";
import { yearWindow } from "../db/radar-feed";
import { sql } from "drizzle-orm";
import {
  type BackfillOverviewQuery,
  type BackfillTimelineOverview,
} from "@/shared/backfill-timeline";
import {
  buildEvolutionTimelineLayout,
  resolveTimelineAxisMode,
  type TimelineInputItem,
} from "@/components/backfill/evolution-timeline-layout";
import type { Repository } from "@/server/db";

function foldAuthorName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const openAlexKey = (value: string) =>
  value.replace(/^https?:\/\/openalex\.org\//i, "").trim();

type FollowedScholar = {
  id: string;
  openAlexId: string;
  displayName: string;
  displayNameZh: string | null;
};

function followedAuthorLookup(scholars: FollowedScholar[]) {
  const names = new Set<string>();
  const bySurname = new Map<
    string,
    { first: string; middle?: string; keys: string[] }[]
  >();
  for (const scholar of scholars) {
    const name = foldAuthorName(scholar.displayName);
    names.add(name);
    if (scholar.displayNameZh) names.add(foldAuthorName(scholar.displayNameZh));
    const [first, ...rest] = name.split(" ");
    const surname = rest.pop();
    if (!first || !surname) continue;
    const matches = bySurname.get(surname) ?? [];
    matches.push({
      first,
      middle: rest[0]?.[0],
      keys: [openAlexKey(scholar.openAlexId), openAlexKey(scholar.id)],
    });
    bySurname.set(surname, matches);
  }
  const cache = new Map<string, { exact: boolean; possible: string[] }>();
  return (raw: string | null, scholarIds: string | null) => {
    if (!raw || !names.size) return false;
    let match = cache.get(raw);
    if (!match) {
      const name = foldAuthorName(raw);
      const [first, ...rest] = name.split(" ");
      const surname = rest.pop();
      match = { exact: !!name && names.has(name), possible: [] };
      if (first && surname && !match.exact) {
        // Keep the same nickname and initials rules as the full timeline.
        for (const scholar of bySurname.get(surname) ?? []) {
          const prefix =
            first.startsWith(scholar.first) || scholar.first.startsWith(first);
          if (
            first === scholar.first ||
            (prefix && first.length >= 3 && scholar.first.length >= 3)
          ) {
            match.exact = true;
            break;
          }
          if (!prefix || (first.length !== 1 && scholar.first.length !== 1)) continue;
          if (scholar.middle && rest[0] && scholar.middle !== rest[0][0]) continue;
          if (surname.length >= 4) {
            match.exact = true;
            break;
          }
          match.possible.push(...scholar.keys);
        }
      }
      cache.set(raw, match);
    }
    return (
      match.exact ||
      (!!match.possible.length &&
        !!scholarIds &&
        (JSON.parse(scholarIds) as string[]).some((id) =>
          match.possible.includes(openAlexKey(id)),
        ))
    );
  };
}

type LightRow = {
  id: string;
  date: string | null;
  citationCount: number | null;
  entryScore: number;
  triageStatus: "new" | "saved" | "dismissed" | "snoozed";
  classic: number;
  directions: string;
  scholarIds: string | null;
  firstAuthor: string | null;
};

type NodeDetail = {
  id: string;
  title: string;
  firstAuthor: string | null;
  venueId: string | null;
  venueAbbr: string | null;
  publishedAt: string | null;
  aiScore: number | null;
  scholarIds: string;
  externalUrl: string | null;
  venueTier: string | null;
};

const layouts = new WeakMap<
  Repository,
  { version: number; results: Map<string, BackfillTimelineOverview> }
>();
export function getBackfillTimelineOverview(
  repo: Repository,
  query: BackfillOverviewQuery,
) {
  if (repo.client.inTransaction) return layout(repo, query);
  const version = dataRevision(repo.client);
  let cache = layouts.get(repo);
  if (cache?.version !== version) {
    cache = { version, results: new Map() };
    layouts.set(repo, cache);
  }
  const key = JSON.stringify(query);
  const cached = cache.results.get(key);
  if (cached) return cached;
  const result = layout(repo, query);
  if (cache.results.size >= 12)
    cache.results.delete(cache.results.keys().next().value!);
  cache.results.set(key, result);
  return result;
}

function layout(
  { db }: Repository,
  { year, years, yearFrom, yearTo, venueId, directionId }: BackfillOverviewQuery,
): BackfillTimelineOverview {
  return db.transaction((tx) => {
    const followed = tx.all<FollowedScholar>(sql`
      SELECT id, open_alex_id AS openAlexId, display_name AS displayName, display_name_zh AS displayNameZh
      FROM scholars WHERE followed_at IS NOT NULL
    `);
    const date = sql`e.effective_date`;
    const window = yearWindow(years);
    const lower = year && year !== "classic" ? year : yearFrom;
    const rows = tx.all<LightRow>(sql`
      SELECT e.id, ${date} AS date, e.citation_count AS citationCount,
        e.score AS entryScore, e.triage_status AS triageStatus, e.classic,
        e.direction_ids_json AS directions,
        ${followed.length ? sql`e.scholar_ids_json` : sql`NULL`} AS scholarIds,
        ${followed.length ? sql`e.first_author` : sql`NULL`} AS firstAuthor
      FROM radar_feed_facts e
      WHERE e.stream = 'backfill'
        ${
          year === "classic"
            ? sql`AND e.classic = 1`
            : year
              ? sql`AND ${date} >= ${year} AND ${date} < ${year + "\uffff"}`
              : sql.empty()
        }
        ${window ? sql`AND ${date} >= ${window.lo} AND ${date} < ${window.hi}` : sql.empty()}
        ${lower ? sql`AND (e.publication_date >= ${lower} OR nullif(trim(e.publication_date), '') IS NULL)` : sql.empty()}
        ${years ? sql`AND CAST(substr(${date},1,4) AS INTEGER) IN (SELECT value FROM json_each(${JSON.stringify(years)}))` : sql.empty()}
        ${yearFrom ? sql`AND ${date} >= ${yearFrom}` : sql.empty()}
        ${yearTo ? sql`AND ${date} < ${yearTo + "\uffff"}` : sql.empty()}
        ${venueId ? sql`AND e.venue_id = ${venueId}` : sql.empty()}
      ORDER BY e.score DESC, e.publication_date DESC, e.id
    `);
    const directionsByList = new Map<string, { ids: string[]; count: number }>();
    const items: (TimelineInputItem & { row: LightRow })[] = [];
    const isFollowedAuthor = followedAuthorLookup(followed);
    for (const row of rows) {
      let directions = directionsByList.get(row.directions);
      if (!directions) {
        directions = { ids: JSON.parse(row.directions) as string[], count: 0 };
        directionsByList.set(row.directions, directions);
      }
      directions.count++;
      if (directionId && !directions.ids.includes(directionId)) continue;
      items.push({
        id: row.id,
        publicationDate: row.date,
        citationCount: row.citationCount,
        entryScore: row.entryScore,
        triageStatus: row.triageStatus,
        classic: Boolean(row.classic),
        matchedDirectionIds: directions.ids,
        row,
      });
    }

    const directionCounts = new Map<string, number>();
    for (const { ids, count } of directionsByList.values()) {
      for (const id of new Set(ids))
        directionCounts.set(id, (directionCounts.get(id) ?? 0) + count);
    }

    const axisMode =
      years && years.length > 1
        ? { kind: "multi_year" as const, years }
        : resolveTimelineAxisMode(
            years ? String(years[0]) : year,
            yearFrom && yearTo ? [Number(yearFrom), Number(yearTo)] : undefined,
          );
    const { plottedNodes, columnStats } = buildEvolutionTimelineLayout({
      items,
      axisMode,
      isFollowed: ({ row }) => isFollowedAuthor(row.firstAuthor, row.scholarIds),
    });
    const details = plottedNodes.length
      ? tx.all<NodeDetail>(sql`
      SELECT i.id, i.title, json_extract(i.authors_json, '$[0]') AS firstAuthor,
        i.venue_id AS venueId, v.abbr AS venueAbbr, i.published_at AS publishedAt,
        i.ai_score AS aiScore, i.venue_tier AS venueTier, e.scholar_ids_json AS scholarIds,
        CASE WHEN i.external_url LIKE 'https://%' OR i.external_url LIKE 'http://%' THEN i.external_url END AS externalUrl
      FROM radar_items i
      JOIN radar_entries e ON e.radar_item_id = i.id AND e.stream = 'backfill'
      LEFT JOIN venues v ON v.id = i.venue_id
      WHERE i.id IN (${sql.join(
        plottedNodes.map(({ item }) => sql`${item.id}`),
        sql`, `,
      )})
    `)
      : [];
    const byId = new Map(details.map((detail) => [detail.id, detail]));
    return {
      mode: "overview",
      axisMode,
      columnStats,
      directionCounts: Object.fromEntries(directionCounts),
      nodes: plottedNodes.map(
        ({ item, x, y, r, year, month, priority, hasFollowedAuthor }) => {
          const { firstAuthor, externalUrl, venueTier, scholarIds, ...detail } =
            byId.get(item.id)!;
          const { date, citationCount, entryScore, triageStatus, classic } = item.row;
          return {
            x,
            y,
            r,
            year,
            month,
            priority,
            hasFollowedAuthor,
            item: {
              ...detail,
              authors: firstAuthor ? [firstAuthor] : [],
              citationCount,
              triageStatus,
              matchedDirectionIds: item.matchedDirectionIds,
              ...(date && date !== detail.publishedAt && { publicationDate: date }),
              ...(entryScore !== detail.aiScore && { entryScore }),
              ...(classic && { classic: true as const }),
              ...(externalUrl && { externalUrl }),
              ...(venueTier && { venueTier }),
              ...(scholarIds &&
                scholarIds !== "[]" && {
                  matchedScholarIds: JSON.parse(scholarIds) as string[],
                }),
            },
          };
        },
      ),
    };
  });
}
