import { openAlexEvidence } from "@/shared/publication-status";
import {maxYear} from "@/shared/backfill-range";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { AuthorProfile, Venue } from "@/shared/domain";
import { isFrontMatter } from "../ai/scorer";
import {
  abortable,
  normalizedPaperCandidate,
  type ConnectorValidation,
  type FetchInput as BaseFetchInput,
  type NormalizedPaperCandidate,
  type SourceConnector,
} from "./types";
import {
  computeUniqueKey,
  extractArxivId,
  normalizeDoi,
  normalizeTitle,
} from "./dedupe";

const API_BASE = "https://api.openalex.org";
type FetchInput = BaseFetchInput & {
  query?: string;
  batch?: boolean;
  onScanned?: (count: number) => void;
};

const DEFAULT_TIMEOUT_MS = 6_000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 500;
const MAX_RETRY_AFTER_MS = 10_000;
const JITTER_MS = 150;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export function getOpenAlexApiKey(configKey?: string): string | undefined {
  return process.env.OPENALEX_API_KEY?.trim() || configKey?.trim() || undefined;
}

export function sanitizeOpenAlexDetail(detail: string): string {
  return detail
    .replace(/([?&]api_key=)[^&\s]+/gi, "$1***")
    .replace(/(api[_-]?key|token|authorization)\s*[:=]\s*[^&\s]+/gi, "$1=***")
    .replace(/Bearer\s+\S+/gi, "Bearer ***");
}

export class OpenAlexQuotaError extends Error {
  readonly status: 401 | 429;
  readonly hasApiKey: boolean;

  constructor(
    status: 401 | 429 = 429,
    hasApiKey = Boolean(getOpenAlexApiKey()),
  ) {
    const message =
      status === 401
        ? hasApiKey
          ? "OpenAlex API Key 无效或额度受限(401)，已切备源"
          : "OpenAlex 共享额度受限(401)，建议配置免费 OPENALEX_API_KEY，已切备源"
        : hasApiKey
          ? "OpenAlex 当日额度已耗尽(429)，已切备源"
          : "OpenAlex 共享额度受限(429)，建议配置免费 OPENALEX_API_KEY，已切备源";
    super(message);
    this.name = "OpenAlexQuotaError";
    this.status = status;
    this.hasApiKey = hasApiKey;
  }
}

export function getOpenAlexMailto(): string {
  return process.env.OPENALEX_MAILTO?.trim() || "";
}

export function getOpenAlexUserAgent(mailto = getOpenAlexMailto()): string {
  return mailto ? `Folio/2.0 (mailto:${mailto})` : "Folio/2.0";
}

/** Parse an HTTP Retry-After header (seconds or HTTP-date), capped at 10s. */
export function parseOpenAlexRetryAfterMs(
  header: string | null | undefined,
  cap = MAX_RETRY_AFTER_MS,
): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return undefined;
    return Math.min(cap, Math.max(0, Math.round(seconds * 1000)));
  }
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.min(cap, Math.max(0, at - Date.now()));
}

export function openAlexRetryDelayMs(
  attempt: number,
  retryAfterHeader?: string | null,
  jitter = Math.floor(Math.random() * JITTER_MS),
  fast = false,
): number {
  if (fast) return 0;
  const retryAfter = parseOpenAlexRetryAfterMs(retryAfterHeader);
  const backoff = Math.min(
    MAX_RETRY_AFTER_MS,
    BASE_BACKOFF_MS * 2 ** Math.max(0, attempt),
  );
  return Math.min(
    MAX_RETRY_AFTER_MS,
    (retryAfter ?? backoff) + Math.max(0, jitter),
  );
}

function fastRetryMode(): boolean {
  return (
    process.env.VITEST === "true" ||
    process.env.NODE_ENV === "test" ||
    process.env.FOLIO_FAST_RETRY === "1"
  );
}

const openAlexConfigSchema = z.object({
  sourceId: z
    .string()
    .trim()
    .refine((value) => /^S\d+$/i.test(value), {
      message: "OpenAlex sourceId 必须形如 S4363606243",
    }),
  apiKey: z.string().trim().min(1).optional(),
});

type OpenAlexConfig = z.infer<typeof openAlexConfigSchema>;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function validHttpUrl(value: unknown): string | undefined {
  const candidate = text(value);
  if (!candidate) return undefined;
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:"
      ? candidate
      : undefined;
  } catch {
    return undefined;
  }
}

function isoDate(value: unknown): string | undefined {
  const candidate = text(value);
  const match = candidate?.match(/^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/);
  if (!match?.[1]) return undefined;
  const date = match[1];
  const parsed = new Date(`${date}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  ) {
    return undefined;
  }
  return date;
}

/** Reconstruct plain text from OpenAlex's `abstract_inverted_index`. */
export function reconstructAbstract(inverted: unknown): string | undefined {
  if (typeof inverted === "string") {
    const collapsed = collapse(inverted);
    return collapsed || undefined;
  }
  const entries = Object.entries(record(inverted));
  if (entries.length === 0) return undefined;
  const positions: Array<[number, string]> = [];
  let maxPosition = -1;
  for (const [word, rawPositions] of entries) {
    if (!word) continue;
    const list = Array.isArray(rawPositions) ? rawPositions : [rawPositions];
    for (const rawPosition of list) {
      if (
        typeof rawPosition === "number" &&
        Number.isInteger(rawPosition) &&
        rawPosition >= 0
      ) {
        positions.push([rawPosition, word]);
        if (rawPosition > maxPosition) maxPosition = rawPosition;
      }
    }
  }
  if (maxPosition < 0) return undefined;
  const words = new Array<string>(maxPosition + 1).fill("");
  for (const [position, word] of positions) {
    words[position] = word;
  }
  const collapsed = collapse(words.filter(Boolean).join(" "));
  return collapsed || undefined;
}

function normalizeLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (!Number.isFinite(value)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(value)));
}

function buildWorksUrl(
  config: OpenAlexConfig,
  input: FetchInput,
  limit: number,
): string {
  const url = new URL(`${API_BASE}/works`);
  const filters = [`primary_location.source.id:${config.sourceId}`];
  if (input.year !== undefined) {
    filters.push(`publication_year:${input.year}`);
  }
  if (input.since) {
    const since = input.since.slice(0, 10);
    filters.push(`from_publication_date:${since}`);
  }
  url.searchParams.set("filter", filters.join(","));
  if (input.query?.trim()) url.searchParams.set("search", input.query.trim());
  url.searchParams.set(input.batch ? "per_page" : "per-page", String(limit));
  url.searchParams.set("sort", "publication_date:desc");
  if (getOpenAlexMailto()) url.searchParams.set("mailto", getOpenAlexMailto());
  const apiKey = getOpenAlexApiKey(config.apiKey);
  if (apiKey) url.searchParams.set("api_key", apiKey);
  return url.toString();
}

// Scope repeated throttling to a single job, never across independent sweeps.
const throttledJobs = new WeakSet<AbortSignal>();
async function requestWorks(
  url: string,
  parent?: AbortSignal,
): Promise<unknown> {
  const fast = fastRetryMode();
  const hasApiKey = (() => {
    try {
      return new URL(url).searchParams.has("api_key");
    } catch {
      return Boolean(getOpenAlexApiKey());
    }
  })();
  const headers = {
    Accept: "application/json",
    "User-Agent": getOpenAlexUserAgent(),
  };
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const timeout = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    let response: Response;
    try {
      response = await abortable(signal, () => fetch(url, { headers, signal }));
    } catch (error) {
      const detail = sanitizeOpenAlexDetail(
        error instanceof Error ? error.message : String(error),
      );
      throw new Error(`OpenAlex 请求失败或超时：${detail}`, { cause: error });
    }
    if(parent && response.status!==429)throttledJobs.delete(parent);
    if (response.ok) {
      try {
        return await abortable(signal, () => response.json());
      } catch {
        throw new Error("OpenAlex 返回了无法解析的 JSON 响应");
      }
    }
    if (response.status === 401) {
      void response.body?.cancel().catch(() => {});
      throw new OpenAlexQuotaError(401, hasApiKey);
    }
    if (response.status===429) {
      const detail=await abortable(signal,()=>response.text()).catch(()=>"");
      parent?.throwIfAborted();
      if (/(?:daily|per day|today).{0,80}(?:credit|budget|quota|limit).{0,80}(?:exhaust|exceed|reached|deplet|used up)|(?:exhaust|exceed|reached|deplet|used up|out of).{0,80}(?:daily|today).{0,60}(?:credit|budget|quota|limit)/i.test(detail))
        throw new OpenAlexQuotaError(429, hasApiKey);
      if(attempt>=2){
        if(parent && throttledJobs.has(parent))throw new OpenAlexQuotaError(429, hasApiKey);
        if(parent)throttledJobs.add(parent);
        throw new Error(
          hasApiKey
            ? "OpenAlex HTTP 429 请求频率受限"
            : "OpenAlex 共享额度受限(429)，建议配置免费 OPENALEX_API_KEY",
        );
      }
    }
    if (RETRYABLE_STATUS.has(response.status) && attempt < MAX_RETRIES) {
      const retryAfter = response.headers.get("retry-after");
      const delay = openAlexRetryDelayMs(attempt, retryAfter, undefined, fast);
      try {
        if (response.body && !response.bodyUsed)
          await abortable(signal, () => response.body!.cancel());
      } catch {
        // Ignore cancellation failures; the retry still proceeds.
      }
      if (delay > 0) await sleep(delay, undefined, { signal: parent });
      continue;
    }
    if (parent) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`OpenAlex 返回 HTTP ${response.status}`);
    }
    let detail = "";
    try {
      detail = sanitizeOpenAlexDetail(
        collapse(await abortable(signal, () => response.text())),
      ).slice(
        0,
        160,
      );
    } catch {
      // Ignore body read failures; the HTTP status still explains the problem.
    }
    throw new Error(
      `OpenAlex 返回 HTTP ${response.status}${detail ? `：${detail}` : ""}`,
    );
  }
  throw new Error("OpenAlex 请求失败");
}

function normalizeOpenAlexId(value: unknown, prefix: "A" | "S"): string | null {
  const raw = text(value);
  if (!raw) return null;
  const cleaned = raw.replace(/^https?:\/\/openalex\.org\//i, "").toUpperCase();
  const pattern = prefix === "A" ? /^A\d+$/ : /^S\d+$/;
  return pattern.test(cleaned) ? cleaned : null;
}

export function extractAuthorProfiles(authorships: unknown[]): AuthorProfile[] {
  const profiles: AuthorProfile[] = [];
  const total = authorships.length;
  for (let idx = 0; idx < total; idx++) {
    const authorship = record(authorships[idx]);
    const author = record(authorship.author);
    const name = collapse(
      text(author.display_name) ?? text(authorship.raw_author_name) ?? "",
    );
    if (!name) continue;
    const openAlexId = normalizeOpenAlexId(author.id, "A");
    const orcid = text(author.orcid) ?? null;
    const institutions = Array.isArray(authorship.institutions)
      ? authorship.institutions
      : [];
    const rawAffiliations = Array.isArray(authorship.raw_affiliation_strings)
      ? authorship.raw_affiliation_strings
      : [];
    const firstInstitution = text(record(institutions[0]).display_name);
    const firstRawAffil = text(rawAffiliations[0]);
    const affiliation = firstInstitution
      ? collapse(firstInstitution)
      : firstRawAffil
        ? collapse(firstRawAffil)
        : null;
    const rawPos = text(authorship.author_position)?.toLowerCase();
    const position: AuthorProfile["position"] =
      rawPos === "first" || rawPos === "middle" || rawPos === "last"
        ? rawPos
        : idx === 0
          ? "first"
          : idx === total - 1 && total > 1
            ? "last"
            : "middle";
    const isCorresponding = Boolean(authorship.is_corresponding);
    profiles.push({
      name,
      openAlexId,
      orcid,
      affiliation,
      position,
      isCorresponding,
    });
  }
  return profiles;
}

function mapWork(raw: unknown): NormalizedPaperCandidate | undefined {
  const work = record(raw);
  const title = collapse(text(work.display_name) ?? text(work.title) ?? "");
  if (!title || /^(?:editorial|erratum|paratext)$/i.test(text(work.type) ?? ""))
    return undefined;

  const authorships = Array.isArray(work.authorships) ? work.authorships : [];
  const authorProfiles = extractAuthorProfiles(authorships);
  const authors = authorProfiles.map((p) => p.name);

  const abstract =
    reconstructAbstract(work.abstract_inverted_index) ??
    (text(work.abstract) ? collapse(text(work.abstract)!) : undefined);

  const primary = record(work.primary_location);
  const bestOa = record(work.best_oa_location);
  const openAccess = record(work.open_access);
  const ids = record(work.ids);
  const doiRaw = text(work.doi) ?? text(ids.doi);
  const doi = normalizeDoi(doiRaw);
  const arxivId =
    extractArxivId(doiRaw) ??
    extractArxivId(text(primary.landing_page_url)) ??
    extractArxivId(text(ids.arxiv)) ??
    extractArxivId(text(bestOa.landing_page_url));

  const oaPdfUrl =
    validHttpUrl(bestOa.pdf_url) ?? validHttpUrl(openAccess.oa_url);
  const externalUrl =
    validHttpUrl(primary.landing_page_url) ??
    validHttpUrl(doiRaw) ??
    validHttpUrl(work.id) ??
    (doi ? `https://doi.org/${doi}` : undefined);
  if (!externalUrl) return undefined;

  const publishedAt = isoDate(work.publication_date);
  const rawYear = numberValue(work.publication_year);
  const year =
    rawYear !== undefined &&
    Number.isInteger(rawYear) &&
    rawYear >= 1000 &&
    rawYear <= 9999
      ? rawYear
      : publishedAt
        ? Number.parseInt(publishedAt.slice(0, 4), 10)
        : undefined;
  const rawCitations = numberValue(work.cited_by_count);
  const citationCount =
    rawCitations !== undefined && rawCitations >= 0
      ? Math.trunc(rawCitations)
      : undefined;
  const primarySource = record(primary.source);
  const venueFullName = text(primarySource.display_name);
  const venueAbbr = venueFullName;
  const venueSourceId = normalizeOpenAlexId(primarySource.id, "S") ?? undefined;

  try {
    const uniqueKey = computeUniqueKey({ doi, arxivId, title });
    return normalizedPaperCandidate.parse({
      uniqueKey,
      title,
      authors,
      externalUrl,
      rawSource: "openalex",
      evidence: doi ? openAlexEvidence(work, doi, new Date().toISOString()) : undefined,
      ...(authorProfiles.length ? { authorProfiles } : {}),
      ...(abstract ? { abstract } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      ...(year !== undefined ? { year } : {}),
      ...(venueAbbr ? { venueAbbr } : {}),
      ...(venueFullName ? { venueFullName } : {}),
      ...(venueSourceId ? { venueSourceId } : {}),
      ...(doi ? { doi } : {}),
      ...(arxivId ? { arxivId } : {}),
      ...(oaPdfUrl ? { oaPdfUrl } : {}),
      ...(citationCount !== undefined ? { citationCount } : {}),
    });
  } catch {
    return undefined;
  }
}

async function fetchOpenAlex(
  config: OpenAlexConfig,
  input: FetchInput,
): Promise<NormalizedPaperCandidate[]> {
  const limit = normalizeLimit(input.limit);
  const payload = await requestWorks(
    buildWorksUrl(config, input, limit),
    input.signal,
  );
  const results = record(payload).results;
  if (!Array.isArray(results)) {
    throw new Error("OpenAlex 响应缺少 results 数组");
  }
  input.onScanned?.(results.length);
  const candidates: NormalizedPaperCandidate[] = [];
  const since = input.since?.slice(0, 10);
  for (const raw of results) {
    const candidate = mapWork(raw);
    if (!candidate || isFrontMatter(candidate.title)) continue;
    if (
      input.year !== undefined &&
      candidate.year !== undefined &&
      candidate.year !== input.year
    ) {
      continue;
    }
    if (since && (!candidate.publishedAt || candidate.publishedAt < since))
      continue;
    candidates.push(candidate);
  }
  return candidates.slice(0, input.limit ?? candidates.length);
}

export async function fetchOpenAlexBatchBySources(
  sourceIds: string[],
  options: Omit<FetchInput, "config" | "batch"> & { apiKey?: string } = {},
) {
  const ids = z
    .array(openAlexConfigSchema.shape.sourceId)
    .min(1)
    .max(15)
    .parse(sourceIds);
  const config = {
    sourceId: ids.join("|").toUpperCase(),
    apiKey: options.apiKey,
  };
  return fetchOpenAlex(config, {
    ...options,
    config,
    batch: true,
    limit: options.limit ?? 100,
  });
}

function configIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "OpenAlex 配置无效";
}

export const openAlexConnector = {
  type: "openalex",

  async validate(
    config: Record<string, unknown>,
  ): Promise<ConnectorValidation> {
    const parsed = openAlexConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, message: configIssue(parsed.error) };
    }
    const sourceId = parsed.data.sourceId.toUpperCase();
    try {
      const sample = await fetchOpenAlex(parsed.data, {
        config: parsed.data,
        limit: 1,
      });
      return {
        ok: sample.length > 0,
        message:
          sample.length > 0
            ? `OpenAlex 数据源 ${sourceId} 连接正常，返回 ${sample.length} 条样例`
            : `OpenAlex 数据源 ${sourceId} 请求成功但未返回论文样例`,
        sampleCount: sample.length,
      };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  },

  fetchCandidates(input: FetchInput): Promise<NormalizedPaperCandidate[]> {
    const parsed = openAlexConfigSchema.safeParse(input.config);
    if (!parsed.success) {
      return Promise.reject(new Error(configIssue(parsed.error)));
    }
    return fetchOpenAlex(
      { ...parsed.data, sourceId: parsed.data.sourceId.toUpperCase() },
      input,
    );
  },
} satisfies SourceConnector;

export default openAlexConnector;

export async function fetchOpenAlexBackfillSlice(input: {
  query: string;
  year: number | "classic";
  until: string;
  limit: number;
  cursor?: string;
  sourceIds?: string[];
  signal: AbortSignal;
  sort?: "cited_by_count:desc" | "publication_date:desc";
}) {
  const url = new URL("/works", API_BASE);
  const filters =
    input.year === "classic"
      ? ["publication_year:<"+(maxYear()-1), "cited_by_count:>49"]
      : [`publication_year:${input.year}`];
  filters.push(`to_publication_date:${input.until}`);
  if (input.sourceIds?.length)
    filters.push("primary_location.source.id:" + input.sourceIds.join("|"));
  url.searchParams.set("filter", filters.join(","));
  url.searchParams.set("search", input.query);
  url.searchParams.set("sort", input.sort ?? "cited_by_count:desc");
  url.searchParams.set("per-page", String(normalizeLimit(input.limit)));
  url.searchParams.set("cursor", input.cursor ?? "*");
  if (getOpenAlexMailto()) url.searchParams.set("mailto", getOpenAlexMailto());
  const key = getOpenAlexApiKey();
  if (key) url.searchParams.set("api_key", key);
  const payload = record(await requestWorks(url.toString(), input.signal));
  if (!Array.isArray(payload.results))
    throw new Error("OpenAlex 响应缺少 results 数组");
  const candidates: NormalizedPaperCandidate[] = [];
  for (const raw of payload.results.slice(0, input.limit)) {
    const item = mapWork(raw);
    if (!item?.year || isFrontMatter(item.title)) continue;
    if (item.publishedAt && item.publishedAt > input.until) continue;
    if (
      input.year === "classic"
        ? item.year >= maxYear()-1 || (item.citationCount ?? 0) < 50
        : item.year !== input.year
    )
      continue;
    candidates.push(item);
  }
  return {
    candidates,
    scanned: payload.results.length,
    nextCursor: text(record(payload.meta).next_cursor),
  };
}

export async function fetchOpenAlexVenueBackfill(input: {
  sweep?: boolean;
  apiKey?: string;
  sourceIds: string[];
  yearFrom: number;
  yearTo: number;
  until: string;
  query?: string;
  limit?: number;
  cursor?: string;
  sort?: "cited_by_count:desc" | "publication_date:desc";
  signal: AbortSignal;
}) {
  const url = new URL("/works", API_BASE);
  const filters = [
    `primary_location.source.id:${input.sourceIds.join("|")}`,
    input.yearFrom === input.yearTo
      ? `publication_year:${input.yearFrom}`
      : `publication_year:${input.yearFrom}-${input.yearTo}`,
    `to_publication_date:${input.until}`,
  ];
  url.searchParams.set("filter", filters.join(","));
  if (input.query?.trim()) url.searchParams.set("search", input.query.trim());
  url.searchParams.set("sort", input.sort ?? "cited_by_count:desc");
  const limit = normalizeLimit(input.limit ?? 100);
  url.searchParams.set(input.sweep ? "per_page" : "per-page", String(limit));
  url.searchParams.set("cursor", input.cursor ?? "*");
  if (getOpenAlexMailto()) url.searchParams.set("mailto", getOpenAlexMailto());
  const key = getOpenAlexApiKey(input.apiKey);
  if (key) url.searchParams.set("api_key", key);
  const payload = record(
    await requestWorks(url.toString(), input.signal),
  );
  if (!Array.isArray(payload.results))
    throw new Error("OpenAlex 响应缺少 results 数组");
  const candidates: NormalizedPaperCandidate[] = [];
  for (const raw of payload.results.slice(0, limit)) {
    const item = mapWork(raw);
    if (!item?.year || isFrontMatter(item.title)) continue;
    if (item.publishedAt && item.publishedAt > input.until) continue;
    if (item.year < input.yearFrom || item.year > input.yearTo) continue;
    candidates.push(item);
  }
  return {
    candidates,
    scanned: payload.results.length,
    nextCursor: text(record(payload.meta).next_cursor),
    total: numberValue(record(payload.meta).count),
  };
}

function paginationStop(
  visited: Set<string>, next: string | undefined, scanned: number,
  total: number | undefined, limit: number,
) {
  if (next && visited.has(next)) return "OpenAlex 分页游标重复";
  if (!next) return total === undefined || scanned >= total ? "done" : "OpenAlex 分页游标缺失";
  if (visited.size >= limit) return "OpenAlex 分页达到上限";
}

export async function fetchOpenAlexVenueSweep(
  venue: Venue,
  options: {
    yearFrom: number;
    yearTo: number;
    query?: string;
    perPage?: number;
    maxPages?: number;
    signal?: AbortSignal;
  },
) {
  const { sourceId, apiKey } = openAlexConfigSchema.parse(
    venue.connectorConfig,
  );
  const source = sourceId.toUpperCase();
  const signal = options.signal ?? AbortSignal.timeout(30_000);
  const candidates: NormalizedPaperCandidate[] = [];
  let cursor = "*",
    scanned = 0;
  const visited = new Set<string>();
  let expected: number | undefined;
  const limit = options.maxPages ?? 3;
  while (visited.size < limit) {
    visited.add(cursor);
    try {
      const page = await fetchOpenAlexVenueBackfill({
        sweep: true,
        apiKey,
        sourceIds: [source],
        yearFrom: options.yearFrom,
        yearTo: options.yearTo,
        until: options.yearTo + "-12-31",
        query: options.query,
        limit: options.perPage ?? 100,
        sort: "publication_date:desc",
        cursor,
        signal,
      });
      scanned += page.scanned;
      candidates.push(
        ...page.candidates.filter((row) => row.venueSourceId === source),
      );
      if (page.total !== undefined) expected = Math.max(expected ?? 0, page.total);
      const stop = paginationStop(visited, page.nextCursor, scanned, expected, limit);
      if (stop === "done") return { candidates, scanned, partial: false };
      if (stop) return { candidates, scanned, partial: true, error: new Error(stop) };
      cursor = page.nextCursor!;
    } catch (error) {
      signal.throwIfAborted();
      if (!scanned) throw error;
      return { candidates, scanned, partial: true, error };
    }
  }
  return { candidates, scanned, partial: true };
}

/**
 * Fetch every work indexed under one exact OpenAlex source ID without fuzzy
 * keyword search. Useful when proceedings/Crossref lookups miss a venue whose
 * OpenAlex source is verified by the source registry.
 */
export async function fetchOpenAlexBySourceId(
  sourceId: string,
  yearFrom: number,
  yearTo: number,
  signal?: AbortSignal,
  options: { maxPages?: number } = {},
) {
  const source = sourceId.trim().toUpperCase();
  if (!/^S\d+$/i.test(source)) {
    throw new Error("OpenAlex sourceId 必须形如 S4363606243");
  }
  const candidates: NormalizedPaperCandidate[] = [];
  const visited = new Set<string>();
  const fast = fastRetryMode();
  const maxPages = Math.max(1, Math.trunc(options.maxPages ?? 10));
  let expected: number | undefined;
  let cursor = "*";
  let scanned = 0;
  for (let page = 0; page < maxPages; page++) {
    signal?.throwIfAborted();
    if (page > 0 && !fast) {
      await sleep(200, undefined, signal ? { signal } : undefined);
      signal?.throwIfAborted();
    }
    visited.add(cursor);
    const url = new URL("/works", API_BASE);
    url.searchParams.set(
      "filter",
      `primary_location.source.id:${source},publication_year:${yearFrom}-${yearTo}`,
    );
    url.searchParams.set("per-page", "200");
    url.searchParams.set("cursor", cursor);
    url.searchParams.set("sort", "publication_date:desc");
    if (getOpenAlexMailto()) url.searchParams.set("mailto", getOpenAlexMailto());
    const key = getOpenAlexApiKey();
    if (key) url.searchParams.set("api_key", key);
    let payload: Record<string, unknown>;
    try {
      payload = record(await requestWorks(url.toString(), signal));
    } catch (error) {
      signal?.throwIfAborted();
      if (!scanned) throw error;
      return { candidates, scanned, partial: true, error };
    }
    const results = payload.results;
    if (!Array.isArray(results)) {
      const error = new Error("OpenAlex 响应缺少 results 数组");
      if (!scanned) throw error;
      return { candidates, scanned, partial: true, error };
    }
    scanned += results.length;
    for (const raw of results) {
      const item = mapWork(raw);
      if (!item?.year || isFrontMatter(item.title)) continue;
      if (item.year < yearFrom || item.year > yearTo) continue;
      if (item.venueSourceId !== source) continue;
      candidates.push(item);
    }
    const meta = record(payload.meta);
    const nextCursor = text(meta.next_cursor);
    const total = numberValue(meta.count);
    if (total !== undefined) expected = Math.max(expected ?? 0, total);
    const stop = paginationStop(visited, nextCursor, scanned, expected, maxPages);
    if (stop === "done") return { candidates, scanned, totalReported: expected, partial: false };
    if (stop) return { candidates, scanned, partial: true, error: new Error(stop) };
    cursor = nextCursor!;
  }
  return { candidates, scanned, partial: true };
}

export async function lookupOpenAlexAbstract(
  row: NormalizedPaperCandidate,
  signal: AbortSignal,
) {
  const url = new URL("/works", API_BASE);
  if (row.doi) url.searchParams.set("filter", "doi:" + normalizeDoi(row.doi));
  else
    url.searchParams.set("filter", "title.search:" + normalizeTitle(row.title));
  url.searchParams.set("per_page", "3");
  if (getOpenAlexMailto()) url.searchParams.set("mailto", getOpenAlexMailto());
  const key = getOpenAlexApiKey();
  if (key) url.searchParams.set("api_key", key);
  const payload = record(await requestWorks(url.toString(), signal));
  if (!Array.isArray(payload.results)) return;
  for (const raw of payload.results) {
    const work = record(raw);
    const title = text(work.display_name) ?? text(work.title);
    if (
      row.doi
        ? normalizeDoi(text(work.doi)) !== normalizeDoi(row.doi)
        : normalizeTitle(title) !== normalizeTitle(row.title)
    )
      continue;
    const abstract =
      reconstructAbstract(work.abstract_inverted_index) ?? text(work.abstract);
    if (abstract) return abstract;
  }
}

/** Resolve a DOI to its OpenAlex id before asking for works that cite it. */
export async function fetchCitingWorks(doi: string, signal: AbortSignal) {
  const get = async (path: string, params: Record<string, string>) => {
    const url = new URL(path, API_BASE);
    url.search = new URLSearchParams({
      ...params,
    }).toString();
    const key = getOpenAlexApiKey();
    if (key) url.searchParams.set("api_key", key);
    return record(await requestWorks(url.toString(), signal));
  };
  const source = await get(
    "/works/https://doi.org/" + encodeURIComponent(doi),
    { select: "id" },
  );
  const id = text(source.id)?.split("/").pop();
  if (!id || !/^W\d+$/.test(id)) return [];
  const page = await get("/works", {
    filter: "cites:" + id,
    per_page: "20",
    sort: "cited_by_count:desc",
  });
  return Array.isArray(page.results)
    ? page.results.flatMap((raw) => mapWork(raw) ?? [])
    : [];
}
