import {sources as adapters} from "../connectors/source-capabilities";
import { z } from "zod";
import {
  normalizedPaperCandidate,
  type ConnectorValidation,
  type FetchInput,
  type NormalizedPaperCandidate,
  type SourceConnector,
} from "./types";
import {
  computeUniqueKey,
  extractArxivId,
  normalizeDoi,
} from "./dedupe";

const API_SEARCH_URL = "https://dblp.org/search/publ/api";
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 1000;
const USER_AGENT = "Folio/1.0";
const VENUE_KEY_PATTERN = /^(conf|journals)\/[A-Za-z0-9_.-]+$/;

const dblpConfigSchema = z.object({
  venueKey: z
    .string()
    .trim()
    .min(1, "DBLP venueKey 不能为空")
    .refine((value) => VENUE_KEY_PATTERN.test(value), {
      message: "DBLP venueKey 必须形如 conf/kdd 或 journals/tods",
    }),
  timeoutMs: z.number().int().min(100).max(30_000).optional(),
});

type DblpConfig = z.infer<typeof dblpConfigSchema>;

export type DblpDiagnostic = {
  connector: "dblp";
  code: "DBLP_ANUBIS_CHALLENGE";
  venueKey: string;
  httpStatus: number;
  reason: string;
  retryable: boolean;
  message: string;
};

/**
 * Structured diagnostic error raised when DBLP's Anubis bot wall refuses the
 * automated request (typically HTTP 202 with an interstitial HTML page).
 */
export class DblpBlockedError extends Error {
  readonly code = "DBLP_ANUBIS_BLOCKED";
  readonly status: number;
  readonly venueKey: string;
  readonly diagnostic: DblpDiagnostic;

  constructor(venueKey: string, status: number, reason: string) {
    const message =
      `DBLP BLOCKED：自动获取 ${venueKey} 被 Anubis 人机校验拦截（HTTP ${status}）。` +
      "该来源的 DBLP 标识需要稍后在浏览器中确认，或等待反爬校验解除后重试。";
    super(message);
    this.name = "DblpBlockedError";
    this.status = status;
    this.venueKey = venueKey;
    this.diagnostic = {
      connector: "dblp",
      code: "DBLP_ANUBIS_CHALLENGE",
      venueKey,
      httpStatus: status,
      reason,
      retryable: true,
      message,
    };
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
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

function resolveLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (!Number.isFinite(value)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(value)));
}

function buildSearchUrl(
  config: DblpConfig,
  input: FetchInput,
  limit: number,
): string {
  const url = new URL(API_SEARCH_URL);
  const tokens = [`streamid:${config.venueKey}:`];
  if (input.year !== undefined) tokens.push(`year:${input.year}:`);
  url.searchParams.set("q", tokens.join(" "));
  url.searchParams.set("format", "json");
  url.searchParams.set("h", String(limit));
  url.searchParams.set("f", "0");
  return url.toString();
}

function looksLikeAnubis(body: string): boolean {
  return /\banubis\b|not a bot|making sure you're not a bot|bot verification/i.test(
    body,
  );
}

function withTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`DBLP ${label}超时（${timeoutMs}ms）`));
    }, timeoutMs);
  });
  return Promise.race([work(controller.signal), timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function requestDblp(
  config: DblpConfig,
  input: FetchInput,
  limit: number,
): Promise<unknown> {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const url = buildSearchUrl(config, input, limit);
  let response: Response;
  try {
    response = await withTimeout(
      (signal) =>
        fetch(url, {
          headers: {
            Accept: "application/json, text/html;q=0.5, */*;q=0.1",
            "User-Agent": USER_AGENT,
          },
          signal,
        }),
      timeoutMs,
      "请求",
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`DBLP 请求失败：${detail}`);
  }

  let body = "";
  try {
    body = await withTimeout(() => response.text(), timeoutMs, "响应读取");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`DBLP 响应读取失败：${detail}`);
  }

  const contentType = response.headers?.get?.("content-type") ?? "";
  const anubis = looksLikeAnubis(body);
  const startsWithJson = body.trimStart().startsWith("{");
  if (
    response.status === 202 ||
    (anubis && (contentType.includes("html") || !startsWithJson))
  ) {
    throw new DblpBlockedError(
      config.venueKey,
      response.status,
      anubis ? "Anubis bot challenge detected" : "HTTP 202 challenge response",
    );
  }
  if (!response.ok) {
    const detail = collapse(body).slice(0, 160);
    throw new Error(
      `DBLP 返回 HTTP ${response.status}${detail ? `：${detail}` : ""}`,
    );
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error("DBLP 返回了无法解析的 JSON 响应");
  }
}

function authorsOf(info: Record<string, unknown>): string[] {
  const authors = record(info.authors);
  const raw = authors.author;
  if (raw === undefined) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .map((entry) => {
      if (typeof entry === "string") return collapse(entry);
      const author = record(entry);
      return collapse(text(author.text) ?? text(author.name) ?? "");
    })
    .filter(Boolean);
}

function firstUrlFromInfo(info: Record<string, unknown>): string | undefined {
  const ee = info.ee;
  const candidates = Array.isArray(ee) ? ee : ee === undefined ? [] : [ee];
  for (const candidate of candidates) {
    const url = validHttpUrl(candidate);
    if (url) return url;
  }
  return validHttpUrl(info.url);
}

function extractDoiFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  if (/^10\.\d{4,9}\/\S+$/.test(url.trim())) return normalizeDoi(url);
  if (/^https?:\/\/(?:dx\.)?doi\.org\//i.test(url)) return normalizeDoi(url);
  return undefined;
}

function mapHit(info: Record<string, unknown>): NormalizedPaperCandidate | undefined {
  const rawTitle = collapse(text(info.title) ?? "");
  if (!rawTitle) return undefined;
  const title = rawTitle.replace(/\.$/, "").trim();
  if (!title) return undefined;

  const authors = authorsOf(info);

  const rawYear = text(info.year);
  const yearNumber = rawYear ? Number.parseInt(rawYear, 10) : undefined;
  const year =
    yearNumber !== undefined &&
    Number.isInteger(yearNumber) &&
    yearNumber >= 1000 &&
    yearNumber <= 9999
      ? yearNumber
      : undefined;
  const publishedAt = year !== undefined ? `${year}-01-01` : undefined;

  const eeUrl = firstUrlFromInfo(info);
  const key = text(info.key);
  const dblpUrl = key
    ? validHttpUrl(
        `https://dblp.org/rec/${key.replace(/^\/+/, "").replace(/\.html$/i, "")}.html`,
      )
    : undefined;
  const archiveSeries = !!adapters.archiveDblp&&key?.startsWith(adapters.archiveDblp);
  const externalUrl =
    (archiveSeries ? dblpUrl : eeUrl) ??
    dblpUrl ??
    validHttpUrl(`https://dblp.org/search?q=${encodeURIComponent(title)}`);
  if (!externalUrl) return undefined;

  const doi = normalizeDoi(text(info.doi)) ?? extractDoiFromUrl(eeUrl);
  const arxivId = extractArxivId(eeUrl) ?? extractArxivId(text(info.doi));
  const oaPdfUrl =
    eeUrl && /\.pdf(?:$|[?#])/i.test(eeUrl) ? eeUrl : undefined;

  try {
    const uniqueKey = computeUniqueKey({ doi, arxivId, title });
    return normalizedPaperCandidate.parse({
      uniqueKey,
      title,
      authors,
      externalUrl,
      rawSource: "dblp",
      ...(archiveSeries ? { venueAbbr: adapters.archiveKey } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      ...(year !== undefined ? { year } : {}),
      ...(doi ? { doi } : {}),
      ...(arxivId ? { arxivId } : {}),
      ...(oaPdfUrl ? { oaPdfUrl } : {}),
    });
  } catch {
    return undefined;
  }
}

async function fetchDblp(
  config: DblpConfig,
  input: FetchInput,
): Promise<NormalizedPaperCandidate[]> {
  const limit = resolveLimit(input.limit);
  const payload = await requestDblp(config, input, limit);
  const result = record(record(payload).result);
  const hits = record(result.hits).hit;
  const list = Array.isArray(hits) ? hits : hits === undefined ? [] : [hits];
  const candidates: NormalizedPaperCandidate[] = [];
  const since = input.since?.slice(0, 10);
  for (const hit of list) {
    const info = record(record(hit).info);
    const candidate = mapHit(info);
    if (!candidate) continue;
    if (
      input.year !== undefined &&
      candidate.year !== undefined &&
      candidate.year !== input.year
    ) {
      continue;
    }
    if (since && candidate.publishedAt && candidate.publishedAt < since) {
      continue;
    }
    candidates.push(candidate);
  }
  return candidates.slice(0, input.limit ?? candidates.length);
}

function configIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "DBLP 配置无效";
}

export const dblpConnector: SourceConnector = {
  type: "dblp",

  async validate(config: Record<string, unknown>): Promise<ConnectorValidation> {
    const parsed = dblpConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, message: configIssue(parsed.error) };
    }
    try {
      const sample = await fetchDblp(parsed.data, {
        config: parsed.data,
        limit: 1,
      });
      return {
        ok: sample.length > 0,
        message:
          sample.length > 0
            ? `DBLP 数据源 ${parsed.data.venueKey} 连接正常，返回 ${sample.length} 条样例`
            : `DBLP 数据源 ${parsed.data.venueKey} 请求成功但未返回论文样例`,
        sampleCount: sample.length,
      };
    } catch (error) {
      if (error instanceof DblpBlockedError) {
        return { ok: false, message: error.message };
      }
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  },

  fetchCandidates(input: FetchInput): Promise<NormalizedPaperCandidate[]> {
    const parsed = dblpConfigSchema.safeParse(input.config);
    if (!parsed.success) {
      return Promise.reject(new Error(configIssue(parsed.error)));
    }
    return fetchDblp(parsed.data, input);
  },
};

export default dblpConnector;
