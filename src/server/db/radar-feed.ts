import { dataRevision, fieldCandidates, projectionRevision } from "./read-model";
import type Database from "better-sqlite3";
import { eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { AuthorProfile, RadarFeedItem } from "@/shared";
import { CURATED_THRESHOLD } from "@/shared/radar-feed-contract";
import {
  getFrozenInterestSnapshot,
  scoreCandidateFromFrozen,
  type FrozenInterestTuple,
} from "../interests/ranking";
import { papers, radarEntries, radarItems, scholars } from "./schema";

function scholarName(name: string) {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function scholarOpenAlexId(id: string | null) {
  const normalized = id
    ?.trim()
    .replace(/^https?:\/\/openalex\.org\//i, "")
    .toUpperCase();
  return normalized && /^A\d+$/.test(normalized) ? normalized : "";
}

function radarAffiliationLookup(db: BetterSQLite3Database) {
  const byId = new Map<string, string>();
  const byName = new Map<string, string | null>();
  const openAlexIdByName = new Map<string, string | null>();
  const rows = db
    .select({
      id: scholars.openAlexId,
      name: scholars.displayName,
      affiliation: scholars.affiliation,
    })
    .from(scholars)
    .where(isNotNull(scholars.affiliation))
    .all();
  for (const row of rows) {
    const affiliation = row.affiliation?.trim();
    if (!affiliation) continue;
    const id = scholarOpenAlexId(row.id);
    if (id) byId.set(id, affiliation);
    const name = scholarName(row.name);
    if (!name) continue;
    const previous = byName.get(name);
    byName.set(
      name,
      previous === undefined || previous === affiliation ? affiliation : null,
    );
    const previousId = openAlexIdByName.get(name);
    const nextId = id || null;
    openAlexIdByName.set(
      name,
      previousId === undefined || previousId === nextId ? nextId : null,
    );
  }
  const matchByName = (name: string) => {
    const key = scholarName(name);
    const affiliation = key ? byName.get(key) : undefined;
    return affiliation
      ? { affiliation, openAlexId: openAlexIdByName.get(key) ?? null }
      : undefined;
  };
  const matchProfile = (profile: AuthorProfile) => {
    const id = scholarOpenAlexId(profile.openAlexId);
    const affiliation = byId.get(id) ?? byName.get(scholarName(profile.name));
    if (!affiliation) return undefined;
    return {
      affiliation,
      openAlexId: byId.has(id)
        ? id
        : (openAlexIdByName.get(scholarName(profile.name)) ?? null),
    };
  };
  const fillProfile = (profile: AuthorProfile) => {
    if (profile.affiliation?.trim()) return profile;
    const match = matchProfile(profile);
    return match ? { ...profile, affiliation: match.affiliation } : profile;
  };
  return {
    project(item: {
      authors: string[];
      authorProfiles?: AuthorProfile[] | null;
    }): AuthorProfile[] | undefined {
      const profiles = item.authorProfiles ?? [];
      if (profiles.length) {
        let changed = false;
        const filled = profiles.map((profile) => {
          const next = fillProfile(profile);
          if (next !== profile) changed = true;
          return next;
        });
        return changed ? filled : undefined;
      }
      const authors = item.authors ?? [];
      if (!authors.length) return undefined;
      const positions = authors.length > 1 ? [0, authors.length - 1] : [0];
      const projected: AuthorProfile[] = [];
      for (const index of positions) {
        const name = authors[index]?.trim();
        if (!name) continue;
        const match = matchByName(name);
        if (!match) continue;
        projected.push({
          name,
          openAlexId: match.openAlexId,
          orcid: null,
          affiliation: match.affiliation,
          position: index === 0 ? "first" : "last",
          isCorresponding: false,
        });
      }
      return projected.length ? projected : undefined;
    },
  };
}

function withRadarAffiliations<
  T extends { authors: string[]; authorProfiles: AuthorProfile[] },
>(row: T, lookup: ReturnType<typeof radarAffiliationLookup>): T {
  const authorProfiles = lookup.project(row);
  return authorProfiles ? { ...row, authorProfiles } : row;
}

export type RadarFeedFilters = {
  stream: "latest" | "backfill" | "all";
  year?: string;
  years?: number[];
  yearFrom?: number;
  yearTo?: number;
  directionId?: string;
  venueId?: string;
  status?: RadarFeedItem["triageStatus"];
  minScore?: number;
  q?: string;
  fields?: boolean;
  curated?: boolean;
  relevance?: "low";
  includeUnscored?: boolean;
  itemScore?: boolean;
};

export function interleavesArchiveDirections(filters: RadarFeedFilters) {
  return (
    filters.stream === "backfill" &&
    (!filters.status || filters.status === "new") &&
    !filters.directionId &&
    !filters.year &&
    !filters.years &&
    !filters.yearFrom &&
    !filters.yearTo
  );
}

export function prioritizesFreshLatest(filters: RadarFeedFilters) {
  return filters.stream === "latest" && (!filters.status || filters.status === "new");
}

type Position = [rank: number, score: number, date: string, day: string, id: string];
type Affinities = [string, number][];
type Continuation = {
  position: Position;
  affinities: Affinities;
  interests?: FrozenInterestTuple[];
};
type RankedRow = {
  id: string;
  entry_id: string | null;
  rank: number;
  base: number;
  date: string;
  day: string;
};

const comma = sql`, `;
const conjunction = sql` AND `;
const statuses = sql`i.triage_status IN ('saved', 'dismissed')`;

// The discrete-year API accepts four-digit prefixes, including arbitrary
// suffixes. Bound its exact CAST/IN check by one index range.
export function yearWindow(years?: number[]) {
  if (years?.length && years.every((y) => Number.isInteger(y) && y >= 1000 && y < 9999))
    return { lo: String(Math.min(...years)), hi: String(Math.max(...years) + 1) };
}

export function radarFeedSource(
  filters: RadarFeedFilters,
  latestSince: string,
  matches?: string[],
  prefilter?: string[],
) {
  const { stream, year, years, yearFrom, yearTo, venueId, directionId, status, q } =
    filters;
  const archiveOverlay =
    stream === "all" && Boolean(year || years || yearFrom || yearTo);
  const entry = stream !== "all" || archiveOverlay;
  const range =
    year && year !== "classic"
      ? [year, `${year}\uffff`]
      : [yearFrom?.toString(), yearTo ? `${yearTo}\uffff` : undefined];
  // The legacy all stream overlays matching archive metadata, but keeps the
  // original item ranking and uses legacy metadata outside the requested year.
  const archiveConditions = [sql`e.stream = 'backfill'`, sql`e.radar_item_id = i.id`];
  if (years)
    archiveConditions.push(
      sql`CAST(substr(e.publication_date,1,4) AS INTEGER) IN (SELECT value FROM json_each(${JSON.stringify(years)}))`,
    );
  if (range[0]) archiveConditions.push(sql`e.publication_date >= ${range[0]}`);
  if (range[1]) archiveConditions.push(sql`e.publication_date < ${range[1]}`);
  const narrow = stream !== "all" && (!q || matches !== undefined);
  const meta = narrow ? sql`i` : sql`e`;
  // For a direction-only lookup, start at its distinct postings instead of
  // checking every row in feed_status. Keep feed_date/venue seeks available.
  const byDirection = narrow && directionId && !range[0] && !range[1] && !years && !venueId && !matches;
  const from = narrow
    ? byDirection
      ? sql`radar_feed_directions d CROSS JOIN radar_feed_facts i ON i.id=d.item_id AND i.stream=d.stream`
      : sql`radar_feed_facts i`
    : archiveOverlay
      ? sql`radar_items i LEFT JOIN radar_entries e ON ${sql.join(archiveConditions, conjunction)}`
      : stream === "all"
        ? sql`radar_items i`
        : sql`radar_entries e JOIN radar_items i ON i.id = e.radar_item_id`;
  const where: SQL[] = [];
  if (stream !== "all") where.push(sql`${meta}.stream = ${stream}`);
  if (stream === "latest") where.push(sql`${meta}.day >= ${latestSince}`);

  const directions = narrow
    ? sql`i.direction_ids_json`
    : entry
      ? sql`coalesce(${meta}.direction_ids_json, i.matched_direction_ids_json)`
      : sql`i.matched_direction_ids_json`;
  const score =
    narrow && !filters.itemScore
      ? sql`i.score`
      : entry && !filters.itemScore
        ? sql`coalesce(${meta}.score, i.ai_score, 0)`
        : sql`coalesce(i.ai_score, 0)`;
  const unscored = sql`(i.ai_score IS NULL AND ${score} = 0)`;
  const effectiveDate = narrow
    ? sql`i.effective_date`
    : entry
      ? sql`coalesce(nullif(trim(${meta}.publication_date), ''), trim(i.published_at))`
      : sql`trim(i.published_at)`;
  if (years) {
    const window = narrow && yearWindow(years);
    if (window) where.push(sql`${effectiveDate} >= ${window.lo} AND ${effectiveDate} < ${window.hi}`);
    where.push(
      sql`CAST(substr(${effectiveDate},1,4) AS INTEGER) IN (SELECT value FROM json_each(${JSON.stringify(years)}))`,
    );
  }
  if (year === "classic") where.push(entry ? sql`${meta}.classic = 1` : sql`0`);
  if (range[0] || range[1]) {
    const inRange = (column: SQL) =>
      sql.join(
        [
          ...(range[0] ? [sql`${column} >= ${range[0]}`] : []),
          ...(range[1] ? [sql`${column} < ${range[1]}`] : []),
        ],
        conjunction,
      );
    if (narrow && range[0]) {
      // A nonblank date with leading spaces failed the original raw lower
      // bound. Preserve that rule *after* seeking to the effective-date range.
      where.push(inRange(effectiveDate));
      where.push(sql`(i.publication_date >= ${range[0]} OR nullif(trim(i.publication_date), '') IS NULL)`);
    } else {
      // Legacy overlay and unpaired upper bounds retain their original rules.
      where.push(
        entry
          ? sql`((${inRange(sql`${meta}.publication_date`)}) OR (nullif(trim(${meta}.publication_date), '') IS NULL AND ${inRange(effectiveDate)}))`
          : inRange(effectiveDate),
      );
    }
  }
  if (venueId) where.push(sql`i.venue_id = ${venueId}`);
  if (status) where.push(sql`i.triage_status = ${status}`);
  if (byDirection) where.push(sql`d.direction_id = ${directionId}`);
  else if (directionId && narrow)
    where.push(
      sql`i.id IN (SELECT item_id FROM radar_feed_directions WHERE stream=${stream} AND direction_id=${directionId})`,
    );
  else if (directionId)
    where.push(
      sql`EXISTS (SELECT 1 FROM json_each(${directions}) WHERE value = ${directionId})`,
    );
  if (filters.relevance === "low") {
    where.push(sql`${score} < ${CURATED_THRESHOLD} AND NOT ${unscored}`);
  }
  if (filters.minScore !== undefined) {
    const minimum = sql`${score} >= ${filters.minScore}`;
    where.push(filters.includeUnscored ? sql`(${minimum} OR ${unscored})` : minimum);
  }
  if (prefilter)
    where.push(
      sql`e.id IN (SELECT value FROM json_each(${JSON.stringify(prefilter)}))`,
    );
  if (matches)
    where.push(sql`i.id IN (SELECT value FROM json_each(${JSON.stringify(matches)}))`);
  else if (q && filters.fields) {
    const columns = [
      sql`i.title`,
      sql`i.abstract`,
      sql`i.doi`,
      sql`i.arxiv_id`,
      sql`i.ai_tldr`,
      sql`i.venue_full_name`,
    ];
    if (entry) columns.push(sql`e.recommend_reason`);
    const term = q.toLowerCase();
    const contains = (column: SQL) => sql`instr(radar_lower(${column}), ${term}) > 0`;
    const matches = [
      ...columns.map(contains),
      sql`EXISTS (SELECT 1 FROM json_each(i.authors_json) WHERE ${contains(sql`value`)})`,
      sql`EXISTS (SELECT 1 FROM json_each(i.author_profiles_json) WHERE ${contains(sql`json_extract(value, '$.affiliation')`)})`,
      sql`EXISTS (SELECT 1 FROM venues v WHERE v.id = i.venue_id AND (${contains(sql`v.abbr`)} OR ${contains(sql`v.full_name`)}))`,
    ];
    where.push(sql`(${sql.join(matches, sql` OR `)})`);
  } else if (q) {
    const terms = q.match(/[\p{L}\p{N}]+/gu);
    // Preserve the external API's literal FTS prefixes.
    where.push(
      terms
        ? sql`i.id IN (SELECT id FROM radar_items_fts WHERE radar_items_fts MATCH ${terms.map((term) => `"${term}"*`).join(" AND ")})`
        : sql`0`,
    );
  }
  const predicate = where.length ? sql.join(where, conjunction) : undefined;
  return {
    from,
    predicate,
    where: predicate ? sql`WHERE ${predicate}` : sql``,
    directions,
    score,
    unscored,
    entry,
  };
}

const baseOrder = sql`base DESC, date DESC, day DESC, id ASC`;
const rankedOrder = sql`rank DESC, ${baseOrder}`;

export function createRadarFeed(
  db: BetterSQLite3Database,
  client: Database.Database,
  shanghaiDay: (date: number) => string,
) {
  client.function("radar_lower", { deterministic: true }, (value) =>
    typeof value === "string" ? value.toLowerCase() : null,
  );

  type Lookups = {
    version: string | number;
    histories: Map<string, ReturnType<typeof getHistory>>;
    scholars?: ReturnType<typeof radarAffiliationLookup>;
    interests?: FrozenInterestTuple[];
  };
  let cached: Lookups | undefined;
  // Read the version inside the same snapshot as the ranking inputs.
  function lookups(nested: boolean) {
    const version = projectionRevision(client, "version", nested);
    if (cached?.version !== version) cached = { version, histories: new Map() };
    return cached;
  }

  function detail(id: string) {
    const nested = client.inTransaction;
    return db.transaction(() => {
      const row = db.select().from(radarItems).where(eq(radarItems.id, id)).get();
      if (!row || (!row.authorProfiles?.length && !row.authors?.length)) return row;
      return withRadarAffiliations(row, lookups(nested).scholars ??= radarAffiliationLookup(db));
    });
  }

  function getHistory(stream: RadarFeedFilters["stream"], latestSince: string) {
    const { from, predicate, directions } = radarFeedSource({ stream }, latestSince);
    const history = sql`${from} WHERE ${predicate ? sql`${predicate} AND ${statuses}` : statuses}`;
    const tallies = db.all<{
      kind: string;
      key: string | null;
      status: string;
      n: number;
    }>(sql`
      WITH history AS MATERIALIZED (
        SELECT i.triage_status status, i.venue_id venue, ${directions} directions FROM ${history}
      )
      SELECT 'total' kind, NULL key, status, count(*) n FROM history GROUP BY status
      UNION ALL
      SELECT 'venue', venue, status, count(*) FROM history WHERE venue IS NOT NULL GROUP BY venue, status
      UNION ALL
      SELECT 'direction', value, status, count(*) FROM history, json_each(directions) WHERE value <> '' GROUP BY value, status
    `);
    const counts = new Map<string, { saved: number; dismissed: number }>();
    for (const { kind, key, status, n } of tallies) {
      const name = `${kind}:${key ?? ""}`;
      const tally = counts.get(name) ?? { saved: 0, dismissed: 0 };
      if (status === "saved") tally.saved = n;
      else tally.dismissed = n;
      counts.set(name, tally);
    }
    const { saved: savedCount, dismissed: dismissedCount } = counts.get("total:") ?? {
      saved: 0,
      dismissed: 0,
    };
    const personalized = savedCount + dismissedCount > 0;
    const affinities: Affinities = [];
    for (const [key, { saved, dismissed }] of counts) {
      if (key !== "total:" && saved !== dismissed) {
        affinities.push([key, (saved - dismissed) / (saved + dismissed + 2)]);
      }
    }
    return { meta: { savedCount, dismissedCount, personalized }, affinities };
  }

  function search(filters: RadarFeedFilters, latestSince: string) {
    const { stream, q, fields } = filters;
    if (!q || stream === "all") return;
    const ids = fields ? fieldCandidates(client, q.toLowerCase()) : undefined;
    const source = radarFeedSource({ stream, q, fields }, latestSince, undefined, ids);
    return db
      .all<{ id: string }>(sql`SELECT i.id FROM ${source.from} ${source.where}`)
      .map((row) => row.id);
  }

  function count(
    filters: RadarFeedFilters,
    groupDirections = false,
    groupStatuses = false,
  ) {
    return db.transaction(() => {
      const since = shanghaiDay(Date.now() - 29 * 86400_000);
      const source = radarFeedSource(filters, since, search(filters, since));
      // Counts can be refreshed without rebuilding any pages or replacing the
      // affinity snapshot held by their continuation cursors.
      const groups = groupStatuses ? db.all<{
        status: string; n: number; gems: number; unscored: number;
      }>(sql`
        SELECT i.triage_status status, count(*) n,
          count(*) FILTER (WHERE ${source.score} >= ${CURATED_THRESHOLD}) gems,
          count(*) FILTER (WHERE ${source.unscored}) unscored
        FROM ${source.from} ${source.where} GROUP BY status
      `) : undefined;
      const fresh = groups?.find((group) => group.status === "new");
      const filtered = filters.year || filters.years || filters.yearFrom || filters.directionId || filters.venueId;
      return {
        ...(filters.stream === "backfill" && {
          totalAll: db.get<{ n: number }>(
            sql`SELECT count(*) n FROM radar_entries WHERE stream='backfill'`,
          )!.n,
        }),
        total: db.get<{ n: number }>(
          sql`SELECT count(*) n FROM ${source.from} ${source.where}`,
        )!.n,
        directions:
          groupDirections && filters.stream !== "all"
            ? db.all<{ id: string; count: number }>(filtered ? sql`
              SELECT links.direction_id id,count(*) count FROM ${source.from}
              CROSS JOIN radar_feed_directions links ON links.stream=i.stream AND links.item_id=i.id
              ${source.where} GROUP BY links.direction_id` : sql`
              SELECT direction_id id,count(*) count FROM radar_feed_directions WHERE stream=${filters.stream}
              AND item_id IN (SELECT i.id FROM ${source.from} ${source.where}) GROUP BY direction_id`)
            : groupDirections
              ? db.all<{ id: string; count: number }>(sql`
            SELECT value id, count(DISTINCT i.id) count
            FROM ${source.from}, json_each(${source.directions}) ${source.where} GROUP BY value
          `)
              : [],
        ...(groups && {
          statuses: Object.fromEntries(groups.map(({ status, n }) => [status, n])),
          curatedNew: fresh ? fresh.gems || fresh.unscored : 0,
        }),
      };
    });
  }

  function selectPage(
    filters: RadarFeedFilters,
    limit?: number,
    cursor?: Continuation,
  ) {
    const nested = client.inTransaction;
    return db.transaction(() => {
      const latestSince = shanghaiDay(Date.now() - 29 * 86400_000);
      const matches = search(filters, latestSince);
      const {
        from,
        where,
        predicate: filtersPredicate,
        directions,
        score,
        unscored,
        entry,
      } = radarFeedSource(filters, latestSince, matches);
      const diversify = interleavesArchiveDirections(filters);
      const freshLatest = prioritizesFreshLatest(filters);
      const cache = lookups(nested);
      const key = filters.stream === "latest" ? latestSince : filters.stream;
      let history = cache.histories.get(key);
      if (!history) {
        history = getHistory(filters.stream, latestSince);
        if (cache.histories.size >= 3) cache.histories.clear();
        cache.histories.set(key, history);
      }
      const affinities = cursor?.affinities ?? history.affinities;
      const signals = new Map(affinities);
      const frozenInterests =
        cursor?.interests ??
        (cache.interests ??= getFrozenInterestSnapshot(client));
      const hasInterests = frozenInterests.length > 0;
      client.function("radar_affinity", (rawDirections, venue) => {
        const ids = JSON.parse(String(rawDirections)) as string[];
        const signal = ids.length
          ? ids.reduce((sum, id) => sum + (signals.get(`direction:${id}`) ?? 0), 0) /
            ids.length
          : 0;
        const venueSignal = venue ? (signals.get(`venue:${venue}`) ?? 0) : 0;
        return 6 * signal + 4 * venueSignal;
      });
      const itemScoreCache = new Map<
        string,
        { delta: number; explicitDelta: number; hasAbstract: boolean }
      >();
      if (hasInterests) {
        const preloadWhere = diversify
          ? radarFeedSource({ ...filters, status: undefined }, latestSince, matches)
              .where
          : where;
        const metaRows = db.all<{
          id: string;
          title: string;
          abstract: string | null;
          ai_score: number | null;
        }>(
          filters.stream === "all"
            ? sql`SELECT i.id, i.title, i.abstract, i.ai_score FROM ${from} ${preloadWhere}`
            : sql`SELECT r.id, r.title, r.abstract, r.ai_score
                  FROM radar_items r
                  WHERE r.id IN (SELECT i.id FROM ${from} ${preloadWhere})`,
        );
        for (const row of metaRows) {
          const scored = scoreCandidateFromFrozen(
            {
              title: row.title,
              abstract: row.abstract,
              aiScore: row.ai_score,
            },
            frozenInterests,
          );
          itemScoreCache.set(row.id, {
            delta: scored.delta,
            explicitDelta: scored.explicitDelta,
            hasAbstract: Boolean(row.abstract?.trim()),
          });
        }
      }
      client.function("radar_interest_delta", (itemId) =>
        hasInterests ? (itemScoreCache.get(String(itemId))?.delta ?? 0) : 0,
      );
      client.function("radar_interest_curated", (itemId, rawScore) => {
        const base = Number(rawScore ?? 0);
        if (base >= CURATED_THRESHOLD) {
          if (!hasInterests) return 1;
          const res = itemScoreCache.get(String(itemId));
          return res && res.delta <= -6 && base + res.delta < CURATED_THRESHOLD
            ? 0
            : 1;
        }
        if (!hasInterests || base < 50) return 0;
        const res = itemScoreCache.get(String(itemId));
        return res &&
          res.hasAbstract &&
          res.explicitDelta >= 6.5 &&
          base + res.delta >= CURATED_THRESHOLD
          ? 1
          : 0;
      });
      const curatedCond = hasInterests
        ? sql`radar_interest_curated(i.id, ${score}) = 1`
        : sql`${score} >= ${CURATED_THRESHOLD}`;
      const counts = db.get<{
        total: number;
        gems: number;
        unscored: number;
      }>(sql`
        SELECT count(*) total, count(*) FILTER (WHERE ${curatedCond}) gems,
          count(*) FILTER (WHERE ${unscored}) unscored FROM ${from} ${where}
      `)!;
      const curated = filters.curated && !filters.relevance;
      const lowCount = curated ? counts.total - counts.gems - counts.unscored : 0;
      const eligible = curated
        ? counts.gems
          ? curatedCond
          : unscored
        : undefined;
      const candidateScope = diversify
        ? radarFeedSource({ ...filters, status: undefined }, latestSince, matches)
            .predicate
        : filtersPredicate;
      const conditions = [candidateScope, eligible].filter(
        (value) => value !== undefined,
      );
      if (diversify && limit) {
        const priority = cursor?.position[0];
        const floorScope = [
          filtersPredicate,
          eligible,
          priority !== undefined ? sql`i.score < ${priority}` : undefined,
        ].filter((value) => value !== undefined);
        // A score partition is independent of all other scores. Rank complete
        // partitions, but skip scores that cannot fill this page and its lookahead.
        // With a cursor, include its complete score partition plus enough lower
        // scores to fill the page even if none of the tied rows remain.
        const floor = db.get<{ score: number }>(sql`
          SELECT i.score score FROM ${from}
          WHERE ${sql.join(floorScope, conjunction)}
          ORDER BY i.score DESC LIMIT 1 OFFSET ${limit}
        `);
        if (priority !== undefined) conditions.push(sql`i.score <= ${priority}`);
        if (floor) conditions.push(sql`i.score >= ${floor.score}`);
      }
      const predicate = conditions.length
        ? sql`WHERE ${sql.join(conditions, conjunction)}`
        : sql``;
      const byEntry = filters.stream !== "all";
      const personalize =
        !diversify &&
        (signals.size > 0 || hasInterests) &&
        (!filters.status || filters.status === "new");
      const mixed = personalize && !filters.status;
      const personalizedScore = hasInterests
        ? sql`${score} + radar_affinity(${directions}, i.venue_id) + radar_interest_delta(i.id)`
        : sql`${score} + radar_affinity(${directions}, i.venue_id)`;
      const freshRank = sql`
        coalesce(
          CAST(replace(date(datetime(i.fetched_at, '+8 hours')), '-', '') AS INTEGER),
          0
        ) * 2 + CASE
          WHEN i.arrival_tag IS NOT NULL AND trim(i.arrival_tag) <> '' THEN 1
          ELSE 0
        END
      `;
      const rank = freshLatest
        ? freshRank
        : personalize
          ? personalizedScore
          : sql`0`;
      const base = freshLatest
        ? personalize
          ? personalizedScore
          : sql`i.score`
        : byEntry
          ? sql`i.score`
          : sql`coalesce(i.ai_score, -1)`;
      const dateExpr = freshLatest
        ? sql`coalesce(i.effective_date, '')`
        : sql`coalesce(${byEntry ? sql`i.publication_date` : sql`i.published_at`}, '')`;
      const dayExpr = freshLatest
        ? sql`i.fetched_at`
        : byEntry
          ? sql`i.day`
          : sql`i.fetched_at`;
      const candidates = sql`
        SELECT ${byEntry ? sql`i.entry_id` : sql`i.id`} id, i.id item_id,
          ${byEntry ? sql`i.entry_id` : entry ? sql`e.id` : sql`NULL`} entry_id, i.triage_status status,
          ${base} base,
          ${freshLatest && mixed ? sql`i.score raw_base,` : sql``}
          ${dateExpr} date,
          ${dayExpr} day, ${rank} rank
          ${diversify ? sql`, json_extract(${directions}, '$[0]') primary_direction` : sql``}
        FROM ${from} ${predicate}
      `;
      const slotOrder = freshLatest
        ? sql`rank DESC, raw_base DESC, date DESC, day DESC, id ASC`
        : baseOrder;
      // Interleave equal scores by primary direction, with newest papers first
      // inside each direction. Compute the ordinal before filtering by triage
      // status so saving or dismissing a paper cannot move the cursor boundary.
      const ordered = diversify
        ? sql`, rounds AS (
          SELECT *, -row_number() OVER (
            PARTITION BY base, primary_direction ORDER BY date DESC, day DESC, id ASC
          ) round
          FROM candidates
        ), ordered AS (
          SELECT id, item_id, entry_id, base rank, round base, date, day
          FROM rounds ${filters.status ? sql`WHERE status = ${filters.status}` : sql``}
        )`
        : // In the personalized feed, keep reviewed items in their original
          // slots and only reorder pending items.
          mixed
          ? sql`
        , slots AS (
          SELECT *, row_number() OVER (ORDER BY ${slotOrder}) position,
            row_number() OVER (PARTITION BY status ORDER BY ${slotOrder}) status_slot
          FROM candidates
        ), pending AS (
          SELECT *, row_number() OVER (ORDER BY ${rankedOrder}) status_slot
          FROM candidates WHERE status = 'new'
        ), ordered AS (
          SELECT slots.id, slots.item_id, slots.entry_id, -position rank, base, date, day
          FROM slots WHERE status <> 'new'
          UNION ALL
          SELECT pending.id, pending.item_id, pending.entry_id, -position, pending.base, pending.date, pending.day
          FROM slots JOIN pending USING (status_slot) WHERE slots.status = 'new'
        )
      `
          : sql`, ordered AS (SELECT * FROM candidates)`;
      const boundary =
        cursor &&
        sql.join(
          cursor.position.slice(0, 4).map((value) => sql`${value}`),
          comma,
        );
      const after = cursor
        ? sql`WHERE (rank, base, date, day) < (${boundary})
        OR ((rank, base, date, day) = (${boundary}) AND id > ${cursor.position[4]})`
        : sql``;
      const rows = db.all<RankedRow & { item_id: string }>(sql`
        WITH candidates AS (${candidates}) ${ordered}
        SELECT id, item_id, entry_id, rank, base, date, day FROM ordered
        ${after} ORDER BY ${rankedOrder} ${limit ? sql`LIMIT ${limit + 1}` : sql``}
      `);
      const hasMore = limit !== undefined && rows.length > limit;
      if (hasMore) rows.pop();
      const items = new Map<string, RadarFeedItem>();
      const savedPapers = new Map<string, NonNullable<RadarFeedItem["savedPaper"]>>();
      const entries = new Map<string, typeof radarEntries.$inferSelect>();
      // Hydrate only page IDs. Batch the legacy unbounded response to stay
      // within SQLite's parameter limit even on larger databases.
      for (let offset = 0; offset < rows.length; offset += 1000) {
        const batch = rows.slice(offset, offset + 1000);
        for (const item of db
          .select()
          .from(radarItems)
          .where(
            inArray(
              radarItems.id,
              batch.map((row) => row.item_id),
            ),
          )
          .all()) {
          items.set(item.id, item);
        }
        const savedKeys = batch.flatMap(({ item_id }) => {
          const item = items.get(item_id);
          return item?.triageStatus === "saved" ? [item.uniqueKey] : [];
        });
        if (savedKeys.length) {
          for (const { uniqueKey, ...savedPaper } of db
            .select({
              id: papers.id,
              uniqueKey: papers.uniqueKey,
              importance: papers.importance,
            })
            .from(papers)
            .where(inArray(papers.uniqueKey, savedKeys))
            .all()) {
            savedPapers.set(uniqueKey, savedPaper);
          }
        }
        const ids = batch.flatMap((row) => (row.entry_id ? [row.entry_id] : []));
        if (ids.length)
          for (const item of db
            .select()
            .from(radarEntries)
            .where(inArray(radarEntries.id, ids))
            .all()) {
            entries.set(item.id, item);
          }
      }
      const last = rows.at(-1);
      const fillAffiliation = [...items.values()].some(
        (item) => item.authorProfiles?.length || item.authors?.length,
      )
        ? cache.scholars ??= radarAffiliationLookup(db)
        : undefined;
      const next: Continuation | undefined =
        hasMore && last
          ? {
              position: [last.rank, last.base, last.date, last.day, last.id],
              affinities: personalize ? structuredClone(affinities) : [],
              ...(personalize && hasInterests
                ? { interests: structuredClone(frozenInterests) }
                : {}),
            }
          : undefined;
      return {
        items: rows.map((row): RadarFeedItem => {
          const stored = items.get(row.item_id)!;
          const projected = fillAffiliation
            ? withRadarAffiliations(stored, fillAffiliation)
            : stored;
          const savedPaper = savedPapers.get(stored.uniqueKey);
          const item = savedPaper ? { ...projected, savedPaper } : projected;
          const entry = entries.get(row.entry_id ?? "");
          return entry
            ? {
                ...item,
                stream: entry.stream,
                entryDay: entry.day,
                publicationDate: entry.publicationDate,
                entryScore: entry.score,
                recommendReason: entry.recommendReason,
                classic: entry.classic,
                matchedDirectionIds: entry.directionIds,
                matchedScholarIds: entry.scholarIds,
              }
            : item;
        }),
        meta: {
          ...history.meta,
          personalized: history.meta.personalized || hasInterests,
          total: curated ? counts.gems || counts.unscored : counts.total,
          lowCount,
          hasMore,
          pageSize: limit ?? rows.length,
        },
        next,
      };
    });
  }

  // Keep only bounded, committed pages. Every ranking input (including the
  // cursor's frozen affinities and the Shanghai day) participates in the key.
  const pages = new Map<string, ReturnType<typeof selectPage>>();
  let version = -1;
  function page(filters: RadarFeedFilters, limit?: number, cursor?: Continuation) {
    if (!limit || limit > 100 || client.inTransaction)
      return selectPage(filters, limit, cursor);
    const current = dataRevision(client);
    if (version !== current) {
      pages.clear();
      version = current;
    }
    const key = JSON.stringify([
      filters,
      limit,
      cursor,
      shanghaiDay(Date.now() - 29 * 86400_000),
    ]);
    const cached = pages.get(key);
    if (cached) return structuredClone(cached);
    const result = selectPage(filters, limit, cursor);
    if (pages.size >= 12) pages.delete(pages.keys().next().value!);
    pages.set(key, structuredClone(result));
    return result;
  }
  return { count, detail, page };
}
