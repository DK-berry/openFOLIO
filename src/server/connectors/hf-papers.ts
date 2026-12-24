import { z } from "zod";
import { isFrontMatter } from "../ai/scorer";
import {
  normalizedPaperCandidate,
  type ConnectorValidation,
  type FetchInput as BaseFetchInput,
  type NormalizedPaperCandidate,
  type SourceConnector,
} from "./types";
import { computeUniqueKey, extractArxivId, normalizeDoi } from "./dedupe";

type FetchInput = BaseFetchInput & {
  matches?: (candidate: NormalizedPaperCandidate) => boolean;
  onScanned?: (count: number, overLimit: number) => void;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const USER_AGENT = "Folio/1.0";

function isHuggingFaceApiEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "huggingface.co" &&
      url.pathname.startsWith("/api/")
    );
  } catch {
    return false;
  }
}

const hfConfigSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .min(1, "HuggingFace endpoint 不能为空")
    .refine(isHuggingFaceApiEndpoint, {
      message:
        "HuggingFace endpoint 必须是 https://huggingface.co/api/... 地址",
    }),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional(),
});

type HfConfig = z.infer<typeof hfConfigSchema>;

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

function isoDateFrom(value: unknown): string | undefined {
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

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function resolveLimit(config: HfConfig, input: FetchInput): number {
  const raw = input.limit ?? config.limit ?? DEFAULT_LIMIT;
  if (!Number.isFinite(raw)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(raw)));
}

function buildUrl(endpoint: string, limit: number): string {
  const url = new URL(endpoint);
  url.searchParams.set("limit", String(limit));
  return url.toString();
}

async function requestPapers(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`HuggingFace Daily Papers 请求失败或超时：${detail}`);
  }
  if (!response.ok) {
    let detail = "";
    try {
      detail = collapse(await response.text()).slice(0, 160);
    } catch {
      // Ignore body read failures.
    }
    throw new Error(
      `HuggingFace Daily Papers 返回 HTTP ${response.status}${detail ? `：${detail}` : ""}`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new Error("HuggingFace Daily Papers 返回了无法解析的 JSON 响应");
  }
}

function extractItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  const body = record(payload);
  if (Array.isArray(body.papers)) return body.papers;
  if (Array.isArray(body.daily_papers)) return body.daily_papers;
  throw new Error("HuggingFace Daily Papers 响应不是论文数组");
}

function mapItem(raw: unknown): NormalizedPaperCandidate | undefined {
  const item = record(raw);
  const nested = record(item.paper);
  const paper = Object.keys(nested).length > 0 ? nested : item;
  const title = collapse(text(paper.title) ?? text(item.title) ?? "");
  if (!title) return undefined;

  const rawAuthors = Array.isArray(paper.authors)
    ? paper.authors
    : Array.isArray(item.authors)
      ? item.authors
      : [];
  const authors = rawAuthors
    .map((entry) => {
      if (typeof entry === "string") return collapse(entry);
      const author = record(entry);
      return collapse(
        text(author.name) ?? text(author.fullname) ?? text(author.text) ?? "",
      );
    })
    .filter(Boolean);

  const abstract =
    collapse(
      text(paper.summary) ?? text(paper.abstract) ?? text(item.summary) ?? "",
    ) || undefined;

  const rawId =
    text(paper.id) ??
    text(paper.arxiv_id) ??
    text(paper.arxivId) ??
    text(item.id) ??
    text(item.arxiv_id);
  const arxivId = extractArxivId(rawId) ?? extractArxivId(text(paper.doi));
  const doi = normalizeDoi(text(paper.doi) ?? text(item.doi));

  const publishedAt =
    isoDateFrom(paper.publishedAt) ??
    isoDateFrom(item.publishedAt) ??
    isoDateFrom(paper.published_at) ??
    isoDateFrom(item.published_at) ??
    isoDateFrom(paper.submittedOnDaily) ??
    isoDateFrom(item.submittedOnDaily);
  const year = publishedAt
    ? Number.parseInt(publishedAt.slice(0, 4), 10)
    : undefined;

  const externalUrl = arxivId
    ? `https://arxiv.org/abs/${arxivId}`
    : (validHttpUrl(text(paper.url) ?? text(item.url)) ??
      (rawId
        ? validHttpUrl(
            `https://huggingface.co/papers/${encodeURIComponent(rawId)}`,
          )
        : undefined));
  if (!externalUrl) return undefined;

  const oaPdfUrl = arxivId
    ? `https://arxiv.org/pdf/${arxivId}`
    : validHttpUrl(
        text(paper.pdfUrl) ??
          text(paper.pdf_url) ??
          text(paper.oaPdfUrl) ??
          text(paper.oa_pdf_url),
      );

  const rawCitations = numberValue(
    paper.citationCount ??
      paper.citation_count ??
      paper.citations ??
      item.citationCount,
  );
  const citationCount =
    rawCitations !== undefined && rawCitations >= 0
      ? Math.trunc(rawCitations)
      : undefined;

  try {
    const uniqueKey = computeUniqueKey({ doi, arxivId, title });
    return normalizedPaperCandidate.parse({
      uniqueKey,
      title,
      authors,
      externalUrl,
      rawSource: "hf_papers",
      ...(abstract ? { abstract } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      ...(year !== undefined && Number.isInteger(year) ? { year } : {}),
      ...(doi ? { doi } : {}),
      ...(arxivId ? { arxivId } : {}),
      ...(oaPdfUrl ? { oaPdfUrl } : {}),
      ...(citationCount !== undefined ? { citationCount } : {}),
    });
  } catch {
    return undefined;
  }
}

async function fetchHfPapers(
  config: HfConfig,
  input: FetchInput,
): Promise<NormalizedPaperCandidate[]> {
  const limit = resolveLimit(config, input);
  const poolSize = input.matches
    ? Math.max(limit, config.limit ?? DEFAULT_LIMIT)
    : limit;
  const payload = await requestPapers(buildUrl(config.endpoint, poolSize));
  const items = extractItems(payload);
  const candidates: NormalizedPaperCandidate[] = [];
  const since = input.since?.slice(0, 10);
  for (const raw of items) {
    const candidate = mapItem(raw);
    if (!candidate || isFrontMatter(candidate.title)) continue;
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
    if (!input.matches || input.matches(candidate)) candidates.push(candidate);
  }
  input.onScanned?.(items.length, Math.max(0, candidates.length - limit));
  return candidates.slice(0, limit);
}

function configIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "HuggingFace Daily Papers 配置无效";
}

export const hfPapersConnector = {
  type: "hf_papers",

  async validate(
    config: Record<string, unknown>,
  ): Promise<ConnectorValidation> {
    const parsed = hfConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, message: configIssue(parsed.error) };
    }
    try {
      const sample = await fetchHfPapers(parsed.data, {
        config: parsed.data,
        limit: 1,
      });
      return {
        ok: sample.length > 0,
        message:
          sample.length > 0
            ? `HuggingFace Daily Papers 连接正常，返回 ${sample.length} 条样例`
            : "HuggingFace Daily Papers 请求成功但未返回论文样例",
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
    const parsed = hfConfigSchema.safeParse(input.config);
    if (!parsed.success) {
      return Promise.reject(new Error(configIssue(parsed.error)));
    }
    return fetchHfPapers(parsed.data, input);
  },
} satisfies SourceConnector;

export default hfPapersConnector;
