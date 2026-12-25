import { dataRevision } from "../db/read-model";
import { calibrate } from "../deadlines/ccf-7th";
import { decodeHtmlEntities } from "@/shared/html-entities";
import { z } from "zod";
import type { AuthorProfile } from "@/shared";
import { scholarOpenAlexId } from "@/shared/v6";
import { type Repository } from "@/server/db";
import {
  directions,
  papers,
  radarEntries,
  radarItems,
  scholars,
  venues,
} from "@/server/db/schema";

import {
  archiveYear,
  archiveYearsQuery,
  validScope,
  minYear as FIRST_YEAR,
  maxYear as currentYear,
} from "@/shared/backfill-range";

export const insightsQuery = z
  .object({
    years: archiveYearsQuery.optional(),
    yearFrom: z.coerce.number().pipe(archiveYear).optional(),
    yearTo: z.coerce.number().pipe(archiveYear).optional(),
    yearRange: z
      .union([
        z.enum(["all", "recent3", "pre2024"]),
        z
          .string()
          .regex(/^\d{4}$/)
          .refine(
            (value) => Number(value) >= FIRST_YEAR && Number(value) <= currentYear(),
          ),
      ])
      .default("all"),
    directionId: z.string().trim().min(1).max(256).optional(),
    venueType: z.enum(["all", "conference", "journal"]).default("all"),
    scholarScope: z.enum(["all", "followed"]).default("all"),
    q: z.string().trim().max(512).default(""),
  })
  .refine(
    (q) =>
      validScope(q) &&
      ((q.yearFrom === undefined && !q.years) || q.yearRange === "all"),
    "年份条件冲突",
  );

type Query = z.output<typeof insightsQuery>;
type Venue = {
  venueId: string;
  abbr: string;
  fullName: string;
  type: "conference" | "journal";
  tier: string | null;
};
type Identity = {
  id: string;
  name: string;
  affiliation: string | null;
  openAlexId: string | null;
  scholarKey: string | null;
  isFollowed: boolean;
};
type Authorship = { identity: Identity; first: boolean; last: boolean };
type Paper = { id: string; title: string; year: number; doi: string | null };
type Work = Paper & {
  date: string;
  venue?: Venue;
  directionIds: Set<string>;
  authors: Authorship[];
};
type VenueStats = Venue & {
  totalCount: number;
  recent3Count: number;
  byYear: Record<string, number>;
  byDirection: { directionId: string; name: string; count: number }[];
  topScholars: { scholarId: string; name: string; count: number }[];
  papers: Paper[];
};
type ScholarStats = Identity & {
  totalCount: number;
  firstAuthorCount: number;
  lastAuthorCount: number;
  venueCount: number;
  activeFrom: number | null;
  activeTo: number | null;
  byYear: Record<string, number>;
  byVenue: {
    venueId: string;
    venueAbbr: string;
    venueName: string;
    venueType: Venue["type"];
    count: number;
  }[];
};
export type Insights = {
  summary: {
    paperCount: number;
    venueCount: number;
    scholarCount: number;
    recent3Share: number;
  };
  years: number[];
  venues: VenueStats[];
  scholars: ScholarStats[];
  venueYearMatrix: {
    years: number[];
    rows: { venueId: string; abbr: string; counts: number[] }[];
  };
  scholarVenueMatrix: {
    venues: Venue[];
    rows: { scholarId: string; counts: number[] }[];
  };
};

function normalize(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

function displayAuthorName(value: string) {
  const name = decodeHtmlEntities(value)
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  const comma = name.match(/^([^,]+),\s*([^,]+)$/);
  return comma && !/^(?:jr\.?|sr\.?|ii|iii|iv)$/i.test(comma[2]!)
    ? comma[2] + " " + comma[1]
    : name;
}

function authorKey(value: string) {
  return normalize(displayAuthorName(value))
    .replace(
      /\b(?:[a-z]\.\s*){2,}/g,
      (initials) => initials.replace(/[^a-z]/g, "") + " ",
    )
    .replace(/['".]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(?:[a-z]\s+)+[a-z]\b/g, (initials) => initials.replace(/\s/g, ""))
    .trim();
}

function cleanAffiliation(value: string | null) {
  return (
    value &&
    (decodeHtmlEntities(value)
      .replace(/\s+/g, " ")
      .replace(/[,\s]+$/, "")
      .trim() ||
      null)
  );
}

function openAlex(value: string | null) {
  return scholarOpenAlexId.safeParse(value).data ?? null;
}

function dateValue(value: string | null | undefined) {
  const date = value?.trim() ?? "";
  return /^\d{4}(?:-\d{2}(?:-\d{2}(?:T|$)|$)|$)/.test(date) ? date : "";
}

function rank<T>(
  values: Iterable<T>,
  count: (value: T) => number,
  name: (value: T) => string,
) {
  return Array.from(values).sort(
    (a, b) => count(b) - count(a) || name(a).localeCompare(name(b)),
  );
}

function increment<K>(counts: Map<K, number>, key: K) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function authorRegistry(registered: (typeof scholars.$inferSelect)[]) {
  const keys = new Map<string, string>();
  function normalizeAuthor(name: string) {
    let key = keys.get(name);
    if (key === undefined) {
      key = authorKey(name);
      keys.set(name, key);
    }
    return key;
  }
  const identities = new Map<string, Identity>();
  const names = new Map<string, Set<Identity>>();
  const searchNames = new Map<Identity, Set<string>>();
  function alias(identity: Identity, name: string) {
    const key = normalizeAuthor(name);
    if (!key) return;
    if (!names.has(key)) names.set(key, new Set());
    names.get(key)!.add(identity);
    if (!searchNames.has(identity)) searchNames.set(identity, new Set());
    searchNames.get(identity)!.add(key);
    searchNames.get(identity)!.add(normalize(displayAuthorName(name)));
  }
  for (const row of registered) {
    const openAlexId = openAlex(row.openAlexId);
    const identity = {
      id: openAlexId ?? row.openAlexId,
      scholarKey: row.openAlexId,
      name: displayAuthorName(row.displayName),
      affiliation: cleanAffiliation(row.affiliation),
      openAlexId,
      isFollowed: Boolean(row.followedAt),
    };
    identities.set(identity.id, identity);
    alias(identity, row.displayName);
    if (row.displayNameZh) alias(identity, row.displayNameZh);
  }

  function makeIdentity(
    id: string,
    name: string,
    openAlexId: string | null,
    affiliation: string | null,
  ): Identity {
    const identity = {
      id,
      name: displayAuthorName(name),
      openAlexId,
      scholarKey: null,
      affiliation: cleanAffiliation(affiliation),
      isFollowed: false,
    };
    identities.set(id, identity);
    return identity;
  }
  function addProfiles(groups: AuthorProfile[][]) {
    const explicit = new Map<string, Set<string>>();
    for (const profiles of groups) {
      for (const profile of profiles) {
        const id = openAlex(profile.openAlexId);
        if (id) {
          const key = normalizeAuthor(profile.name);
          if (!explicit.has(key)) explicit.set(key, new Set());
          explicit.get(key)!.add(id);
        }
      }
    }
    for (const profiles of groups) {
      for (const profile of profiles) {
        const id = openAlex(profile.openAlexId);
        if (!id) continue;
        const key = normalizeAuthor(profile.name);
        const candidates = names.get(key);
        const sole =
          candidates?.size === 1 ? candidates.values().next().value : undefined;
        const manual =
          explicit.get(key)?.size === 1 && sole?.scholarKey && !sole.openAlexId
            ? sole
            : undefined;
        const identity =
          identities.get(id) ??
          manual ??
          makeIdentity(id, profile.name, id, profile.affiliation);
        if (manual === identity) {
          identity.openAlexId = id;
          identities.set(id, identity);
        }
        identity.affiliation ||= cleanAffiliation(profile.affiliation);
        alias(identity, profile.name);
      }
    }
  }
  function resolve(name: string, profile?: AuthorProfile) {
    const key = normalizeAuthor(name);
    const explicitId = openAlex(profile?.openAlexId ?? null);
    const candidates = names.get(key);
    const sole = candidates?.size === 1 ? candidates.values().next().value : undefined;
    const registered = Array.from(candidates ?? []).filter(
      (candidate) => candidate.scholarKey && candidate.openAlexId,
    );
    const followed = registered.filter((candidate) => candidate.isFollowed);
    const preferred =
      followed.length === 1
        ? followed[0]
        : registered.length === 1
          ? registered[0]
          : undefined;
    const id = explicitId ?? `name:${key}`;
    const identity =
      (explicitId ? identities.get(explicitId) : preferred) ??
      sole ??
      identities.get(id) ??
      makeIdentity(id, name, null, profile?.affiliation ?? null);
    identity.affiliation ||= cleanAffiliation(profile?.affiliation ?? null);
    alias(identity, name);
    return identity;
  }
  function authorsFor(names: string[], profiles: AuthorProfile[]) {
    // The publication's ordered names are available on older imports, too.
    const namesWithProfiles = new Map<string, AuthorProfile[]>();
    for (const profile of profiles) {
      const name = normalizeAuthor(profile.name);
      if (!namesWithProfiles.has(name)) namesWithProfiles.set(name, []);
      namesWithProfiles.get(name)!.push(profile);
    }
    const authors = new Map<string, Authorship>();
    const orderedNames = names.length ? names : profiles.map((profile) => profile.name);
    for (const [index, name] of orderedNames.entries()) {
      if (!name.trim()) continue;
      const profile = namesWithProfiles.get(normalizeAuthor(name))?.shift();
      const identity = resolve(name, profile);
      const existing = authors.get(identity.id);
      const first = index === 0 || profile?.position === "first";
      const last = index === orderedNames.length - 1 || profile?.position === "last";
      authors.set(identity.id, {
        identity,
        first: first || Boolean(existing?.first),
        last: last || Boolean(existing?.last),
      });
    }
    return Array.from(authors.values());
  }
  const followed = () =>
    Array.from(new Set(identities.values())).filter((author) => author.isFollowed);
  const matches = (author: Identity, q: string) =>
    normalize(author.affiliation ?? "").includes(q) ||
    Array.from(searchNames.get(author) ?? []).some((name) => name.includes(q));
  return { addProfiles, authorsFor, followed, matches };
}

function readSnapshot(repo: Repository) {
  return repo.db.transaction((tx) => {
    const registry = authorRegistry(tx.select().from(scholars).all());
    const venueById = new Map<string, Venue>();
    const venueByName = new Map<string, Venue>();
    for (const row of tx.select().from(venues).all()) {
      if (row.kind !== "conference" && row.kind !== "journal") continue;
      const rank = calibrate(row.abbr);
      const tier =
        row.rankSystem === "ccf" && rank.ccfNote
          ? "CCF " + rank.ccfRank
          : row.rankSystem === "ccf" && row.rankValue && !/^CCF\b/i.test(row.rankValue)
            ? `CCF ${row.rankValue}`
            : row.rankValue;
      const venue = {
        venueId: row.id,
        abbr: row.abbr,
        fullName: row.fullName,
        type: row.kind,
        tier,
      };
      venueById.set(row.id, venue);
      venueByName.set(normalize(row.abbr), venue);
      venueByName.set(normalize(row.fullName), venue);
    }
    const directionNames = new Map(
      tx
        .select({ id: directions.id, name: directions.name })
        .from(directions)
        .all()
        .map((row) => [row.id, row.name]),
    );
    const entries = new Map<string, { directionIds: Set<string>; date: string }>();
    for (const row of tx
      .select({
        radarItemId: radarEntries.radarItemId,
        directionIds: radarEntries.directionIds,
        publicationDate: radarEntries.publicationDate,
        stream: radarEntries.stream,
      })
      .from(radarEntries)
      .all()) {
      const entry = entries.get(row.radarItemId) ?? {
        directionIds: new Set<string>(),
        date: "",
      };
      for (const id of row.directionIds) entry.directionIds.add(id);
      const date = dateValue(row.publicationDate);
      // Prefer the most precise entry date, with an edition date breaking ties.
      if (
        date.slice(0, 10).length > entry.date.slice(0, 10).length ||
        (date &&
          date.slice(0, 10).length === entry.date.slice(0, 10).length &&
          row.stream === "backfill")
      ) {
        entry.date = date;
      }
      entries.set(row.radarItemId, entry);
    }
    const radar = tx
      .select({
        id: radarItems.id,
        uniqueKey: radarItems.uniqueKey,
        title: radarItems.title,
        doi: radarItems.doi,
        publishedAt: radarItems.publishedAt,
        authors: radarItems.authors,
        profiles: radarItems.authorProfiles,
        status: radarItems.triageStatus,
        venueId: radarItems.venueId,
        venueName: radarItems.venueFullName,
        directionIds: radarItems.matchedDirectionIds,
      })
      .from(radarItems)
      .all();
    const saved = tx
      .select({
        id: papers.id,
        uniqueKey: papers.uniqueKey,
        title: papers.title,
        doi: papers.doi,
        publishedAt: papers.publishedAt,
        authors: papers.authors,
        radarItemId: papers.radarItemId,
        directionIds: papers.directionIds,
        metadata: papers.metadata,
      })
      .from(papers)
      .all();
    const radarById = new Map(radar.map((item) => [item.id, item]));
    const radarByKey = new Map(radar.map((item) => [item.uniqueKey, item]));
    const radarByDoi = new Map(
      radar.flatMap((item) => (item.doi ? [[normalize(item.doi), item] as const] : [])),
    );
    const savedByRadar = new Map<string, (typeof saved)[number]>();
    const standalone = saved.filter((paper) => {
      const match =
        radarById.get(paper.radarItemId ?? "") ??
        radarByKey.get(paper.uniqueKey) ??
        (paper.doi ? radarByDoi.get(normalize(paper.doi)) : undefined);
      if (!match) return true;
      if (!savedByRadar.has(match.id) || paper.radarItemId === match.id)
        savedByRadar.set(match.id, paper);
      return false;
    });
    const sources = [
      ...radar
        .filter((item) => item.status !== "dismissed")
        .map((item) => {
          const entry = entries.get(item.id);
          const savedCopy = savedByRadar.get(item.id);
          return {
            ...item,
            date:
              entry?.date ||
              dateValue(item.publishedAt) ||
              dateValue(savedCopy?.publishedAt),
            venue:
              venueById.get(item.venueId ?? "") ??
              venueByName.get(normalize(item.venueName ?? "")) ??
              venueById.get(String(savedCopy?.metadata.venueId ?? "")),
            directionIds: new Set([
              ...item.directionIds,
              ...(entry?.directionIds ?? []),
              ...(savedCopy?.directionIds ?? []),
            ]),
          };
        }),
      ...standalone.map((item) => ({
        ...item,
        profiles: [],
        date: dateValue(item.publishedAt),
        venue: venueById.get(String(item.metadata.venueId ?? "")),
        directionIds: new Set(item.directionIds),
      })),
    ];
    registry.addProfiles(sources.map((item) => item.profiles));
    const lastYear = currentYear();
    const works: Work[] = sources.flatMap((item) => {
      const year = Number(item.date.slice(0, 4));
      if (year < FIRST_YEAR || year > lastYear) return [];
      return [
        {
          id: item.id,
          title: item.title,
          year,
          doi: item.doi,
          date: item.date,
          venue: item.venue,
          directionIds: item.directionIds,
          authors: registry.authorsFor(item.authors, item.profiles),
        },
      ];
    });
    works.sort(
      (a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title),
    );
    return { works, directionNames, registry };
  });
}

type Snapshot = ReturnType<typeof readSnapshot>;
type Totals = { count: number; years: Map<number, number> };
type VenueTotals = Totals & {
  venue: Venue;
  directions: Map<string, number>;
  authors: Map<Identity, number>;
  papers: Paper[];
};
type AuthorTotals = Totals & {
  identity: Identity;
  first: number;
  last: number;
  venues: Map<Venue, number>;
};

function aggregate(
  { works, directionNames, registry }: Snapshot,
  query: Query,
): Insights {
  const lastYear = currentYear();
  const recentYear = lastYear - 2;
  const years = Array.from(
    { length: lastYear - FIRST_YEAR + 1 },
    (_, i) => FIRST_YEAR + i,
  ).filter(
    (year) =>
      (query.yearRange === "all" &&
        (!query.years || query.years.includes(year)) &&
        year >= (query.yearFrom ?? FIRST_YEAR) &&
        year <= (query.yearTo ?? lastYear)) ||
      (query.yearRange === "recent3" && year >= recentYear) ||
      (query.yearRange === "pre2024" && year < 2024) ||
      String(year) === query.yearRange,
  );
  const yearSet = new Set(years);
  const venueCounts = new Map<Venue, VenueTotals>();
  const authorCounts = new Map<Identity, AuthorTotals>();
  const q = normalize(query.q);
  const authorMatch = new Map<Identity, boolean>();
  const matchesAuthor = (author: Identity) => {
    if (!authorMatch.has(author)) authorMatch.set(author, registry.matches(author, q));
    return authorMatch.get(author);
  };
  function authorTotals(identity: Identity) {
    if (!authorCounts.has(identity))
      authorCounts.set(identity, {
        identity,
        count: 0,
        first: 0,
        last: 0,
        venues: new Map(),
        years: new Map(),
      });
    return authorCounts.get(identity)!;
  }
  let paperCount = 0;
  let recentCount = 0;
  for (const work of works) {
    const { venue, year } = work;
    if (
      !yearSet.has(year) ||
      (query.directionId && !work.directionIds.has(query.directionId)) ||
      (query.venueType !== "all" && venue?.type !== query.venueType)
    )
      continue;
    const venueMatches =
      !q || Boolean(venue && normalize(`${venue.abbr} ${venue.fullName}`).includes(q));
    const activeAuthors = venueMatches
      ? work.authors
      : work.authors.filter(({ identity }) => matchesAuthor(identity));
    if (!venueMatches && !activeAuthors.length) continue;
    paperCount++;
    if (year >= recentYear) recentCount++;
    if (venue) {
      if (!venueCounts.has(venue))
        venueCounts.set(venue, {
          venue,
          count: 0,
          years: new Map(),
          directions: new Map(),
          authors: new Map(),
          papers: [],
        });
      const totals = venueCounts.get(venue)!;
      totals.count++;
      increment(totals.years, year);
      for (const id of work.directionIds) increment(totals.directions, id);
      for (const { identity } of work.authors) increment(totals.authors, identity);
      if (totals.papers.length < 5)
        totals.papers.push({
          id: work.id,
          title: work.title,
          year,
          doi: work.doi,
        });
    }
    for (const { identity, first, last } of activeAuthors) {
      if (query.scholarScope === "followed" && !identity.isFollowed) continue;
      const totals = authorTotals(identity);
      totals.count++;
      if (first) totals.first++;
      if (last) totals.last++;
      if (venue) increment(totals.venues, venue);
      increment(totals.years, year);
    }
  }
  if (query.scholarScope === "followed") {
    for (const identity of registry.followed()) {
      if (!q || matchesAuthor(identity)) authorTotals(identity);
    }
  }
  const venueRanking = rank(
    venueCounts.values(),
    (row) => row.count,
    (row) => row.venue.abbr,
  );
  const authorRanking = rank(
    authorCounts.values(),
    (row) => row.count,
    (row) => row.identity.name,
  );
  const visibleAuthors =
    query.scholarScope === "all" ? authorRanking.slice(0, 50) : authorRanking;
  const matrixVenues = venueRanking.slice(0, 12).map(({ venue }) => venue);
  const matrixAuthors =
    query.scholarScope === "all" ? visibleAuthors.slice(0, 15) : visibleAuthors;
  return {
    summary: {
      paperCount,
      venueCount: venueCounts.size,
      scholarCount: visibleAuthors.length,
      recent3Share: paperCount ? recentCount / paperCount : 0,
    },
    years,
    venues: venueRanking.map(
      ({ venue, count, years, directions, authors, papers }) => ({
        ...venue,
        totalCount: count,
        recent3Count:
          (years.get(recentYear) ?? 0) +
          (years.get(recentYear + 1) ?? 0) +
          (years.get(lastYear) ?? 0),
        byYear: Object.fromEntries(years),
        byDirection: rank(
          directions,
          ([, count]) => count,
          ([id]) => directionNames.get(id) ?? id,
        ).map(([directionId, count]) => ({
          directionId,
          count,
          name: directionNames.get(directionId) ?? directionId,
        })),
        topScholars: rank(
          authors,
          ([, count]) => count,
          ([author]) => author.name,
        )
          .slice(0, 5)
          .map(([author, count]) => ({
            scholarId: author.id,
            name: author.name,
            count,
          })),
        papers,
      }),
    ),
    scholars: visibleAuthors.map(({ identity, count, first, last, venues, years }) => ({
      ...identity,
      totalCount: count,
      firstAuthorCount: first,
      lastAuthorCount: last,
      venueCount: venues.size,
      activeFrom: years.size ? Math.min(...years.keys()) : null,
      activeTo: years.size ? Math.max(...years.keys()) : null,
      byYear: Object.fromEntries(years),
      byVenue: rank(
        venues,
        ([, count]) => count,
        ([venue]) => venue.abbr,
      ).map(([venue, count]) => ({
        venueId: venue.venueId,
        venueAbbr: venue.abbr,
        venueName: venue.fullName,
        venueType: venue.type,
        count,
      })),
    })),
    venueYearMatrix: {
      years,
      rows: venueRanking.slice(0, 16).map(({ venue, years: counts }) => ({
        venueId: venue.venueId,
        abbr: venue.abbr,
        counts: years.map((year) => counts.get(year) ?? 0),
      })),
    },
    scholarVenueMatrix: {
      venues: matrixVenues,
      rows: matrixAuthors.map(({ identity, venues }) => ({
        scholarId: identity.id,
        counts: matrixVenues.map((venue) => venues.get(venue) ?? 0),
      })),
    },
  };
}

const snapshots = new WeakMap<
  Repository,
  { version: string; snapshot: Snapshot; results: Map<string, Insights> }
>();

export function getInsights(
  repo: Repository,
  input: z.input<typeof insightsQuery> = {},
): Insights {
  const query = insightsQuery.parse(input);
  const client = repo.db.$client;
  // Bypass the shared cache for reads of uncommitted state.
  if (client.inTransaction) return aggregate(readSnapshot(repo), query);
  const version = `${currentYear()}:${dataRevision(client)}`;
  let current = snapshots.get(repo);
  if (current?.version !== version) {
    current = { version, snapshot: readSnapshot(repo), results: new Map() };
    snapshots.set(repo, current);
  }
  const key = JSON.stringify({ ...query, q: normalize(query.q) });
  const cached = current.results.get(key);
  if (cached) return cached;
  const result = aggregate(current.snapshot, query);
  if (current.results.size >= 32)
    current.results.delete(current.results.keys().next().value!);
  current.results.set(key, result);
  return result;
}
