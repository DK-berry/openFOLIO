import { desc, sql } from "drizzle-orm";
import { scholar } from "@/shared/v3";
import { scholarGraphResponse } from "@/shared/v4";
import { z } from "zod";
import type { AuthorProfile } from "@/shared/domain";
import type {
  ScholarEdge,
  ScholarGraphResponse,
  SharedWork,
} from "@/shared/v4";
import type { Repository } from "../db";
import {
  papers,
  radarItems,
  scholarEdges,
  scholars,
  venues,
} from "../db/schema";
import { normalizeDoi, normalizeTitle } from "../connectors/dedupe";
import { crossrefRequest, parseCrossrefWork } from "../connectors/crossref";
import { readCache, writeCache } from "./cache";
import { getOpenAlexUserAgent } from "../connectors/openalex";

type WorkInput = {
  title: string;
  publishedAt?: string | null;
  year?: number | null;
  doi?: string | null;
  venue?: string | null;
};

type EdgeAccumulator = {
  sourceScholarId: string;
  targetScholarId: string;
  works: Map<string, SharedWork>;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeOpenAlex(value?: string | null) {
  return value
    ?.trim()
    .replace(/^https?:\/\/openalex\.org\//i, "")
    .toUpperCase();
}

function orcidId(value?: string | null) {
  return value?.match(/(\d{4}-\d{4}-\d{4}-\d{3}[\dXx])/)?.[1]?.toUpperCase();
}

function yearFrom(publishedAt?: string | null, year?: number | null) {
  if (typeof year === "number" && Number.isInteger(year) && year >= 1000) {
    return year;
  }
  const parsed = publishedAt?.match(/^(\d{4})/)?.[1];
  if (!parsed) return null;
  const value = Number(parsed);
  return value >= 1000 && value <= 9999 ? value : null;
}

function addWork(
  accumulator: Map<string, EdgeAccumulator>,
  matched: ReadonlySet<string>,
  work: WorkInput,
) {
  const title = work.title?.trim();
  if (!title || matched.size < 2) return;
  const ids = [...matched].sort();
  const doi = normalizeDoi(work.doi) ?? work.doi?.trim() ?? null;
  const year = yearFrom(work.publishedAt, work.year);
  const shared: SharedWork = {
    title,
    year,
    doi: doi || null,
    venue: work.venue?.trim() || null,
  };
  const workKey = doi
    ? "doi:" + doi.toLowerCase()
    : "title:" + normalizeTitle(title);
  if (!workKey || workKey === "title:") return;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const sourceScholarId = ids[i]!;
      const targetScholarId = ids[j]!;
      const key = sourceScholarId + "|" + targetScholarId;
      let edge = accumulator.get(key);
      if (!edge) {
        edge = { sourceScholarId, targetScholarId, works: new Map() };
        accumulator.set(key, edge);
      }
      const existing = edge.works.get(workKey);
      if (!existing) {
        edge.works.set(workKey, shared);
      } else {
        edge.works.set(workKey, {
          title: existing.title || shared.title,
          year: existing.year ?? shared.year,
          doi: existing.doi ?? shared.doi,
          venue: existing.venue ?? shared.venue,
        });
      }
    }
  }
}

const REMOTE_WORKS = "graph:remote-works";
const REMOTE_TTL = 86_400_000;

async function computeEdges(
  repo: Repository,
  options: { includeRemote?: boolean } = {},
) {
  const scholarRows = repo.db.select().from(scholars).all();
  const byOpenAlex = new Map<string, string>();
  const byOrcid = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const scholar of scholarRows) {
    const openId = normalizeOpenAlex(scholar.openAlexId);
    if (openId) byOpenAlex.set(openId, scholar.id);
    const scholarOrcid = orcidId(scholar.orcid);
    if (scholarOrcid) byOrcid.set(scholarOrcid, scholar.id);
    for (const name of [scholar.displayName, scholar.displayNameZh]) {
      const normalized = normalizeTitle(name ?? "");
      if (!normalized) continue;
      const list = byName.get(normalized) ?? [];
      if (!list.includes(scholar.id)) list.push(scholar.id);
      byName.set(normalized, list);
    }
  }

  const matchProfiles = (
    profiles: readonly AuthorProfile[],
    names: readonly string[],
  ) => {
    const matched = new Set<string>();
    const profiledNames = new Set(profiles.map((p) => normalizeTitle(p.name)));
    for (const profile of profiles) {
      const openId = normalizeOpenAlex(profile.openAlexId);
      const byId = openId ? byOpenAlex.get(openId) : undefined;
      if (byId) {
        matched.add(byId);
        continue;
      }
      const byProfileOrcid = orcidId(profile.orcid);
      const byOrcidMatch = byProfileOrcid
        ? byOrcid.get(byProfileOrcid)
        : undefined;
      if (byOrcidMatch) {
        matched.add(byOrcidMatch);
        continue;
      }
      const nameMatches = byName.get(normalizeTitle(profile.name)) ?? [];
      if (nameMatches.length === 1) matched.add(nameMatches[0]!);
    }
    for (const name of names) {
      const normalized = normalizeTitle(name);
      if (profiledNames.has(normalized)) continue;
      const nameMatches = byName.get(normalized) ?? [];
      if (nameMatches.length === 1) matched.add(nameMatches[0]!);
    }
    return matched;
  };

  const accumulator = new Map<string, EdgeAccumulator>();
  const venueRows = repo.db
    .select({
      id: venues.id,
      abbr: venues.abbr,
      fullName: venues.fullName,
    })
    .from(venues)
    .all();
  const venueById = new Map(venueRows.map((venue) => [venue.id, venue]));
  const radarRows = repo.db
    .select({
      id: radarItems.id,
      authors: radarItems.authors,
      authorProfiles: radarItems.authorProfiles,
      title: radarItems.title,
      publishedAt: radarItems.publishedAt,
      doi: radarItems.doi,
      venueId: radarItems.venueId,
      venueFullName: radarItems.venueFullName,
    })
    .from(radarItems)
    .all();
  const radarById = new Map(radarRows.map((row) => [row.id, row]));
  const venueLabel = (venueId?: string | null, fullName?: string | null) => {
    if (fullName?.trim()) return fullName.trim();
    if (!venueId) return null;
    const venue = venueById.get(venueId);
    return venue?.abbr || venue?.fullName || null;
  };

  for (const item of radarRows) {
    const matched = matchProfiles(
      item.authorProfiles ?? [],
      item.authors ?? [],
    );
    addWork(accumulator, matched, {
      title: item.title,
      publishedAt: item.publishedAt,
      doi: item.doi,
      venue: venueLabel(item.venueId, item.venueFullName),
    });
  }

  const paperRows = repo.db
    .select({
      radarItemId: papers.radarItemId,
      authors: papers.authors,
      title: papers.title,
      publishedAt: papers.publishedAt,
      doi: papers.doi,
      venueId: sql<
        string | null
      >`json_extract(${papers.metadata}, '$.venueId')`,
    })
    .from(papers)
    .all();
  for (const paper of paperRows) {
    const linkedRadar = paper.radarItemId
      ? radarById.get(paper.radarItemId)
      : undefined;
    const matched = matchProfiles(
      linkedRadar?.authorProfiles ?? [],
      paper.authors ?? [],
    );
    addWork(accumulator, matched, {
      title: paper.title,
      publishedAt: paper.publishedAt,
      doi: paper.doi ?? linkedRadar?.doi,
      venue: venueLabel(
        paper.venueId ?? linkedRadar?.venueId,
        linkedRadar?.venueFullName,
      ),
    });
  }

  type RemoteWork = { ids: string[]; work: WorkInput };
  const remote = readCache<RemoteWork[]>(repo, REMOTE_WORKS) ?? [];
  const newRemote: RemoteWork[] = [];
  if (
    options.includeRemote &&
    process.env.FOLIO_DISABLE_LLM !== "1" &&
    scholarRows.length >= 2
  ) {
    const known = scholarRows
      .flatMap((scholar) => {
        const normalized = normalizeOpenAlex(scholar.openAlexId);
        return normalized && /^A\d+$/.test(normalized)
          ? [{ name: scholar.displayName, openAlexId: normalized }]
          : [];
      })
      .sort((a, b) => a.openAlexId.localeCompare(b.openAlexId));
    const remoteWorkSchema = z.object({
      id: z.string().nullish(),
      title: z.string().nullish(),
      display_name: z.string().nullish(),
      doi: z.string().nullish(),
      publication_year: z.number().int().nullish(),
      publication_date: z.string().nullish(),
      primary_location: z
        .object({
          source: z.object({ display_name: z.string().nullish() }).nullish(),
        })
        .nullish(),
      authorships: z
        .array(
          z.object({
            author: z
              .object({
                id: z.string().nullish(),
                display_name: z.string().nullish(),
                orcid: z.string().nullish(),
              })
              .nullish(),
            raw_author_name: z.string().nullish(),
          }),
        )
        .nullish(),
    });
    const seenWorks = new Set<string>();
    for (let i = 0; i < known.length; i += 15) {
      const batch = known.slice(i, i + 15);
      const url = new URL("https://api.openalex.org/works");
      url.searchParams.set(
        "filter",
        "authorships.author.id:" +
          batch.map((row) => row.openAlexId).join("|") +
          ",publication_year:>2014",
      );
      url.searchParams.set("per_page", "100");
      const apiKey = process.env.OPENALEX_API_KEY?.trim();
      if (apiKey) url.searchParams.set("api_key", apiKey);
      url.searchParams.set(
        "select",
        "id,doi,title,publication_year,primary_location,authorships",
      );
      try {
        const signal = AbortSignal.timeout(12000);
        const response = await fetch(url.toString(), {
          signal,
          headers: {
            "User-Agent": getOpenAlexUserAgent(),
            Accept: "application/json",
          },
        });
        if (response.status === 429) {
          void response.body?.cancel().catch(() => {});
          // Bound pair discovery instead of issuing O(n²) requests. Require
          // actual matching authors on every hit, never trust search rank.
          const deadline = AbortSignal.timeout(6000);
          const pairs = known.slice(0, 8).filter((_, i) => i % 2 === 0);
          await Promise.allSettled(
            pairs.map(async (first, i) => {
              const second = known[i * 2 + 1] ?? known[0]!;
              const message = await crossrefRequest(
                "works",
                {
                  "query.author": first.name + " " + second.name,
                  filter: "from-pub-date:2015-01-01",
                  rows: "25",
                  select:
                    "DOI,title,author,container-title,issued,publisher,type",
                },
                deadline,
              );
              for (const raw of z
                .object({ items: z.array(z.unknown()) })
                .parse(message).items) {
                const item = parseCrossrefWork(raw);
                if (!item || !item.year || item.year < 2015) continue;
                const ids = [
                  ...matchProfiles(item.authorProfiles ?? [], item.authors),
                ];
                if (ids.length >= 2)
                  newRemote.push({
                    ids,
                    work: {
                      title: item.title,
                      doi: item.doi,
                      year: item.year,
                      venue: item.venueFullName,
                    },
                  });
              }
            }),
          );
          break;
        }
        if (!response.ok) continue;
        const raw: unknown = await response.json();
        const results = Array.isArray(raw) ? raw : record(raw)?.results;
        if (!Array.isArray(results)) continue;
        for (const item of results) {
          const work = remoteWorkSchema.safeParse(item).data;
          if (!work) continue;
          const title = (work.title || work.display_name)?.trim();
          if (!title) continue;
          const year = yearFrom(work.publication_date, work.publication_year);
          if (year !== null && year <= 2014) continue;
          const dedupeKey =
            work.id ?? normalizeDoi(work.doi) ?? normalizeTitle(title);
          if (seenWorks.has(dedupeKey)) continue;
          seenWorks.add(dedupeKey);
          const matched = new Set<string>();
          for (const authorship of work.authorships ?? []) {
            const authorOpenAlex = normalizeOpenAlex(authorship.author?.id);
            const byId = authorOpenAlex
              ? byOpenAlex.get(authorOpenAlex)
              : undefined;
            if (byId) {
              matched.add(byId);
              continue;
            }
            const authorOrcid = orcidId(authorship.author?.orcid);
            const byOrcidMatch = authorOrcid
              ? byOrcid.get(authorOrcid)
              : undefined;
            if (byOrcidMatch) {
              matched.add(byOrcidMatch);
              continue;
            }
            for (const name of [
              authorship.author?.display_name,
              authorship.raw_author_name,
            ]) {
              const nameMatches = name
                ? (byName.get(normalizeTitle(name)) ?? [])
                : [];
              for (const id of nameMatches) matched.add(id);
            }
          }
          if (matched.size >= 2)
            newRemote.push({
              ids: [...matched],
              work: {
                title,
                publishedAt: work.publication_date,
                year: work.publication_year,
                doi: work.doi,
                venue: work.primary_location?.source?.display_name ?? null,
              },
            });
        }
      } catch {
        // Remote co-authorship discovery is best-effort; keep local edges.
      }
    }
  }

  const knownIds = new Set(scholarRows.map((s) => s.id));
  for (const { ids, work } of newRemote.length ? newRemote : remote) {
    addWork(accumulator, new Set(ids.filter((id) => knownIds.has(id))), work);
  }

  const now = new Date().toISOString();
  const rows = [...accumulator.values()].map((edge) => ({
    sourceScholarId: edge.sourceScholarId,
    targetScholarId: edge.targetScholarId,
    weight: edge.works.size,
    sharedWorks: [...edge.works.values()],
    updatedAt: now,
  }));
  return { rows, newRemote };
}

type Snapshot = {
  version: number;
  expiresAt: number;
  graph: ScholarGraphResponse;
  json: string;
};

type GraphCache = {
  snapshot?: Snapshot;
  flight?: Promise<Snapshot>;
  rebuild?: Promise<number>;
};

const runtime = globalThis as typeof globalThis & {
  folioGraphCaches?: WeakMap<Repository, GraphCache>;
};
const graphCaches = (runtime.folioGraphCaches ??= new WeakMap<
  Repository,
  GraphCache
>());
function graphCache(repo: Repository) {
  const existing = graphCaches.get(repo);
  if (existing) return existing;
  const cache: GraphCache = {};
  graphCaches.set(repo, cache);
  return cache;
}

export function rebuildScholarEdges(
  repo: Repository,
  options: { includeRemote?: boolean } = {},
) {
  const cache = graphCache(repo);
  if (cache.rebuild) return cache.rebuild;
  const operation = (async () => {
    const version = repo.graphVersion();
    const { rows, newRemote } = await computeEdges(repo, options);
    const committed = repo.db.transaction(
      (tx) => {
        if (repo.graphVersion() !== version) return false;
        if (newRemote.length) {
          writeCache(repo, REMOTE_WORKS, newRemote, REMOTE_TTL);
          tx.run(
            sql`update scholar_graph_version set version = version + 1 where id = 1`,
          );
        }
        tx.delete(scholarEdges).run();
        for (const row of rows) tx.insert(scholarEdges).values(row).run();
        return true;
      },
      { behavior: "immediate" },
    );
    return committed ? rows.length : (await getScholarGraph(repo)).edges.length;
  })().finally(() => {
    cache.rebuild = undefined;
  });
  cache.rebuild = operation;
  return operation;
}

async function computeGraph(repo: Repository) {
  const nodes = repo.db
    .select()
    .from(scholars)
    .orderBy(
      desc(sql`${scholars.followedAt} is not null`),
      desc(scholars.citedByCount),
      scholars.displayName,
      scholars.openAlexId,
    )
    .all();
  // Read current local evidence even when an earlier remote rebuild exists.
  const edges: ScholarEdge[] = (await computeEdges(repo)).rows
    .map((row) => ({
      ...row,
      id: row.sourceScholarId + "-" + row.targetScholarId,
    }))
    .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  const missingLinksCount = nodes.filter(
    (scholar) =>
      !scholar.homepageUrl?.trim() ||
      !scholar.googleScholarUrl?.trim() ||
      !scholar.orcid?.trim(),
  ).length;
  return {
    nodes: nodes.map((row) => scholar.strip().parse(row)),
    edges,
    missingLinksCount,
  };
}

function deferGraphBuild() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

export function getScholarGraphSnapshot(repo: Repository): Promise<Snapshot> {
  const cache = graphCache(repo);
  const snapshot = cache.snapshot;
  if (
    snapshot &&
    snapshot.version === repo.graphVersion() &&
    snapshot.expiresAt > Date.now()
  ) {
    return Promise.resolve(snapshot);
  }
  if (cache.flight) return cache.flight;

  const operation = (async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      // Give the bookmark response and other callers a turn before scanning.
      await deferGraphBuild();
      const version = repo.graphVersion();
      const graph = scholarGraphResponse.parse(await computeGraph(repo));
      const stable = repo.graphVersion() === version;
      if (!stable && attempt < 2) continue;
      if (!stable && cache.snapshot) return cache.snapshot;
      const snapshot = {
        version,
        expiresAt: Date.now() + (stable ? 300_000 : 0),
        graph,
        json: JSON.stringify(graph),
      };
      cache.snapshot = snapshot;
      return snapshot;
    }
    throw new Error("图谱暂时不可用");
  })().finally(() => {
    cache.flight = undefined;
  });
  cache.flight = operation;
  return operation;
}

export async function getScholarGraph(
  repo: Repository,
): Promise<ScholarGraphResponse> {
  return (await getScholarGraphSnapshot(repo)).graph;
}

export function refreshScholarGraphInBackground(repo: Repository) {
  void getScholarGraphSnapshot(repo).catch((error) => {
    if (repo.isOpen())
      console.error("Folio scholar graph refresh failed", error);
  });
}
