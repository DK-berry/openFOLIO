import { incompatible, matchesWork } from "@/shared/identifiers";
import { combineEvidence, openAlexEvidence } from "@/shared/publication-status";
import { recordRadarEvidence } from "../papers/radar-evidence";
import { sourceEvent } from "../research/work/outbox";
import { exactTitle, strong } from "../papers/identity";
import { sources as adapters } from "../connectors/source-capabilities";
import { contextProfile } from "@/server/ai/research-context";
import { archiveYear } from "@/shared/backfill-range";
import {
  getOpenAlexApiKey,
  getOpenAlexMailto,
  getOpenAlexUserAgent,
  reconstructAbstract,
  fetchOpenAlexBatchBySources,
  OpenAlexQuotaError,
  openAlexConnector,
} from "../connectors/openalex";
import {
  PACMHCI_ISSN,
  fetchCrossrefJournals,
  fetchCrossrefConferences,
  fetchCrossrefVenueSweep,
  isBannedHostOrVenue,
} from "../connectors/crossref";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  count,
  date,
  id,
  httpUrl,
  job,
  venueFailure,
  type ConnectorType,
  type Direction,
  type JobProgress,
  type Venue,
} from "@/shared";
import { repository, type Repository } from "../db";
import { radarItems, radarEntries, scholars, venues } from "../db/schema";
import {
  computeUniqueKey,
  distinctKey,
  normalizeDoi,
  normalizeTitle,
} from "../connectors/dedupe";
import { hasVerifiedVenueScope } from "../connectors/venue-scope";
import {
  abortable,
  normalizedPaperCandidate,
  type SourceConnector,
  type NormalizedPaperCandidate,
} from "../connectors/types";
import { getConnector, radarHooks, type ScholarWork } from "../connectors/registry";
import { coarseFilter, scoreCandidates } from "../ai/scorer";
import type { PatrolCheckpoints } from "./patrol-checkpoints";

const candidate = normalizedPaperCandidate.extend({
  rawSource: normalizedPaperCandidate.shape.rawSource.default("manual"),
  venueId: id.optional(),
});
export type Candidate = z.infer<typeof candidate> & { scholarIds?: string[] };
export const syncInput = z.strictObject({
  async: z.boolean().optional(),
  stream: z.enum(["latest", "backfill"]).optional(),
  directionIds: z.array(id).optional(),
  venueIds: z.array(id).optional(),
  year: archiveYear.optional(),
  since: date.optional(),
  limit: z.int().positive().max(1000).optional(),
  candidates: z.array(candidate).max(1000).optional(),
  useLlm: z.boolean().optional(),
});

export type SyncInput = z.infer<typeof syncInput>;
export const syncResult = z.strictObject({
  job,
  fetched: count,
  scanned: count,
  keptHigh: count,
  keptMedium: count,
  keptLow: count,
  failedVenues: z.array(venueFailure),
  scoringMode: z.enum(["llm", "rules"]),
  filtered: count,
  inserted: count,
  updated: count,
});

export type Registry = {
  getConnector: (type: ConnectorType) => SourceConnector;
};

export type Transaction = Parameters<Parameters<Repository["db"]["transaction"]>[0]>[0];
export type Checkpoint = {
  index: number;
  cursor?: string;
  remaining?: number;
  fallback?: boolean;
  journal?: { offset: number; matched: number; cursor?: string; evidence: boolean };
};
export type Slice = {
  directionId?: string;
  year?: number | "classic";
  yearFrom?: number;
  yearTo?: number;
  /** True for per-enabled-venue annual sweeps backed by the year ledger. */
  annual?: boolean;
  sourceIds?: string[];
  venueIds?: string[];
  connectorVenueId?: string;
  query?: string;
  sort?: "cited_by_count:desc" | "publication_date:desc";
  label?: string;
};
export type Plan = {
  venueIds: string[];
  directionIds: string[];
  followed: boolean;
  slices?: Slice[];
  sourceIds: string[];
};
export function initialStats() {
  return {
    fetched: 0,
    keptHigh: 0,
    keptMedium: 0,
    keptLow: 0,
    overLimit: 0,
    scoring: {
      model: null as string | null,
      tokens: 0,
      llmScored: 0,
      failedBatches: 0,
      heuristic: 0,
    },
  };
}
export type Execution = {
  repo: Repository;
  signal: AbortSignal;
  asOf: string;
  plan: Plan;
  checkpoint: Checkpoint;
  progress: JobProgress;
  stats: ReturnType<typeof initialStats>;
  report: (phase?: JobProgress["phase"], immediate?: boolean) => void;
  commit: (work: (tx: Transaction) => void, next: Checkpoint) => void;
  patrol?: PatrolCheckpoints;
  networkAborted?: boolean;
  networkAbortReason?: string | null;
};

const NETWORK_ERROR_CODES = new Set([
  "ENOTFOUND",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ECONNRESET",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);

export function isNetworkDisconnectError(error: unknown, depth = 0): boolean {
  if (!error || depth > 3) return false;
  if (error instanceof OpenAlexQuotaError) return false;
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return true;
    const code = (error as Error & { code?: unknown }).code;
    if (typeof code === "string" && NETWORK_ERROR_CODES.has(code)) return true;
    if (
      /fetch failed|network error|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ECONNRESET|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|timed? ?out|请求超时/i.test(
        error.message,
      )
    ) {
      return true;
    }
    if ("cause" in error && error.cause) {
      return isNetworkDisconnectError(error.cause, depth + 1);
    }
  }
  return false;
}

const COLLECT_NETWORK_CIRCUIT_THRESHOLD = 8;
const COLLECT_SLEEP_GAP_MS = 60_000;

export { isBannedHostOrVenue } from "../connectors/crossref";

export function isWhitelistedCandidate(
  row: Candidate,
  enabledVenues: Array<
    Pick<Venue, "id" | "abbr" | "fullName" | "connectorType" | "connectorConfig">
  >,
): boolean {
  if (isBannedHostOrVenue(row.venueFullName ?? row.venueAbbr, row.externalUrl)) {
    return false;
  }
  const explicitVenue = enabledVenues.find((v) => row.venueId === v.id);
  if (explicitVenue) return hasVerifiedVenueScope(row, explicitVenue.abbr);
  if (
    row.rawSource === "arxiv" &&
    enabledVenues.some((v) => v.connectorType === "arxiv")
  ) {
    return true;
  }
  if (row.venueSourceId) {
    const sid = row.venueSourceId.toUpperCase();
    const source = enabledVenues.find(
      (v) =>
        v.connectorType === "openalex" &&
        typeof v.connectorConfig.sourceId === "string" &&
        v.connectorConfig.sourceId.toUpperCase() === sid,
    );
    if (source) return hasVerifiedVenueScope(row, source.abbr);
  }
  const candidateVenueNames = [row.venueFullName, row.venueAbbr]
    .filter((v): v is string => !!v?.trim())
    .map((v) => v.trim().toLowerCase());
  if (candidateVenueNames.length > 0) {
    for (const v of enabledVenues) {
      const abbr = v.abbr.trim().toLowerCase();
      const full = v.fullName.trim().toLowerCase();
      if (candidateVenueNames.includes(abbr) || candidateVenueNames.includes(full)) {
        return hasVerifiedVenueScope(row, v.abbr);
      }
    }
  }
  if (row.scholarIds?.length) return true;
  return false;
}

export function offsetDay(day: string, days: number) {
  return new Date(Date.parse(day) + days * 86400_000).toISOString().slice(0, 10);
}

export function venueError(provider: string, error: unknown, year?: number) {
  if (error instanceof OpenAlexQuotaError) return error.message;
  const message = publicError(error);
  if (provider === "dblp" && /captcha|bot|人机|校验|429|403|限流/i.test(message))
    return "DBLP 触发人机校验限流，稍后可单刊重试";
  if (provider === "openreview" && /40[13]|429|限制|forbidden|access/i.test(message))
    return "OpenReview " + (year ?? "") + " 返回访问限制";
  if (provider === "openalex" && /\b401\b/.test(message)) {
    return getOpenAlexApiKey()
      ? "OpenAlex API Key 无效或额度受限(401)，已切备源"
      : "OpenAlex 共享额度受限(401)，建议配置免费 OPENALEX_API_KEY，已切备源";
  }
  const source =
    (
      {
        crossref: "Crossref",
        openalex: "OpenAlex",
        dblp: "DBLP",
        openreview: "OpenReview",
        pmlr: "PMLR",
        acl_anthology: "ACL Anthology",
      } as Record<string, string>
    )[provider] ?? provider;
  if (/超时|timed? ?out/i.test(message)) return source + " 检索超时，可单刊重试";
  if (/429|限流/.test(message)) return source + " 请求受限，稍后可单刊重试";
  const status = message.match(/\b[45]\d\d\b/)?.[0];
  return (
    source + " 检索失败" + (status ? "（HTTP " + status + "）" : "") + "，可单刊重试"
  );
}

export function publicError(error: unknown) {
  if (!(error instanceof Error)) return "采集失败";
  if (error.name === "TimeoutError" || error.name === "AbortError") return "请求超时";
  return error.message
    .replace(/([?&]api_key=)[^&\s]+/gi, "$1***")
    .replace(/Bearer\s+\S+/gi, "Bearer ***")
    .replace(/(api[_-]?key|token|authorization)\s*[:=]\s*[^&\s]+/gi, "$1=***")
    .slice(0, 240);
}

// Keep the request bounded while representing each enabled direction. arXiv
// searches title and abstract explicitly, alongside the configured categories.
export function directionQuery(
  directions: Direction[],
  arxiv: boolean,
  venueIndex?: number,
) {
  const phrase = (term: string) =>
    arxiv ? `(ti:"${term}" OR abs:"${term}")` : `"${term}"`;
  const groups = directions
    .filter((d) => d.enabled)
    .map((d) => {
      const terms = d.keywords
        .map((term) => term.replace(/["\\]/g, " ").trim())
        .filter((term) => term && term.length <= 80);
      if (venueIndex !== undefined && terms.length) {
        // Distribute synonyms across venues to keep each live search narrow.
        const offset = venueIndex % terms.length;
        return [...terms.slice(offset), ...terms.slice(0, offset)].slice(0, 4);
      }
      return terms.slice(0, 6);
    });
  const terms = new Set<string>();
  // OpenAlex rate-limits wide Boolean searches. Sample both halves of
  // each keyword list before spending remaining slots on adjacent synonyms.
  const maxTerms = arxiv ? 24 : venueIndex === undefined ? 8 : 4;
  for (const i of arxiv ? [0, 1, 2, 3, 4, 5] : [0, 3, 1, 4, 2, 5]) {
    for (const group of groups) {
      if (group[i]) terms.add(group[i]);
      if (terms.size === maxTerms) break;
    }
    if (terms.size === maxTerms) break;
  }
  return [...terms].map(phrase).join(" OR ");
}

// PACMHCI also publishes other proceedings. Accept only explicitly identified
// CSCW issues or the verified volume/issue pairs used by the Crossref connector.
export async function openAlexByIssn(
  issns: string[],
  from: string,
  until: string,
  signal: AbortSignal,
  cscw = false,
) {
  const url = new URL("https://api.openalex.org/works");
  url.searchParams.set(
    "filter",
    "primary_location.source.issn:" +
      issns.join("|") +
      ",from_publication_date:" +
      from +
      ",to_publication_date:" +
      until,
  );
  url.searchParams.set("per_page", "200");
  url.searchParams.set("mailto", getOpenAlexMailto());
  const apiKey = getOpenAlexApiKey();
  if (apiKey) url.searchParams.set("api_key", apiKey);
  const response = await fetch(url.href, {
    signal,
    headers: { "User-Agent": getOpenAlexUserAgent() },
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 429) {
      throw new OpenAlexQuotaError(response.status, Boolean(apiKey));
    }
    throw Error("OpenAlex HTTP " + response.status);
  }
  const data = z
    .object({ results: z.array(z.record(z.string(), z.unknown())) })
    .parse(await response.json());
  const locationSchema = z.object({
    source: z.object({ issn: z.array(z.string()) }),
  });
  const issueSchema = z.object({
    issue: z.string(),
    volume: z.string().nullish(),
  });
  const authorsSchema = z.array(
    z.object({ author: z.object({ display_name: z.string() }) }),
  );
  return data.results.flatMap((work) => {
    const source = locationSchema.safeParse(work.primary_location).data?.source;
    if (!source?.issn.some((i) => issns.includes(i))) return [];
    const biblio = issueSchema.safeParse(work.biblio).data;
    if (
      cscw &&
      (!biblio ||
        !(
          /^cscw\d*$/i.test(biblio.issue) ||
          ["10:2", "10:6", "9:2", "9:7"].includes(biblio.volume + ":" + biblio.issue)
        ))
    )
      return [];
    const title = String(work.title ?? work.display_name ?? "").trim();
    if (!title || /^PACMHCI\b.*\beditorial\b/i.test(title)) return [];
    const doi = normalizeDoi(String(work.doi ?? ""));
    const authors = authorsSchema.safeParse(work.authorships).data;
    const row = normalizedPaperCandidate.safeParse({
      title,
      doi,
      uniqueKey: computeUniqueKey({ doi, title }),
      publishedAt: work.publication_date,
      year: work.publication_year,
      authors: authors?.map((a) => a.author.display_name) ?? [],
      abstract: reconstructAbstract(work.abstract_inverted_index),
      externalUrl: doi ? "https://doi.org/" + doi : work.id,
      rawSource: "openalex",
      evidence: doi ? openAlexEvidence(work, doi, new Date().toISOString()) : undefined,
    });
    return row.success ? [row.data] : [];
  });
}

async function collect(
  ctx: Execution,
  input: SyncInput,
  directions: Direction[],
  registry: Registry,
) {
  const { repo, progress: p, plan, asOf } = ctx;
  const since =
    input.since?.slice(0, 10) ??
    (p.stream === "latest" ? offsetDay(asOf, -29) : undefined);
  const limit = input.limit ?? 20;
  const sources = plan.venueIds.map((id) => {
    const venue = repo.getVenue(id);
    if (
      venue?.abbr === adapters.archiveKey &&
      venue.connectorType === "openalex" &&
      venue.connectorConfig.sourceId === adapters.archiveSource
    )
      return {
        ...venue,
        connectorType: "dblp" as const,
        connectorConfig: { venueKey: "conf/archive" },
      };
    if (
      venue?.abbr === "TASLP" &&
      venue.connectorType === "openalex" &&
      venue.connectorConfig.sourceId === "S4210169297" &&
      (input.year ?? Number(asOf.slice(0, 4))) >= 2025
    )
      return {
        ...venue,
        connectorConfig: { ...venue.connectorConfig, sourceId: "S5407042752" },
      };
    return venue;
  });
  if (plan.followed) sources.unshift(undefined);
  // Preserve original plan indices for query rotation, merge order and ties.
  // Rebuild provider batches with only the outstanding members.
  const results: Candidate[][] = [];
  const outstanding = sources.flatMap((venue, index) => {
    const saved = ctx.patrol?.source(index);
    if (!saved) return [{ venue, index }];
    results[index] = saved.rows;
    p.scanned += saved.scanned;
    ctx.stats.overLimit += saved.overLimit;
    p.completedVenues++;
    return [];
  });
  if (ctx.patrol) {
    p.reusedVenues = p.completedVenues;
    p.remainingVenues = outstanding.length;
  }
  const groups = new Map<string, Venue[]>();
  const batches = new Map<string, Venue[]>();
  // Keep journals together for ISSN-scoped recovery. Dispatch the first
  // member of each batch before the others so workers do useful I/O in parallel.
  const priority = (v?: Venue) => (v?.kind === "journal" ? 0 : 1);
  for (const v of outstanding.map(({ venue }) => venue).sort((a, b) => priority(a) - priority(b))) {
    if (
      !v?.enabled ||
      v.abbr === "CSCW" ||
      v.connectorConfig.byTitle === true ||
      (v.connectorConfig.issn && !v.connectorConfig.sourceId) ||
      p.stream !== "latest" ||
      v.connectorType !== "openalex" ||
      registry.getConnector(v.connectorType) !== openAlexConnector
    )
      continue;
    const key = String(v.connectorConfig.apiKey ?? "");
    let group = groups.get(key);
    if (!group || group.length === 15) {
      group = [];
      groups.set(key, group);
    }
    group.push(v);
    batches.set(v.id, group);
  }
  const pending = new Map<Venue[], Promise<NormalizedPaperCandidate[]>>();
  const exhausted = new Set<string>();
  const active = new Map<number, string>();
  const collectController = new AbortController();
  const signal = AbortSignal.any([
    ctx.signal,
    collectController.signal,
    AbortSignal.timeout(28_000),
  ]);
  let consecutiveNetworkErrors = 0;
  let networkAborted = false;
  const countedFailedBatches = new Set<Venue[]>();
  async function batch(group: Venue[], onScanned: (n: number) => void) {
    const apiKey = String(group[0]!.connectorConfig.apiKey ?? "");
    try {
      if (exhausted.has(apiKey)) throw new OpenAlexQuotaError();
      return await fetchOpenAlexBatchBySources(
        group.map((v) => String(v.connectorConfig.sourceId)),
        {
          since,
          signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
          apiKey,
          year: input.year,
          onScanned,
          query: directionQuery(directions, false) || undefined,
        },
      );
    } catch (error) {
      if (!(error instanceof OpenAlexQuotaError)) throw error;
      exhausted.add(apiKey);
      return crossref(group);
    }
  }
  async function crossref(group: Venue[]) {
    const year = p.stream === "backfill" ? input.year : undefined;
    const options = {
      fromDate: year
        ? year + "-01-01"
        : (input.since?.slice(0, 10) ?? offsetDay(asOf, -30)),
      untilDate: year ? year + "-12-31" : asOf,
      rows: 100,
      signal,
    };
    const journals = group.filter((v) => v.kind === "journal");
    const query = directions.map((d) => d.keywords[0] ?? d.name).join(" ");
    const conferences = group.filter((v) => v.kind === "conference");
    const settled = await Promise.allSettled([
      fetchCrossrefJournals(journals, {
        ...options,
        query: query || undefined,
      }),
      fetchCrossrefConferences(conferences, { ...options, query }),
    ]);
    return settled.flatMap((result, i) => {
      if (result.status === "fulfilled") return result.value;
      for (const v of i === 0 ? journals : conferences)
        p.failedVenues.push({
          id: v.id,
          abbr: v.abbr,
          reason: publicError(result.reason),
        });
      p.partial = true;
      return [];
    });
  }
  const order = outstanding
    .map(({ venue: v, index }) => {
      const batch = v ? batches.get(v.id) : undefined;
      const rank = !batch ? -1 : batch[0] === v ? priority(v) : 3;
      return { index, rank };
    })
    .sort((a, b) => a.rank - b.rank);
  let next = 0;
  async function worker() {
    while (next < order.length && !networkAborted && !ctx.signal.aborted) {
      const { index } = order[next++]!;
      const venue = sources[index];
      const followed = index === 0 && plan.followed;
      const sourceId = followed
        ? "scholars"
        : plan.venueIds[index - Number(plan.followed)];
      const abbr = venue?.abbr ?? (followed ? "关注学者" : sourceId);
      const startedAt = Date.now();
      active.set(index, abbr);
      p.currentVenue = active.values().next().value ?? null;
      ctx.report("fetch", index === 0);
      let scanned = 0;
      let discarded = 0;
      let incomplete = false;
      const onScanned = (n: number, overLimit = 0) => {
        if (signal.aborted || !active.has(index)) return;
        p.scanned += n - scanned;
        scanned = n;
        discarded += overLimit;
        ctx.stats.overLimit += overLimit;
        ctx.report();
      };
      try {
        if (followed) {
          const fetchWorks = radarHooks().fetchFollowedScholarWorks;
          if (!fetchWorks) throw new Error("关注学者采集器未注册");
          const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
          const works = await abortable(deadline, () =>
            fetchWorks(repo, { since: since!, until: asOf }, deadline),
          );
          onScanned(works.length);
          consecutiveNetworkErrors = 0;
          results[index] = works
            .map(({ scholarIds, ...work }) => ({
              ...normalizedPaperCandidate.parse(work),
              scholarIds,
            }))
            .filter(
              (row) =>
                !isBannedHostOrVenue(
                  row.venueFullName ?? row.venueAbbr,
                  row.externalUrl,
                ),
            );
          continue;
        }
        if (!venue?.enabled) throw new Error("来源已移除或停用");
        const connector = registry.getConnector(venue.connectorType);
        const targeted = connector.type === "arxiv" || connector.type === "openalex";
        const query =
          targeted &&
          directionQuery(
            directions,
            connector.type === "arxiv",
            connector.type === "openalex" && p.stream === "latest" ? index : undefined,
          );
        const deadline =
          connector.type === "openalex"
            ? signal
            : connector.type === "hf_papers"
              ? AbortSignal.any([signal, AbortSignal.timeout(12_000)])
              : AbortSignal.any([signal, AbortSignal.timeout(6000)]);
        const request = {
          signal: deadline,
          config: venue.connectorConfig,
          year:
            input.year ??
            (venue.abbr === adapters.archiveKey && since
              ? Number(asOf.slice(0, 4))
              : undefined),
          limit,
          ...(query && { query }),
          ...(since && !["dblp", "openreview"].includes(connector.type) && { since }),
          ...(["openalex", "arxiv", "hf_papers"].includes(connector.type) && {
            onScanned,
          }),
          ...(connector.type === "hf_papers" && {
            matches: (row: NormalizedPaperCandidate) => !!coarseFilter(row, directions),
          }),
        };
        const group = batches.get(venue.id);
        let rows: NormalizedPaperCandidate[];
        let verifiedCscw = false;
        if (
          connector === openAlexConnector &&
          (venue.connectorConfig.byTitle ||
            (venue.connectorConfig.issn && !venue.connectorConfig.sourceId))
        ) {
          const page = await fetchCrossrefVenueSweep(venue, {
            fromDate: input.year
              ? input.year + "-01-01"
              : (since ?? offsetDay(asOf, -30)),
            untilDate: input.year ? input.year + "-12-31" : asOf,
            signal: deadline,
            maxPages: 2,
          });
          if (page.partial && !page.candidates.length) throw page.error;
          rows = page.candidates;
          onScanned(page.scanned);
          if (page.partial) incomplete = p.partial = true;
        } else if (venue.abbr === "CSCW" && connector === openAlexConnector) {
          try {
            const page = await fetchCrossrefVenueSweep(venue, {
              fromDate: input.year
                ? input.year + "-01-01"
                : (since ?? offsetDay(asOf, -30)),
              untilDate: input.year ? input.year + "-12-31" : asOf,
              signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
              maxPages: 2,
            });
            if (page.partial && !page.candidates.length) throw page.error;
            rows = page.candidates;
            onScanned(page.scanned);
            if (page.partial) incomplete = p.partial = true;
          } catch {
            rows = await openAlexByIssn(
              [PACMHCI_ISSN],
              input.year ? input.year + "-01-01" : (since ?? offsetDay(asOf, -30)),
              input.year ? input.year + "-12-31" : asOf,
              AbortSignal.any([signal, AbortSignal.timeout(8000)]),
              true,
            );
            verifiedCscw = true;
            onScanned(rows.length);
          }
        } else if (group) {
          if (!pending.has(group)) pending.set(group, batch(group, onScanned));
          rows = (await pending.get(group)!).filter((r) =>
            r.rawSource === "crossref"
              ? r.venueAbbr === venue.abbr
              : r.venueSourceId
                ? r.venueSourceId ===
                  String(venue.connectorConfig.sourceId).toUpperCase()
                : group.length === 1,
          );
          if (rows[0]?.rawSource === "crossref") onScanned(rows.length);
        } else {
          try {
            rows = await abortable(deadline, () => connector.fetchCandidates(request));
            if (
              connector.type === "openalex" &&
              p.stream === "backfill" &&
              !rows.length
            )
              rows = await crossref([venue]);
          } catch (error) {
            if (
              ["dblp", "openreview"].includes(connector.type) &&
              /202|403|429|人机|challenge|超时|timeout|timed out/i.test(
                publicError(error),
              )
            ) {
              const page = await fetchCrossrefVenueSweep(venue, {
                fromDate: input.year
                  ? input.year + "-01-01"
                  : (since ?? offsetDay(asOf, -30)),
                untilDate: input.year ? input.year + "-12-31" : asOf,
                signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
                maxPages: 1,
                preferPrefix: true,
              });
              if (
                page.partial &&
                !page.candidates.length &&
                !/分页达到上限/.test(String(page.error))
              )
                throw page.error;
              if (page.partial && !/分页达到上限/.test(String(page.error)))
                incomplete = p.partial = true;
              rows = page.candidates;
              onScanned(page.scanned);
            } else if (error instanceof OpenAlexQuotaError)
              rows = await crossref([venue]);
            else throw error;
          }
          if (!scanned) onScanned(rows.length);
        }
        consecutiveNetworkErrors = 0;
        discarded += Math.max(0, rows.length - limit);
        ctx.stats.overLimit += Math.max(0, rows.length - limit);
        results[index] = z
          .array(normalizedPaperCandidate)
          .parse(
            rows
              .filter(
                (row) =>
                  verifiedCscw ||
                  (venue.abbr === adapters.archiveKey &&
                    row.rawSource === "crossref" &&
                    row.venueAbbr === adapters.archiveKey) ||
                  hasVerifiedVenueScope(row, venue.abbr),
              )
              .slice(0, limit),
          )
          .map((row) => ({
            ...row,
            venueId: venue.id,
            venueAbbr: venue.abbr,
            venueFullName: row.venueFullName ?? venue.fullName,
            venueTier: row.venueTier ?? venue.rankValue ?? undefined,
            rawSource: row.rawSource === "crossref" ? "crossref" : connector.type,
          }))
          .filter(
            (row) =>
              !isBannedHostOrVenue(row.venueFullName ?? row.venueAbbr, row.externalUrl),
          );
      } catch (error) {
        ctx.signal.throwIfAborted();
        if (networkAborted) break;
        p.failedVenues.push({ id: sourceId, abbr, reason: publicError(error) });
        p.partial = true;
        const elapsedMs = Date.now() - startedAt;
        const group = venue ? batches.get(venue.id) : undefined;
        if (elapsedMs > COLLECT_SLEEP_GAP_MS) {
          networkAborted = true;
          ctx.networkAborted = true;
          ctx.networkAbortReason =
            "检测到系统休眠或网络中断（单批耗时超过 60 秒），巡检已提前熔断";
          collectController.abort();
        } else if (isNetworkDisconnectError(error)) {
          const alreadyCounted = group ? countedFailedBatches.has(group) : false;
          if (!alreadyCounted) {
            if (group) countedFailedBatches.add(group);
            consecutiveNetworkErrors++;
          }
          if (consecutiveNetworkErrors >= COLLECT_NETWORK_CIRCUIT_THRESHOLD) {
            networkAborted = true;
            ctx.networkAborted = true;
            ctx.networkAbortReason =
              "连续 " +
              consecutiveNetworkErrors +
              " 个来源网络异常或超时，巡检已提前熔断";
            collectController.abort();
          }
        }
      } finally {
        active.delete(index);
        p.completedVenues++;
        p.currentVenue = active.values().next().value ?? null;
        if (!ctx.signal.aborted) {
          // A provider may return usable rows alongside an incomplete page
          // or a failed subgroup. Publish them, but leave the source pending.
          if (ctx.patrol && results[index] && !incomplete &&
              !p.failedVenues.some((failure) => failure.id === sourceId)) {
            p.remainingVenues = (p.remainingVenues ?? p.totalVenues) - 1;
            ctx.patrol.saveSource(index, { rows: results[index], scanned, overLimit: discarded });
          } else {
            ctx.report("fetch", true);
          }
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, order.length) }, worker));
  if (p.remainingVenues) p.partial = true;
  return results.flat();
}

type Score = {
  aiScore: number;
  matchedDirectionIds: string[];
  aiTldr: string | null;
  aiTransferNote: string | null;
};
type Ranked = { candidate: Candidate; score: Score };

function isPublisherDoi(doi?: string) {
  const norm = normalizeDoi(doi);
  return Boolean(norm && !norm.startsWith("10.48550/arxiv."));
}

function samePublication(a: Pick<Candidate, "title" | "uniqueKey"> & {
  doi?: string | null; arxivId?: string | null; externalUrl?: string | null;
  venueId?: string | null; publishedAt?: string | null;
}, b: Candidate) {
  if (strong(a) || strong(b)) return matchesWork(a, b);
  const sameEdition = !!a.venueId && a.venueId === b.venueId && !!a.publishedAt &&
    a.publishedAt.slice(0, 4) === (b.publishedAt?.slice(0, 4) ?? String(b.year));
  return exactTitle(a.title) === exactTitle(b.title) && (a.externalUrl === b.externalUrl || sameEdition);
}

function mergeCandidates(previous: Candidate, row: Candidate): Candidate {
  const prevPubDoi = isPublisherDoi(previous.doi);
  const rowPubDoi = isPublisherDoi(row.doi);
  const doi = rowPubDoi
    ? row.doi
    : prevPubDoi
      ? previous.doi
      : (previous.doi ?? row.doi);
  const preferRowKey =
    (rowPubDoi && !prevPubDoi) ||
    (previous.uniqueKey.startsWith("title:") && !row.uniqueKey.startsWith("title:"));
  const abstract =
    (row.abstract?.trim().length ?? 0) > (previous.abstract?.trim().length ?? 0)
      ? row.abstract
      : (previous.abstract ?? row.abstract);
  const authors =
    row.authors.length > previous.authors.length ? row.authors : previous.authors;
  const profileRichness = (list?: Candidate["authorProfiles"]) =>
    (list ?? []).reduce(
      (sum, a) => sum + 1 + (a.openAlexId ? 2 : 0) + (a.affiliation ? 1 : 0),
      0,
    );
  const authorProfiles =
    profileRichness(row.authorProfiles) > profileRichness(previous.authorProfiles)
      ? row.authorProfiles
      : (previous.authorProfiles ?? row.authorProfiles);
  const citationCount =
    previous.citationCount != null && row.citationCount != null
      ? Math.max(previous.citationCount, row.citationCount)
      : (previous.citationCount ?? row.citationCount);
  const venueId = previous.venueId ?? row.venueId;
  const venueAbbr = previous.venueId
    ? previous.venueAbbr
    : row.venueId
      ? row.venueAbbr
      : (previous.venueAbbr ?? row.venueAbbr);
  const venueFullName = previous.venueFullName ?? row.venueFullName;
  const venueTier = previous.venueTier ?? row.venueTier;
  const venueSourceId = previous.venueSourceId ?? row.venueSourceId;
  const scholarIds = [
    ...new Set([...(previous.scholarIds ?? []), ...(row.scholarIds ?? [])]),
  ];
  return {
    ...previous,
    ...row,
    evidence: combineEvidence(previous.evidence, row.evidence),
    uniqueKey: preferRowKey ? row.uniqueKey : previous.uniqueKey,
    title: previous.title || row.title,
    authors,
    ...(authorProfiles?.length ? { authorProfiles } : {}),
    abstract,
    doi,
    arxivId: previous.arxivId ?? row.arxivId,
    oaPdfUrl: previous.oaPdfUrl ?? row.oaPdfUrl,
    externalUrl: previous.externalUrl || row.externalUrl,
    citationCount,
    publishedAt: previous.publishedAt ?? row.publishedAt,
    year: previous.year ?? row.year,
    venueId,
    venueAbbr,
    ...(venueFullName ? { venueFullName } : {}),
    ...(venueTier ? { venueTier } : {}),
    ...(venueSourceId ? { venueSourceId } : {}),
    rawSource: previous.venueId ? previous.rawSource : row.rawSource,
    ...(scholarIds.length ? { scholarIds } : {}),
  };
}

export function deduplicateCandidates(rows: Candidate[]): Candidate[] {
  const byKey = new Map<string, Candidate>();
  const byTitle = new Map<string, Candidate>();
  const list: Candidate[] = [];

  const replaceInList = (oldItem: Candidate, merged: Candidate) => {
    const idx = list.indexOf(oldItem);
    if (idx !== -1) list[idx] = merged;
    byKey.delete(oldItem.uniqueKey);
    byKey.set(merged.uniqueKey, merged);
    const norm = normalizeTitle(merged.title);
    if (norm) byTitle.set(norm, merged);
  };

  for (const candidate of rows) {
    const collision = byKey.get(candidate.uniqueKey);
    const row = collision && !samePublication(collision, candidate)
      ? { ...candidate, uniqueKey: distinctKey(candidate) } : candidate;
    const existingByKey = byKey.get(row.uniqueKey);
    if (existingByKey) {
      replaceInList(existingByKey, mergeCandidates(existingByKey, row));
      continue;
    }
    const normTitle = normalizeTitle(row.title);
    const existingByTitle = normTitle ? byTitle.get(normTitle) : undefined;
    const bothManualWithoutScholar =
      existingByTitle &&
      existingByTitle.rawSource === "manual" &&
      row.rawSource === "manual" &&
      !existingByTitle.scholarIds?.length &&
      !row.scholarIds?.length;
    if (
      existingByTitle &&
      !bothManualWithoutScholar &&
      samePublication(existingByTitle, row)
    ) {
      replaceInList(existingByTitle, mergeCandidates(existingByTitle, row));
      continue;
    }

    list.push(row);
    byKey.set(row.uniqueKey, row);
    if (normTitle && !existingByTitle) byTitle.set(normTitle, row);
  }

  return list;
}

function diversify(items: Ranked[], fields?: Map<string, string>) {
  const groups = new Map<string, Ranked[]>();
  for (const item of items.sort((a, b) => b.score.aiScore - a.score.aiScore)) {
    const key = item.candidate.scholarIds?.length
      ? "scholars"
      : (item.score.matchedDirectionIds[0] ??
        fields?.get(item.candidate.venueId ?? "") ??
        fields?.get(item.candidate.venueAbbr ?? "") ??
        "other");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  const ordered: Ranked[] = [];
  while (ordered.length < items.length) {
    for (const group of groups.values()) {
      const item = group.shift();
      if (item) ordered.push(item);
    }
  }
  return ordered;
}

function verifiedScholars(tx: Transaction) {
  const ids = new Set<string>();
  for (const row of tx
    .select({ id: scholars.id, openAlexId: scholars.openAlexId })
    .from(scholars)
    .where(isNotNull(scholars.followedAt))
    .all()) {
    ids.add(row.id);
    ids.add(row.openAlexId);
  }
  return ids;
}

function publish(
  tx: Transaction,
  ctx: Execution,
  items: Ranked[],
  directions: Direction[],
  classic: boolean,
  curated: boolean,
  minScore?: number,
  balanced = false,
) {
  const { progress: p, asOf, stats } = ctx;
  const latest = p.stream === "latest";
  const followed = ctx.plan.followed ? verifiedScholars(tx) : new Set<string>();
  const venueById = new Map<
    string,
    { id: string; abbr: string; fullName: string; rankValue: string | null }
  >();
  const venueByName = new Map<
    string,
    { id: string; abbr: string; fullName: string; rankValue: string | null }
  >();
  const venueBySourceId = new Map<
    string,
    { id: string; abbr: string; fullName: string; rankValue: string | null }
  >();
  for (const v of tx.select().from(venues).all()) {
    const info = {
      id: v.id,
      abbr: v.abbr,
      fullName: v.fullName,
      rankValue: v.rankValue ?? null,
    };
    venueById.set(v.id, info);
    venueByName.set(v.abbr.trim().toLowerCase(), info);
    venueByName.set(v.fullName.trim().toLowerCase(), info);
    const sourceId = v.connectorConfig?.sourceId;
    if (
      v.connectorType === "openalex" &&
      typeof sourceId === "string" &&
      /^S\d+$/i.test(sourceId)
    ) {
      venueBySourceId.set(sourceId.toUpperCase(), info);
    }
  }
  const existingByTitle = new Map<string, typeof radarItems.$inferSelect>();
  if (curated) {
    for (const row of tx.select().from(radarItems).all()) {
      const norm = normalizeTitle(row.title);
      if (norm && !existingByTitle.has(norm)) existingByTitle.set(norm, row);
    }
  }
  const evidence: ScholarWork[] = [];
  const taclId = venueByName.get("tacl")?.id;
  const taclByTitle = new Map<string, typeof radarItems.$inferSelect>();
  if (
    taclId &&
    items.some(
      ({ candidate }) => candidate.venueId === taclId || candidate.venueAbbr === "TACL",
    )
  ) {
    for (const row of tx
      .select()
      .from(radarItems)
      .where(eq(radarItems.venueId, taclId))
      .all()) {
      const title = normalizeTitle(row.title);
      if (title && (!taclByTitle.has(title) || row.doi)) taclByTitle.set(title, row);
    }
  }
  let slots = curated
    ? 20 -
      tx
        .select({ n: sql<number>`count(*)` })
        .from(radarEntries)
        .where(and(eq(radarEntries.stream, "latest"), eq(radarEntries.day, asOf)))
        .get()!.n
    : Infinity;
  for (const { candidate, score } of items) {
    let c = candidate;
    // Connector hooks can bypass candidate parsing. Recheck URLs before writing.
    httpUrl.parse(c.externalUrl);
    httpUrl.optional().parse(c.oaPdfUrl);
    if (isBannedHostOrVenue(c.venueFullName ?? c.venueAbbr, c.externalUrl)) {
      continue;
    }
    const scholarIds = c.scholarIds?.filter((id) => followed.has(id)) ?? [];
    if (scholarIds.length) evidence.push({ ...c, scholarIds });
    const scholarQualified =
      scholarIds.length > 0 &&
      (score.matchedDirectionIds.length > 0 || score.aiScore >= 55);
    if (!balanced && !scholarQualified && !score.matchedDirectionIds.length) continue;
    const boostedScore = scholarQualified
      ? Math.min(95, score.aiScore + 8)
      : score.aiScore;
    if (minScore !== undefined && boostedScore < minScore) continue;
    if (curated && !scholarQualified && boostedScore < (balanced ? 45 : 80)) continue;
    if (slots <= 0 && !ctx.patrol?.hasScore(c)) continue;
    const effectiveScore: Score = { ...score, aiScore: boostedScore };
    let existing = tx
      .select()
      .from(radarItems)
      .where(eq(radarItems.uniqueKey, c.uniqueKey))
      .get();
    if (existing && !samePublication(existing, c)) {
      c = { ...c, uniqueKey: distinctKey(c) };
      existing = tx.select().from(radarItems).where(eq(radarItems.uniqueKey, c.uniqueKey)).get();
    }
    const isTacl = !!taclId && (c.venueId === taclId || c.venueAbbr === "TACL");
    if (!existing && isTacl) {
      const byTitle = taclByTitle.get(normalizeTitle(c.title));
      if (
        byTitle &&
        !incompatible(byTitle, c) &&
        exactTitle(byTitle.title) === exactTitle(c.title) &&
        (!byTitle.doi || !c.doi || normalizeDoi(byTitle.doi) === normalizeDoi(c.doi))
      ) {
        existing = byTitle;
      }
    }
    if (!existing && curated) {
      const norm = normalizeTitle(c.title);
      const byTitle = norm ? existingByTitle.get(norm) : undefined;
      if (byTitle && samePublication(byTitle, c)) existing = byTitle;
    }
    if (existing) recordRadarEvidence(tx, existing.id, c);
    if (curated && existing?.triageStatus === "dismissed") continue;
    if (ctx.patrol && existing && existing.triageStatus !== "new") continue;
    const prior =
      existing &&
      tx
        .select()
        .from(radarEntries)
        .where(
          and(
            eq(radarEntries.stream, p.stream),
            eq(radarEntries.radarItemId, existing.id),
          ),
        )
        .get();
    if (curated && prior && existing) {
      if (!existing.aiTldr && !existing.aiTransferNote &&
          ctx.patrol?.canUpgrade(c, existing, prior)) {
        tx.update(radarItems).set(effectiveScore).where(eq(radarItems.id, existing.id)).run();
        tx.update(radarEntries)
          .set({ score: effectiveScore.aiScore, directionIds: effectiveScore.matchedDirectionIds })
          .where(eq(radarEntries.id, prior.id)).run();
        sourceEvent(tx, ctx.repo, "radar.published", existing.id, p.stream);
        p.updated++;
      } else {
        p.duplicates++;
      }
      continue;
    }
    if (slots <= 0) continue;
    const matchedVenue =
      (c.venueId ? venueById.get(c.venueId) : undefined) ??
      (c.venueSourceId
        ? venueBySourceId.get(c.venueSourceId.toUpperCase())
        : undefined) ??
      (c.venueFullName
        ? venueByName.get(c.venueFullName.trim().toLowerCase())
        : undefined) ??
      (c.venueAbbr ? venueByName.get(c.venueAbbr.trim().toLowerCase()) : undefined);
    const resolvedVenueId = c.venueId ?? matchedVenue?.id;
    const resolvedVenueAbbr = matchedVenue?.abbr ?? c.venueAbbr;
    const resolvedVenueFullName = matchedVenue?.fullName ?? c.venueFullName ?? null;
    const resolvedVenueTier = matchedVenue?.rankValue ?? c.venueTier ?? null;
    const {
      uniqueKey,
      title,
      authors,
      authorProfiles,
      externalUrl,
      abstract,
      doi,
      arxivId,
      oaPdfUrl,
      citationCount,
      publishedAt,
    } = c;
    const values = {
      uniqueKey,
      title,
      authors,
      authorProfiles: authorProfiles ?? [],
      venueFullName: resolvedVenueFullName,
      venueTier: resolvedVenueTier,
      externalUrl,
      abstract,
      doi,
      arxivId,
      oaPdfUrl,
      citationCount,
      publishedAt: publishedAt?.length === 4 ? undefined : publishedAt,
      venueId: resolvedVenueId,
      ...effectiveScore,
    };
    const itemId =
      existing?.id ??
      tx.insert(radarItems).values(values).returning({ id: radarItems.id }).get().id;
    if (!existing) recordRadarEvidence(tx, itemId, c);
    let inserted: typeof radarItems.$inferSelect | undefined;
    if (!existing && curated) {
      const norm = normalizeTitle(title);
      inserted = tx
        .select()
        .from(radarItems)
        .where(eq(radarItems.id, itemId))
        .get();
      if (norm && inserted) existingByTitle.set(norm, inserted);
    }
    if (existing) {
      const enrich = {
        doi: isTacl && !existing.doi ? doi : undefined,
        ...(!latest && effectiveScore.aiScore > (existing.aiScore ?? 0)
          ? { aiScore: effectiveScore.aiScore }
          : {}),
        ...(!latest &&
        effectiveScore.matchedDirectionIds.some(
          (id) => !existing.matchedDirectionIds.includes(id),
        )
          ? {
              matchedDirectionIds: [
                ...new Set([
                  ...existing.matchedDirectionIds,
                  ...effectiveScore.matchedDirectionIds,
                ]),
              ],
            }
          : {}),
        abstract: existing.abstract ? undefined : abstract,
        externalUrl: httpUrl.safeParse(existing.externalUrl).success
          ? undefined
          : externalUrl,
        oaPdfUrl: httpUrl.safeParse(existing.oaPdfUrl).success ? undefined : oaPdfUrl,
        citationCount: existing.citationCount == null ? citationCount : undefined,
        venueId: existing.venueId ? undefined : resolvedVenueId,
        authorProfiles:
          (!existing.authorProfiles || existing.authorProfiles.length === 0) &&
          authorProfiles?.length
            ? authorProfiles
            : undefined,
        venueFullName: existing.venueFullName
          ? undefined
          : (resolvedVenueFullName ?? undefined),
        venueTier: existing.venueTier ? undefined : (resolvedVenueTier ?? undefined),
      };
      if (latest) {
        const { uniqueKey: _ignoredKey, ...updateValues } = values;
        void _ignoredKey;
        tx.update(radarItems)
          .set({
            ...updateValues,
            authors: authors.length ? authors : existing.authors,
            abstract: abstract?.trim() || existing.abstract,
            publishedAt: values.publishedAt || existing.publishedAt,
            doi: doi || existing.doi,
            arxivId: arxivId || existing.arxivId,
            oaPdfUrl: oaPdfUrl || existing.oaPdfUrl,
            citationCount: citationCount ?? existing.citationCount,
            authorProfiles: authorProfiles?.length
              ? authorProfiles
              : existing.authorProfiles,
            venueFullName: resolvedVenueFullName ?? existing.venueFullName,
            venueTier: resolvedVenueTier ?? existing.venueTier,
            venueId: resolvedVenueId ?? existing.venueId,
            fetchedAt: new Date().toISOString(),
          })
          .where(eq(radarItems.id, itemId))
          .run();
      } else if (Object.values(enrich).some((v) => v != null)) {
        tx.update(radarItems).set(enrich).where(eq(radarItems.id, itemId)).run();
      }
    }
    const publicationDate = publishedAt?.slice(0, 10) ?? c.year?.toString() ?? null;
    const ids = [
      ...new Set([
        ...(prior?.directionIds ?? []),
        ...effectiveScore.matchedDirectionIds,
      ]),
    ];
    const match = directions.find(
      (d) => d.id === effectiveScore.matchedDirectionIds[0],
    );
    const isClassic = classic || !!prior?.classic;
    const reason = [
      !latest &&
        (isClassic
          ? "领域经典必读"
          : (publicationDate?.slice(0, 4) ?? "历史") + " 补档") +
          (citationCount != null ? `（引用 ${citationCount}）` : ""),
      balanced && "跨学科发现",
      scholarIds.length > 0 && "关注学者新作",
      match && `命中「${match.name}」`,
      !c.abstract?.trim() && effectiveScore.aiScore < 65 && "证据不足待核（缺摘要）",
      latest && resolvedVenueAbbr,
      latest && publicationDate,
    ]
      .filter(Boolean)
      .join(" · ");
    const entry = {
      radarItemId: itemId,
      stream: p.stream,
      day: prior?.day ?? asOf,
      publicationDate: publicationDate ?? prior?.publicationDate,
      score: latest
        ? effectiveScore.aiScore
        : Math.max(effectiveScore.aiScore, prior?.score ?? 0),
      recommendReason: prior?.classic && !classic ? prior.recommendReason : reason,
      directionIds: ids,
      scholarIds,
      classic: isClassic,
    };
    if (prior) {
      tx.update(radarEntries).set(entry).where(eq(radarEntries.id, prior.id)).run();
      p.updated++;
    } else {
      if (inserted && ctx.patrol?.needsScore(c)) {
        const stored = tx.insert(radarEntries).values(entry).returning().get();
        ctx.patrol.rememberFallback(c, inserted, stored);
      } else {
        tx.insert(radarEntries).values(entry).run();
      }
      p.inserted++;
      slots--;
    }
    sourceEvent(tx, ctx.repo, "radar.published", itemId, p.stream);
    if (effectiveScore.aiScore >= 80) stats.keptHigh++;
    else if (effectiveScore.aiScore >= 65) stats.keptMedium++;
    else stats.keptLow++;
  }
  if (evidence.length) radarHooks().upsertScholarEvidence?.(tx, evidence);
}

export async function processBatch(
  ctx: Execution,
  rows: Candidate[],
  directions: Direction[],
  options: {
    useLlm?: boolean;
    classic?: boolean;
    curated?: boolean;
    strictWhitelist?: boolean;
    minScore?: number;
    onPublished?: (tx: Transaction, matched: number) => void;
    next: Checkpoint;
    deadline: AbortSignal;
  },
) {
  const { progress: p, stats } = ctx;
  ctx.report("filter");
  const enabledVenues = options.strictWhitelist
    ? ctx.repo.listVenues().filter((v) => v.enabled)
    : [];
  const balanced =
    !directions.length &&
    enabledVenues.length > 0 &&
    Boolean(
      ctx.repo.client
        .prepare("SELECT 1 FROM workspace_state WHERE discovery_mode='balanced'")
        .get(),
    );
  const fields = new Map<string, string>();
  if (balanced)
    for (const venue of enabledVenues) {
      const field = String(venue.connectorConfig.field ?? "other");
      fields.set(venue.id, field);
      fields.set(venue.abbr, field);
    }
  const allowedRows = rows.filter((row) => {
    if (isBannedHostOrVenue(row.venueFullName ?? row.venueAbbr, row.externalUrl))
      return false;
    if (
      options.strictWhitelist &&
      enabledVenues.length > 0 &&
      !isWhitelistedCandidate(row, enabledVenues)
    ) {
      return false;
    }
    return true;
  });
  const deduped = deduplicateCandidates(allowedRows);
  stats.fetched += rows.length;
  p.duplicates += allowedRows.length - deduped.length;
  const before = p.scored;
  ctx.report("score");
  ctx.patrol?.checkInputs();
  const result = await scoreCandidates(
    deduped,
    directions,
    contextProfile(ctx.repo),
    options.useLlm,
    {
      signal: options.deadline,
      scores: ctx.patrol?.scores,
      onScored: (n) => {
        p.scored = before + n;
        ctx.report();
      },
    },
    { balanced },
  );
  ctx.signal.throwIfAborted();
  const items: Ranked[] = [...result.items];
  p.scored = before + items.length;
  p.filtered = Math.max(0, p.scanned - stats.overLimit - p.duplicates - p.scored);
  stats.scoring.model = result.stats.model;
  stats.scoring.tokens += result.stats.tokens;
  stats.scoring.llmScored += result.stats.llmScored;
  stats.scoring.failedBatches += result.stats.failedBatches;
  stats.scoring.heuristic = p.scored - stats.scoring.llmScored;
  if (
    options.deadline.aborted ||
    result.stats.failedBatches ||
    (result.stats.model && result.stats.llmScored < Math.min(20, result.items.length))
  )
    p.partial = true;
  ctx.report("commit");
  ctx.commit((tx) => {
    const before = p.inserted + p.updated;
    publish(
      tx,
      ctx,
      options.curated ? diversify(items, fields) : items,
      directions,
      !!options.classic,
      !!options.curated,
      options.minScore,
      balanced,
    );
    options.onPublished?.(tx, p.inserted + p.updated - before);
  }, options.next);
}

export async function executeRadar(
  ctx: Execution,
  input: SyncInput,
  registry: Registry = { getConnector },
) {
  const { repo, asOf, progress: p } = ctx;
  const directions = repo
    .listDirections()
    .filter((d) => d.enabled && ctx.plan.directionIds.includes(d.id));
  let rows: Candidate[];
  if (input.candidates) {
    rows = input.candidates.slice(0, input.limit);
    p.scanned = rows.length;
  } else {
    rows = await collect(ctx, input, directions, registry);
    if (ctx.networkAborted && rows.length === 0) return;
  }
  const since = input.since?.slice(0, 10) ?? offsetDay(asOf, -29);
  const cutoff = offsetDay(asOf, -30);
  rows = rows.filter((row) => {
    // DBLP supplies only a year, even though its V2 adapter formats January 1.
    if (row.rawSource === "dblp") row.publishedAt = undefined;
    const day = row.publishedAt?.slice(0, 10);
    if (p.stream === "latest")
      return day && day.length === 10 && day >= since && day <= asOf;
    const year = row.year ?? input.year;
    return day ? day <= cutoff : !!year && year <= Number(asOf.slice(0, 4));
  });
  for (const row of rows) {
    row.year ??= input.year;
    if (input.candidates) {
      const venue = row.venueId ? repo.getVenue(row.venueId) : undefined;
      row.venueAbbr = venue?.abbr ?? row.venueAbbr;
      row.venueFullName = venue?.fullName ?? row.venueFullName;
      row.venueTier = venue?.rankValue ?? row.venueTier;
    }
  }
  const deadline = AbortSignal.any([ctx.signal, AbortSignal.timeout(50_000)]);
  await processBatch(ctx, rows, directions, {
    useLlm: input.useLlm,
    deadline,
    curated: p.stream === "latest" && !input.candidates,
    strictWhitelist: !input.candidates && p.stream === "latest",
    next: { index: 1 },
  });
}

export async function runRadarSync(
  input: z.input<typeof syncInput>,
  registry?: Registry,
) {
  const { runInline } = await import("./job-runner");
  return runInline(repository(), syncInput.parse(input), registry);
}
