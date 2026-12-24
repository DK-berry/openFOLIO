import { scholarOpenAlexId as openAlexId } from "@/shared/v6";
import { z } from "zod";
import { count, date, httpUrl, label, year } from "@/shared/domain";
import {
  computeUniqueKey,
  normalizeDoi,
  extractArxivId,
  normalizeTitle,
} from "../connectors/dedupe";
import {
  getOpenAlexApiKey,
  getOpenAlexMailto,
  getOpenAlexUserAgent,
  reconstructAbstract,
} from "../connectors/openalex";
import { abortable, normalizedPaperCandidate } from "../connectors/types";
import type { Repository } from "../db";
import { readCache, writeCache } from "./cache";

export { openAlexId };
const day = 86400000;
const results = z.object({ results: z.array(z.unknown()) });
async function request(
  path: string,
  params: Record<string, string> = {},
  parent?: AbortSignal,
): Promise<unknown> {
  const url = new URL("https://api.openalex.org/" + path);
  for (const [key, value] of Object.entries({
    ...params,
    ...(getOpenAlexMailto() ? { mailto: getOpenAlexMailto() } : {}),
  }))
    url.searchParams.set(key, value);
  const apiKey = getOpenAlexApiKey();
  if (apiKey) url.searchParams.set("api_key", apiKey);
  const timeout = AbortSignal.timeout(10000);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  return abortable(signal, async () => {
    const response = await fetch(url.toString(), {
      signal,
      headers: {
        "User-Agent": getOpenAlexUserAgent(),
        Accept: "application/json",
      },
    });
    if (response.status !== 200)
      throw new Error("OpenAlex HTTP " + response.status);
    return response.json();
  });
}

const institution = z.object({ display_name: label.nullish() });
const author = z
  .object({
    id: openAlexId,
    display_name: label,
    orcid: z.string().nullish(),
    summary_stats: z.object({ h_index: count.nullish() }).nullish(),
    works_count: count.nullish(),
    cited_by_count: count.nullish(),
    last_known_institutions: z.array(institution).nullish(),
    last_known_institution: institution.nullish(),
    topics: z.array(institution).nullish(),
  })
  .transform((row) => ({
    openAlexId: row.id,
    displayName: row.display_name,
    orcid: row.orcid ?? undefined,
    affiliation:
      row.last_known_institutions?.[0]?.display_name ??
      row.last_known_institution?.display_name ??
      undefined,
    hIndex: row.summary_stats?.h_index ?? undefined,
    worksCount: row.works_count ?? undefined,
    citedByCount: row.cited_by_count ?? undefined,
    topics: row.topics
      ?.flatMap((t) => (t.display_name ? [t.display_name] : []))
      .slice(0, 8),
  }));

export type DiscoveredAuthor = z.infer<typeof author>;

export function readCachedAuthor(
  repo: Repository,
  id: string,
): DiscoveredAuthor | undefined {
  return readCache<DiscoveredAuthor>(repo, "author:" + id);
}

export function cacheAuthor(
  repo: Repository,
  row: DiscoveredAuthor,
  ttlMs = day,
) {
  writeCache(repo, "author:" + row.openAlexId, row, ttlMs);
}

export async function fetchAuthor(id: string) {
  if (process.env.FOLIO_DISABLE_LLM === "1") return;
  const row = author.parse(await request("authors/" + id));
  if (row.openAlexId === id) return row;
}

export async function discoverAuthors(
  repo: Repository,
  q: string,
): Promise<DiscoveredAuthor[]> {
  const key = "authors:v2:" + q.trim().toLowerCase().replace(/\s+/g, " ");
  const cached = readCache<DiscoveredAuthor[]>(repo, key);
  if (cached) return cached;
  if (process.env.FOLIO_DISABLE_LLM === "1") return [];
  const raw = await request("authors", { search: q, per_page: "10" });
  const data = results.parse(raw);
  const rows = data.results.flatMap((item) => author.safeParse(item).data ?? []);
  // Cache OpenAlex search candidates in v3_cache without inserting unfollowed rows into scholars.
  if (rows.length > 0 || data.results.length === 0) {
    writeCache(repo, key, rows, rows.length ? day : 600000);
    for (const row of rows) {
      cacheAuthor(repo, row, day);
    }
  }
  return rows;
}

const authorship = z.object({
  author: z
    .object({ id: openAlexId.catch(""), display_name: label.nullish() })
    .nullish(),
  raw_author_name: label.nullish(),
});
const location = z.object({
  source: institution.nullish(),
  pdf_url: httpUrl.nullish().catch(null),
  landing_page_url: httpUrl.nullish().catch(null),
});
const work = z.object({
  id: z.string().nullish(),
  title: z.string().nullish(),
  display_name: z.string().nullish(),
  doi: z.string().nullish(),
  publication_date: date.nullish(),
  publication_year: year.nullish(),
  cited_by_count: count.nullish(),
  authorships: z.array(authorship).nullish(),
  abstract_inverted_index: z.unknown().optional(),
  abstract: z.string().nullish(),
  primary_location: location.nullish(),
  best_oa_location: location.nullish(),
  open_access: z.object({ oa_url: httpUrl.nullish().catch(null) }).nullish(),
});

function mapWork(raw: unknown) {
  const row = work.safeParse(raw).data;
  if (!row) return;
  const title = (row.title || row.display_name)?.trim();
  if (!title || !normalizeTitle(title)) return;
  const doi = normalizeDoi(row.doi);
  const primary = row.primary_location;
  const arxivId =
    extractArxivId(doi) ?? extractArxivId(primary?.landing_page_url);
  const authorships = row.authorships ?? [];
  const candidate = normalizedPaperCandidate.safeParse({
    title,
    doi,
    arxivId,
    uniqueKey: computeUniqueKey({ title, doi, arxivId }),
    rawSource: "openalex",
    authors: authorships.flatMap(
      (a) => a.author?.display_name || a.raw_author_name || [],
    ),
    abstract: reconstructAbstract(row.abstract_inverted_index ?? row.abstract),
    externalUrl:
      primary?.landing_page_url ?? (doi ? "https://doi.org/" + doi : row.id),
    oaPdfUrl:
      row.best_oa_location?.pdf_url ??
      primary?.pdf_url ??
      row.open_access?.oa_url ??
      undefined,
    publishedAt: row.publication_date ?? undefined,
    year:
      row.publication_year ??
      (row.publication_date
        ? Number(row.publication_date.slice(0, 4))
        : undefined),
    venueAbbr: primary?.source?.display_name ?? undefined,
    citationCount: row.cited_by_count ?? undefined,
  }).data;
  if (candidate)
    return {
      candidate,
      authorIds: authorships.flatMap((a) => a.author?.id || []),
    };
}

export async function resolveWork(repo: Repository, doi: string) {
  const key = "doi-authors:" + doi;
  const cached = readCache<{
    authorIds: string[];
    representativeWorks?: { title: string; url: string }[];
  }>(repo, key);
  if (cached) return cached;
  if (process.env.FOLIO_DISABLE_LLM === "1") return;
  const raw = await request(
    "works/https://doi.org/" + doi.split("/").map(encodeURIComponent).join("/"),
  );
  const info = z.object({ authorships: z.array(authorship) }).parse(raw);
  const mapped = mapWork(raw);
  const row = {
    authorIds: info.authorships.flatMap((a) => a.author?.id || []),
    representativeWorks: mapped
      ? [{ title: mapped.candidate.title, url: mapped.candidate.externalUrl }]
      : undefined,
  };
  writeCache(repo, key, row, day);
  return row;
}

export async function authorWorks(
  ids: string[],
  since?: string,
  signal?: AbortSignal,
) {
  const filter =
    "authorships.author.id:" +
    ids.join("|") +
    (since ? ",from_publication_date:" + since : "");
  const data = results.parse(
    await request(
      "works",
      { filter, sort: "publication_date:desc", per_page: since ? "50" : "15" },
      signal,
    ),
  );
  return data.results.flatMap((raw) => mapWork(raw) ?? []);
}
export async function recentWorks(repo: Repository, id: string) {
  const key = "works:" + id;
  const cached = readCache<Awaited<ReturnType<typeof authorWorks>>>(repo, key);
  if (cached) return cached;
  if (process.env.FOLIO_DISABLE_LLM === "1") return [];
  const rows = (await authorWorks([id]))
    .filter((r) => !r.authorIds.length || r.authorIds.includes(id))
    .slice(0, 15);
  writeCache(repo, key, rows, day / 4);
  return rows;
}

const authorProfile = z
  .object({
    id: z.string().nullish(),
    orcid: z.string().nullish(),
    ids: z
      .object({
        wikipedia: z.string().nullish(),
        orcid: z.string().nullish(),
      })
      .nullish(),
    summary_stats: z.object({ h_index: count.nullish() }).nullish(),
    works_count: count.nullish(),
    cited_by_count: count.nullish(),
    last_known_institutions: z.array(institution).nullish(),
    last_known_institution: institution.nullish(),
  })
  .transform((row) => ({
    orcid: row.orcid ?? row.ids?.orcid ?? undefined,
    wikipediaUrl: row.ids?.wikipedia ?? undefined,
    affiliation:
      row.last_known_institutions?.[0]?.display_name ??
      row.last_known_institution?.display_name ??
      undefined,
    hIndex: row.summary_stats?.h_index ?? undefined,
    worksCount: row.works_count ?? undefined,
    citedByCount: row.cited_by_count ?? undefined,
  }));

/**
 * Fetch the public OpenAlex author profile used for link enrichment.
 * Returns undefined on any network/HTTP/shape failure so callers stay offline-safe.
 */
export async function fetchOpenAlexAuthorProfile(id: string) {
  const url = new URL(
    "https://api.openalex.org/authors/" + encodeURIComponent(id),
  );
  if (getOpenAlexMailto()) url.searchParams.set("mailto", getOpenAlexMailto());
  const apiKey = getOpenAlexApiKey();
  if (apiKey) url.searchParams.set("api_key", apiKey);
  try {
    const signal = AbortSignal.timeout(6000);
    const response = await abortable(signal, () =>
      fetch(url.toString(), {
        signal,
        headers: {
          "User-Agent": getOpenAlexUserAgent(),
          Accept: "application/json",
        },
      }),
    );
    if (!response.ok) return;
    const parsed = authorProfile.safeParse(await response.json());
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
