import { sources as adapters } from "../connectors/source-capabilities";
import { cleanAcademicTitle, cleanAcademicAbstract } from "@/shared/abstract-structure";
import { setTimeout as sleep } from "node:timers/promises";
import type { Repository } from "../db";
import { readCache, writeCache } from "../social/cache";
import { normalizeTitle } from "./dedupe";
import { abortable } from "./types";

const INDEX_API = adapters.indexUrl;
const INDEX_CACHE_PREFIX = "archive:index:v1";
const INDEX_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const INDEX_TIMEOUT_MS = 8_000;
const INDEX_MAX_ATTEMPTS = 3;
const INDEX_RETRY_CAP_MS = 2_000;
export const ARCH_ABSTRACT_EVIDENCE_VERSION = 2;
export const INDEX_MAX_REQUESTS_PER_SLICE = 12;
export const ARCH_DETAIL_MAX_REQUESTS_PER_SLICE = 160;
const ARCH_DETAIL_MAX_ATTEMPTS = 2;
const ARCH_DETAIL_TIMEOUT_MS = 5_000;
const ARCH_DETAIL_DEADLINE_MS = 25_000;
const ARCH_DETAIL_CONCURRENCY = 4;
const ARCH_DETAIL_CACHE_PREFIX = "archive:detail:v1";
const ARCH_DETAIL_RETRY_CAP_MS = 1_500;
const OFFICIAL_ARCH_HOST = URL.parse(adapters.archiveUrl)?.hostname;
const INDEX_ID_BATCH = 25;
const INDEX_TITLE_BATCH = 12;

export type IndexAbstractRow = {
  title: string;
  year?: number;
  externalUrl: string;
  abstract?: string;
  publishedAt?: string;
};

export type IndexDocument = {
  id: string;
  title: string;
  abstract: string;
  year?: number;
};

type RunState = {
  requests: number;
  rateLimited: boolean;
  errors: string[];
  signal: AbortSignal;
};

function fastMode() {
  return (
    process.env.VITEST === "true" ||
    process.env.NODE_ENV === "test" ||
    process.env.FOLIO_FAST_RETRY === "1"
  );
}

function cleanIndexText(value: unknown) {
  if (typeof value !== "string") return "";
  return cleanAcademicTitle(value);
}

export function indexIdFromUrl(value?: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (host !== adapters.indexHost && !host.endsWith("." + adapters.indexHost))
      return null;
    return /(ED\d{6,9})/.exec(url.pathname + url.search)?.[1] ?? null;
  } catch {
    return null;
  }
}

function documentYear(value: unknown) {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string") {
    const match = /^(\d{4})/.exec(value.trim());
    if (match) return Number(match[1]);
  }
  return undefined;
}

function parseDocuments(payload: unknown): IndexDocument[] {
  if (typeof payload !== "object" || payload === null) return [];
  const response = (payload as { response?: unknown }).response;
  if (typeof response !== "object" || response === null) return [];
  const docs = (response as { docs?: unknown }).docs;
  if (!Array.isArray(docs)) return [];
  return docs.flatMap((raw) => {
    if (typeof raw !== "object" || raw === null) return [];
    const doc = raw as Record<string, unknown>;
    const id = typeof doc.id === "string" ? doc.id.trim() : "";
    const title = cleanIndexText(doc.title);
    const abstract =
      typeof doc.description === "string" ? cleanAcademicAbstract(doc.description) : "";
    if (!id || !title) return [];
    return [
      {
        id,
        title,
        abstract,
        year: documentYear(doc.publicationdateyear),
      },
    ];
  });
}

function cacheKeys(row: IndexAbstractRow) {
  const keys: string[] = [];
  const id = indexIdFromUrl(row.externalUrl);
  if (id) keys.push(`${INDEX_CACHE_PREFIX}:id:${id}`);
  keys.push(
    `${INDEX_CACHE_PREFIX}:title:${row.year ?? ""}:${normalizeTitle(row.title)}`,
  );
  return { id, keys };
}

function docMatches(
  row: IndexAbstractRow,
  doc: IndexDocument,
  requireId?: string | null,
) {
  if (requireId && doc.id !== requireId) return false;
  if (normalizeTitle(doc.title) !== normalizeTitle(row.title)) return false;
  if (row.year !== undefined && doc.year !== undefined && row.year !== doc.year)
    return false;
  return true;
}

function writeDocumentCache(
  repo: Repository,
  row: IndexAbstractRow,
  doc: IndexDocument,
) {
  const value = {
    id: doc.id,
    title: doc.title,
    year: doc.year,
    abstract: doc.abstract,
  };
  const keys = [
    `${INDEX_CACHE_PREFIX}:id:${doc.id}`,
    `${INDEX_CACHE_PREFIX}:title:${row.year ?? doc.year ?? ""}:${normalizeTitle(doc.title)}`,
  ];
  for (const key of keys) writeCache(repo, key, value, INDEX_CACHE_TTL_MS);
}

function applyCached(repo: Repository, row: IndexAbstractRow) {
  const { id, keys } = cacheKeys(row);
  for (const key of keys) {
    const cached = readCache<{
      id: string;
      title: string;
      year?: number;
      abstract: string;
    }>(repo, key);
    if (!cached || !cached.abstract) continue;
    const doc: IndexDocument = {
      id: cached.id,
      title: cached.title,
      abstract: cached.abstract,
      year: cached.year,
    };
    if (docMatches(row, doc, id && key.includes(":id:") ? id : undefined)) {
      row.abstract = doc.abstract;
      return true;
    }
  }
  return false;
}

async function ericRequest(
  search: string,
  rows: number,
  state: RunState,
  maxRequests: number,
) {
  let attempt = 0;
  for (;;) {
    if (state.requests >= maxRequests) throw new Error("INDEX 请求预算已用尽");
    state.requests++;
    attempt++;
    const url = new URL(INDEX_API);
    url.searchParams.set("search", search);
    url.searchParams.set("format", "json");
    url.searchParams.set("fields", "id,title,description,publicationdateyear");
    url.searchParams.set("rows", String(rows));
    const deadline = AbortSignal.timeout(INDEX_TIMEOUT_MS);
    const signal = AbortSignal.any([state.signal, deadline]);
    let response: Response;
    try {
      response = await fetch(url.toString(), {
        headers: {
          Accept: "application/json",
          "User-Agent": "Folio/4.0",
        },
        signal,
      });
    } catch (error) {
      state.signal.throwIfAborted();
      if (deadline.aborted) {
        state.errors.push("INDEX 检索超时");
        throw new Error("INDEX 检索超时");
      }
      throw error;
    }
    if (response.ok) {
      try {
        return parseDocuments(await response.json());
      } catch {
        throw new Error("INDEX 返回了无法解析的 JSON");
      }
    }
    const status = response.status;
    void response.body?.cancel().catch(() => {});
    if (status === 429) {
      state.rateLimited = true;
      if (attempt >= INDEX_MAX_ATTEMPTS || state.requests >= maxRequests) {
        state.errors.push("INDEX HTTP 429 请求受限");
        throw new Error("INDEX HTTP 429 请求受限");
      }
      const retryAfter = response.headers.get("retry-after");
      const seconds = retryAfter ? Number(retryAfter) : NaN;
      const wait = Number.isFinite(seconds)
        ? Math.min(INDEX_RETRY_CAP_MS, Math.max(0, seconds * 1000))
        : 500 * attempt;
      if (wait > 0 && !fastMode()) await sleep(wait, undefined, { signal });
      continue;
    }
    if (status >= 500 && attempt < 2 && state.requests < maxRequests) {
      if (!fastMode()) await sleep(400 * attempt, undefined, { signal });
      continue;
    }
    state.errors.push(`INDEX HTTP ${status}`);
    throw new Error(`INDEX HTTP ${status}`);
  }
}

/**
 * Restrict detail-page enrichment to exact IEDM official proceedings pages.
 * Reject other hosts, credentials, non-default ports, redirects, PDFs, and
 * listing pages so candidate-provided URLs cannot trigger arbitrary fetches.
 */
export function officialArchiveDetailUrl(value?: string | null): URL | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.hostname !== OFFICIAL_ARCH_HOST) return null;
  if (url.port || url.username || url.password) return null;
  if (!/^\/archive\d{4}\/proceedings\/[^/]+\/(?:index\.html)?$/i.test(url.pathname))
    return null;
  return url;
}

function metaAttribute(attrs: string, key: string) {
  const pattern = new RegExp(
    `(?:^|\\s)${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    "i",
  );
  const match = pattern.exec(attrs);
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
}

function explicitAbstractMeta(html: string) {
  // Prefer unambiguous abstract metadata over any body text.
  const names = ["citation_abstract", "abstract"];
  for (const tag of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = tag[1] ?? "";
    const name = (
      metaAttribute(attrs, "name") ||
      metaAttribute(attrs, "property") ||
      metaAttribute(attrs, "itemprop")
    ).toLowerCase();
    if (!names.includes(name)) continue;
    const content = cleanIndexText(metaAttribute(attrs, "content"));
    if (content) return content;
  }
  return "";
}

function officialArchiveTitle(html: string) {
  const title =
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ??
    html.match(
      /<meta[^>]+name=["']citation_title["'][^>]+content=["']([^"']+)["']/i,
    )?.[1] ??
    html.match(
      /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']citation_title["']/i,
    )?.[1] ??
    "";
  return cleanIndexText(title);
}

function officialArchiveAbstract(html: string) {
  const metadata = explicitAbstractMeta(html);
  if (metadata) return metadata;
  // Body extraction is bounded to the abstract heading's own section up to the
  // next heading; navigation/aside/header/footer and script/style are ignored.
  const body = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<template\b[\s\S]*?<\/template>/gi, " ")
    .replace(/<nav\b[\s\S]*?<\/nav>/gi, " ")
    .replace(/<header\b[\s\S]*?<\/header>/gi, " ")
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, " ")
    .replace(/<aside\b[\s\S]*?<\/aside>/gi, " ");
  const headings: Array<{
    start: number;
    end: number;
    text: string;
  }> = [];
  for (const match of body.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    headings.push({
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      text: cleanIndexText(match[2] ?? ""),
    });
  }
  for (const heading of headings) {
    if (!/^abstract(?:\s*[:.\-–—])?$/i.test(heading.text)) continue;
    const next = headings.find((candidate) => candidate.start >= heading.end);
    const section = body.slice(heading.end, next?.start ?? body.length);
    const paragraphs = [...section.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((match) => cleanIndexText(match[1] ?? ""))
      .filter(Boolean);
    if (paragraphs.length) return paragraphs.join(" ");
  }
  return "";
}

export function parseOfficialArchiveDetail(html: string) {
  return {
    title: officialArchiveTitle(html),
    abstract: officialArchiveAbstract(html),
  };
}

/**
 * Enrich ARCH official papers by requesting their exact cached official detail
 * page when the listing page did not include an abstract. Bounded per slice,
 * timeout-limited, domain-restricted, positive-cached, and retryable on gaps.
 */
export async function enrichArchiveDetailAbstracts(
  repo: Repository,
  rows: IndexAbstractRow[],
  options: {
    signal: AbortSignal;
    maxRequests?: number;
    maxConcurrency?: number;
    deadlineMs?: number;
    shouldLookup?: (row: IndexAbstractRow) => boolean;
  },
) {
  const maxRequests = options.maxRequests ?? ARCH_DETAIL_MAX_REQUESTS_PER_SLICE;
  const maxConcurrency = Math.max(1, options.maxConcurrency ?? ARCH_DETAIL_CONCURRENCY);
  const deadlineAt = Date.now() + (options.deadlineMs ?? ARCH_DETAIL_DEADLINE_MS);
  const errors: string[] = [];
  let requests = 0;
  let resolved = 0;
  let rateLimited = false;
  const eligible: Array<{ row: IndexAbstractRow; url: URL }> = [];
  for (const row of rows) {
    if (row.abstract?.trim()) continue;
    if (options.shouldLookup && !options.shouldLookup(row)) continue;
    const url = officialArchiveDetailUrl(row.externalUrl);
    if (!url) continue;
    const cached = readCache<{ title?: string; abstract?: string }>(
      repo,
      `${ARCH_DETAIL_CACHE_PREFIX}:${url.href}`,
    );
    if (
      cached?.abstract &&
      cached.title &&
      normalizeTitle(cached.title) === normalizeTitle(row.title)
    ) {
      row.abstract = cached.abstract;
      resolved++;
      continue;
    }
    eligible.push({ row, url });
  }
  const selected = eligible.slice(0, maxRequests);
  let cursor = 0;
  async function fetchOne(entry: { row: IndexAbstractRow; url: URL }) {
    let attempt = 0;
    while (true) {
      if (requests >= maxRequests || Date.now() >= deadlineAt || options.signal.aborted)
        return;
      requests++;
      attempt++;
      const timeout = AbortSignal.timeout(ARCH_DETAIL_TIMEOUT_MS);
      const signal = AbortSignal.any([options.signal, timeout]);
      let response: Response;
      try {
        response = await abortable(signal, () =>
          fetch(entry.url.href, {
            redirect: "manual",
            headers: {
              Accept: "text/html",
              "User-Agent": "Folio/4.0 (mailto:folio-research@example.com)",
            },
            signal,
          }),
        );
      } catch (error) {
        options.signal.throwIfAborted();
        const name = error instanceof Error ? error.name : "";
        const message = error instanceof Error ? error.message : String(error);
        if (
          timeout.aborted ||
          name === "TimeoutError" ||
          name === "AbortError" ||
          /timeout|timed? ?out|超时/i.test(message)
        )
          errors.push("档案官方详情页请求超时");
        else errors.push(`档案官方详情页请求失败：${message}`);
        return;
      }
      if (response.status === 429) {
        rateLimited = true;
        void response.body?.cancel().catch(() => {});
        if (attempt >= ARCH_DETAIL_MAX_ATTEMPTS) {
          errors.push("档案官方详情页 HTTP 429 请求受限");
          return;
        }
        const retryAfter = Number(response.headers.get("retry-after"));
        const wait = Number.isFinite(retryAfter)
          ? Math.min(ARCH_DETAIL_RETRY_CAP_MS, Math.max(0, retryAfter * 1000))
          : 400;
        if (wait > 0 && !fastMode())
          await sleep(wait, undefined, { signal }).catch(() => {});
        continue;
      }
      if (
        response.status >= 500 &&
        attempt < ARCH_DETAIL_MAX_ATTEMPTS &&
        requests < maxRequests &&
        Date.now() < deadlineAt
      ) {
        void response.body?.cancel().catch(() => {});
        if (!fastMode()) await sleep(300, undefined, { signal }).catch(() => {});
        continue;
      }
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => {});
        errors.push("档案官方详情页重定向被拒绝");
        return;
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        errors.push(`档案官方详情页 HTTP ${response.status}`);
        return;
      }
      const finalUrl = URL.parse(response.url);
      if (finalUrl && finalUrl.hostname !== OFFICIAL_ARCH_HOST) {
        void response.body?.cancel().catch(() => {});
        errors.push("档案官方详情页域名不符");
        return;
      }
      let html: string;
      try {
        html = await abortable(signal, () => response.text());
      } catch {
        options.signal.throwIfAborted();
        errors.push("档案官方详情页响应读取失败");
        return;
      }
      const parsed = parseOfficialArchiveDetail(html);
      if (!parsed.abstract) {
        errors.push("档案官方详情页未解析到摘要");
        return;
      }
      if (
        !parsed.title ||
        normalizeTitle(parsed.title) !== normalizeTitle(entry.row.title)
      ) {
        errors.push("档案官方详情页题名不匹配");
        return;
      }
      entry.row.abstract = parsed.abstract;
      writeCache(
        repo,
        `${ARCH_DETAIL_CACHE_PREFIX}:${entry.url.href}`,
        { title: parsed.title, abstract: parsed.abstract },
        INDEX_CACHE_TTL_MS,
      );
      resolved++;
      return;
    }
  }
  const workers = Array.from(
    { length: Math.min(maxConcurrency, selected.length) },
    async () => {
      while (cursor < selected.length) {
        if (
          requests >= maxRequests ||
          Date.now() >= deadlineAt ||
          options.signal.aborted
        )
          break;
        const entry = selected[cursor++];
        if (!entry) break;
        await fetchOne(entry);
      }
    },
  );
  await Promise.all(workers);
  return {
    resolved,
    unresolved: rows.filter(
      (row) => !row.abstract?.trim() && !!officialArchiveDetailUrl(row.externalUrl),
    ).length,
    requests,
    rateLimited,
    errors: [...new Set(errors)],
  };
}

/**
 * Enrich ARCH candidates that lack abstracts before coarse filtering. Lookups
 * are exact (INDEX ID or normalized title + year), bounded per slice, and
 * positive results are cached in v3_cache. Missing/rate-limited evidence is
 * left unresolved for the caller to expose as a reviewable coverage gap.
 */
export async function enrichArchiveAbstracts(
  repo: Repository,
  rows: IndexAbstractRow[],
  options: {
    signal: AbortSignal;
    maxRequests?: number;
    shouldLookup?: (row: IndexAbstractRow) => boolean;
  },
) {
  const maxRequests = options.maxRequests ?? INDEX_MAX_REQUESTS_PER_SLICE;
  const state: RunState = {
    requests: 0,
    rateLimited: false,
    errors: [],
    signal: options.signal,
  };
  let resolved = 0;
  const pending: Array<{ row: IndexAbstractRow; indexId: string | null }> = [];
  for (const row of rows) {
    if (row.abstract?.trim()) continue;
    if (options.shouldLookup && !options.shouldLookup(row)) continue;
    const { id } = cacheKeys(row);
    if (applyCached(repo, row)) {
      resolved++;
      continue;
    }
    pending.push({ row, indexId: id });
  }

  // Batch rows with explicit INDEX IDs from their external URL first.
  const byId = pending.filter((entry) => entry.indexId);
  const noId = pending.filter((entry) => !entry.indexId);
  for (let index = 0; index < byId.length; index += INDEX_ID_BATCH) {
    if (state.requests >= maxRequests || state.rateLimited) break;
    const chunk = byId.slice(index, index + INDEX_ID_BATCH);
    const ids = [...new Set(chunk.map((entry) => entry.indexId!))];
    try {
      const docs = await ericRequest(
        `id:(${ids.join(" OR ")})`,
        Math.max(25, ids.length * 2),
        state,
        maxRequests,
      );
      for (const entry of chunk) {
        const match = docs.find((doc) => docMatches(entry.row, doc, entry.indexId));
        if (!match || !match.abstract) continue;
        entry.row.abstract = match.abstract;
        writeDocumentCache(repo, entry.row, match);
        resolved++;
      }
    } catch (error) {
      options.signal.throwIfAborted();
      state.errors.push(error instanceof Error ? error.message : "INDEX 查询失败");
      if (state.rateLimited) break;
    }
  }

  // Rows without INDEX IDs (or IDs that did not match) use exact title batches.
  const stillPending = pending.filter((entry) => !entry.row.abstract?.trim());
  // Prefer rows with no INDEX ID first; ID misses can also be retried by title.
  stillPending.sort((a, b) => Number(!!a.indexId) - Number(!!b.indexId));
  for (let index = 0; index < stillPending.length; index += INDEX_TITLE_BATCH) {
    if (state.requests >= maxRequests || state.rateLimited) break;
    const chunk = stillPending.slice(index, index + INDEX_TITLE_BATCH);
    const titles = [
      ...new Set(
        chunk.map((entry) =>
          entry.row.title.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim(),
        ),
      ),
    ].filter(Boolean);
    if (!titles.length) break;
    const search = `title:(${titles.map((title) => `"${title}"`).join(" OR ")})`;
    try {
      const docs = await ericRequest(
        search,
        Math.max(25, titles.length * 4),
        state,
        maxRequests,
      );
      for (const entry of chunk) {
        const match = docs.find((doc) => docMatches(entry.row, doc));
        if (!match || !match.abstract) continue;
        entry.row.abstract = match.abstract;
        writeDocumentCache(repo, entry.row, match);
        resolved++;
      }
    } catch (error) {
      options.signal.throwIfAborted();
      state.errors.push(error instanceof Error ? error.message : "INDEX 查询失败");
      if (state.rateLimited) break;
    }
  }

  // ID-less rows fallback also covers entries whose ID query failed, already
  // handled by stillPending above.
  void noId;
  return {
    resolved,
    unresolved: pending.filter((entry) => !entry.row.abstract?.trim()).length,
    requests: state.requests,
    rateLimited: state.rateLimited,
    errors: [...new Set(state.errors)],
  };
}
