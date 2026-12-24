import { setTimeout as sleep } from "node:timers/promises";
import { isFrontMatter } from "../ai/scorer";
import {
  computeUniqueKey,
  normalizeArxivId,
  normalizeDoi,
} from "./dedupe";
import {
  abortable,
  normalizedPaperCandidate,
  type NormalizedPaperCandidate,
} from "./types";

export const SEMANTIC_SCHOLAR_FIELDS =
  "paperId,title,abstract,year,venue,publicationDate,authors,externalIds,openAccessPdf,citationCount";

export const SEMANTIC_SCHOLAR_VENUE_ALIASES: Readonly<Record<string, string>> =
  {
    AIED: "Artificial Intelligence in Education",
    ITS: "Intelligent Tutoring Systems",
    EDM: "Educational Data Mining",
    ICLR: "International Conference on Learning Representations",
    KDD: "Knowledge Discovery and Data Mining",
    RecSys: "ACM Conference on Recommender Systems",
    AAMAS: "Adaptive Agents and Multi-Agent Systems",
    ICWSM: "International Conference on Web and Social Media",
    ICDM: "IEEE International Conference on Data Mining",
    "ECML-PKDD": "ECML/PKDD",
    NeurIPS: "Neural Information Processing Systems",
    CVPR: "Computer Vision and Pattern Recognition",
    CSCW: "CSCW",
    TASLP: "IEEE/ACM Transactions on Audio, Speech, and Language Processing",
    ACL: "Association for Computational Linguistics",
    EMNLP: "Empirical Methods in Natural Language Processing",
    NAACL:
      "North American Chapter of the Association for Computational Linguistics",
    COLING: "International Conference on Computational Linguistics",
    JMLR: "Journal of Machine Learning Research",
    JEDM: "Journal of Educational Data Mining",
    "L@S": "Learning at Scale",
    LAK: "Learning Analytics and Knowledge",
    CHI: "Conference on Human Factors in Computing Systems",
    UIST: "User Interface Software and Technology",
    SIGIR: "Special Interest Group on Information Retrieval",
    CIKM: "Conference on Information and Knowledge Management",
    WSDM: "Web Search and Data Mining",
    WWW: "The Web Conference",
    "ACM MM": "ACM Multimedia",
    ICDE: "International Conference on Data Engineering",
    ICALT: "International Conference on Advanced Learning Technologies",
    AAAI: "AAAI Conference on Artificial Intelligence",
    IJCAI: "International Joint Conference on Artificial Intelligence",
    IUI: "Intelligent User Interfaces",
    UMAP: "User Modeling Adaptation and Personalization",
    ICLS: "International Conference of the Learning Sciences",
    CSCL: "Computer-Supported Collaborative Learning",
  };

const API_URL =
  "https://api.semanticscholar.org/graph/v1/paper/search/bulk";
const TIMEOUT_MS = 15_000;
const RETRY_DELAY_MS = 2000;
const MAX_CANDIDATES = 2000;
const MAX_CONTINUATION_TOKENS = 2;

export function semanticScholarVenueQuery(
  venueAbbr: string,
  venueName?: string | null,
) {
  const alias = SEMANTIC_SCHOLAR_VENUE_ALIASES[venueAbbr.trim()];
  if (alias) return alias;
  const name = venueName?.trim();
  return name || venueAbbr.trim();
}

function fastRetryMode() {
  return (
    process.env.VITEST === "true" ||
    process.env.NODE_ENV === "test" ||
    process.env.FOLIO_FAST_RETRY === "1"
  );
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

function collapse(value: string) {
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

export function parseSemanticScholarBulk(
  payload: unknown,
  venueAbbr: string,
  venueName: string,
  yearFrom: number,
  yearTo: number,
  strict = false,
): NormalizedPaperCandidate[] {
  const body = record(payload);
  const data = Array.isArray(body.data) ? body.data : [];
  const rows: NormalizedPaperCandidate[] = [];
  const aliases = [venueAbbr, venueName, semanticScholarVenueQuery(venueAbbr, venueName)]
    .map(value => collapse(value).toLowerCase());
  for (const raw of data) {
    const item = record(raw);
    const title = collapse(text(item.title) ?? "");
    if (!title || isFrontMatter(title)) continue;
    const authors = (Array.isArray(item.authors) ? item.authors : [])
      .map((author) =>
        typeof author === "string"
          ? collapse(author)
          : collapse(text(record(author).name) ?? ""),
      )
      .filter(Boolean);
    const externalIds = record(item.externalIds);
    const doi = normalizeDoi(text(externalIds.DOI) ?? "");
    const arxivId = normalizeArxivId(text(externalIds.ArXiv) ?? "");
    const openAccess = record(item.openAccessPdf);
    const oaPdfUrl = validHttpUrl(openAccess.url);
    const rawYear = numberValue(item.year);
    const publicationDate = isoDate(item.publicationDate);
    const year =
      rawYear !== undefined &&
      Number.isInteger(rawYear) &&
      rawYear >= 1000 &&
      rawYear <= 9999
        ? rawYear
        : publicationDate
          ? Number.parseInt(publicationDate.slice(0, 4), 10)
          : undefined;
    if (year !== undefined && (year < yearFrom || year > yearTo)) continue;
    const venue = text(item.venue);
    if (strict && (!year || !venue)) continue;
    if (venue && !aliases.includes(collapse(venue).toLowerCase())) continue;
    const paperId = text(item.paperId);
    const externalUrl =
      (doi ? `https://doi.org/${doi}` : undefined) ??
      (paperId
        ? `https://www.semanticscholar.org/paper/${encodeURIComponent(paperId)}`
        : undefined) ??
      oaPdfUrl ??
      validHttpUrl(item.url);
    if (!externalUrl) continue;
    const rawCitations = numberValue(item.citationCount);
    const citationCount =
      rawCitations !== undefined && rawCitations >= 0
        ? Math.trunc(rawCitations)
        : undefined;
    const abstract = text(item.abstract);
    const publishedAt =
      publicationDate ?? (year !== undefined ? String(year) : undefined);
    const venueFullName =
      text(item.venue) ?? (venueName.trim() || undefined);
    try {
      const parsed = normalizedPaperCandidate.parse({
        uniqueKey: computeUniqueKey({ doi, arxivId, title }),
        title,
        authors,
        ...(abstract ? { abstract: collapse(abstract) } : {}),
        ...(year !== undefined ? { year } : {}),
        ...(publishedAt ? { publishedAt } : {}),
        venueAbbr,
        ...(venueFullName ? { venueFullName } : {}),
        externalUrl,
        ...(doi ? { doi } : {}),
        ...(arxivId ? { arxivId } : {}),
        ...(oaPdfUrl ? { oaPdfUrl } : {}),
        ...(citationCount !== undefined ? { citationCount } : {}),
        rawSource: "semantic_scholar",
      });
      rows.push(parsed);
    } catch {
      // Skip malformed upstream records instead of failing the whole batch.
    }
  }
  return rows;
}

export async function fetchSemanticScholarVenue(
  venueAbbr: string,
  venueName: string,
  yearFrom: number,
  yearTo: number,
  signal?: AbortSignal,
  strict = false,
): Promise<{
  candidates: NormalizedPaperCandidate[];
  scanned: number;
  partial: boolean;
  error?: Error;
}> {
  const query = semanticScholarVenueQuery(venueAbbr, venueName);
  const candidates: NormalizedPaperCandidate[] = [];
  const visited = new Set<string>();
  const fast = fastRetryMode();
  let token: string | undefined;
  let continuations = 0;
  let scanned = 0;
  let expected = 0;
  const buildUrl = (tokenValue?: string) => {
    const url = new URL(API_URL);
    url.searchParams.set("venue", query);
    url.searchParams.set("year", `${yearFrom}-${yearTo}`);
    url.searchParams.set("fields", SEMANTIC_SCHOLAR_FIELDS);
    if (tokenValue) url.searchParams.set("token", tokenValue);
    return url.toString();
  };
  const graceful = (error: Error) => ({
    candidates,
    scanned,
    partial: scanned > 0 || continuations > 0,
    error,
  });
  while (true) {
    const url = buildUrl(token);
    const deadline = AbortSignal.timeout(TIMEOUT_MS);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response: Response | undefined;
    let retried = false;
    let failure: Error | undefined;
    while (true) {
      try {
        const apiKey = process.env.SEMANTIC_SCHOLAR_API_KEY?.trim();
        response = await abortable(combined, () =>
          fetch(url, {
            signal: combined,
            headers: {
              Accept: "application/json",
              ...(apiKey ? { "x-api-key": apiKey } : {}),
            },
          }),
        );
      } catch (caught) {
        const detail = caught instanceof Error ? caught.message : String(caught);
        const message =
          caught instanceof Error &&
          (caught.name === "TimeoutError" ||
            caught.name === "AbortError" ||
            /time(?:d ?out|out)|abort/i.test(detail))
            ? "Semantic Scholar 检索超时"
            : `Semantic Scholar 请求失败：${detail}`;
        failure = new Error(message);
        response = undefined;
        break;
      }
      if (response.status === 429) {
        void response.body?.cancel().catch(() => {});
        response = undefined;
        if (!retried) {
          retried = true;
          if (!fast) {
            try {
              await sleep(RETRY_DELAY_MS, undefined, signal ? { signal } : undefined);
            } catch {
              // Fall through to the graceful error response below.
              break;
            }
          }
          continue;
        }
        failure = new Error("Semantic Scholar 请求受限（HTTP 429）");
        break;
      }
      if (!response.ok) {
        const status = response.status;
        void response.body?.cancel().catch(() => {});
        response = undefined;
        failure = new Error(`Semantic Scholar HTTP ${status}`);
        break;
      }
      break;
    }
    if (!response) {
      return graceful(failure ?? new Error("Semantic Scholar 请求失败"));
    }
    let payload: unknown;
    try {
      payload = await abortable(combined, () => response!.json());
    } catch {
      return graceful(new Error("Semantic Scholar 返回了无法解析的 JSON 响应"));
    }
    const body = record(payload);
    if (!Array.isArray(body.data)) return graceful(new Error("Semantic Scholar 响应缺少 data"));
    expected = Math.max(expected, numberValue(body.total) ?? 0);
    const data = body.data.slice(0, MAX_CANDIDATES - scanned);
    scanned += data.length;
    candidates.push(
      ...parseSemanticScholarBulk(
        {data},
        venueAbbr,
        venueName,
        yearFrom,
        yearTo,
        strict,
      ),
    );
    const nextToken = text(body.token);
    if (data.length < body.data.length)
      return graceful(new Error("Semantic Scholar 分页达到记录上限"));
    if (!nextToken) {
      if (scanned < expected) return graceful(new Error("Semantic Scholar 分页游标缺失"));
      return { candidates, scanned, partial: false };
    }
    if (visited.has(nextToken)) return graceful(new Error("Semantic Scholar 分页游标重复"));
    if (scanned >= MAX_CANDIDATES || continuations >= MAX_CONTINUATION_TOKENS)
      return graceful(new Error("Semantic Scholar 分页达到上限"));
    visited.add(nextToken);
    token = nextToken;
    continuations++;
  }
}
