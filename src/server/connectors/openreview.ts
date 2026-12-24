import { z } from "zod";
import {
  normalizedPaperCandidate,
  type ConnectorValidation,
  type FetchInput,
  type NormalizedPaperCandidate,
  type SourceConnector,
} from "./types";
import { computeUniqueKey, extractArxivId, normalizeDoi } from "./dedupe";

const API_NOTES_URL = "https://api2.openreview.net/notes";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 1000;
const USER_AGENT = "Folio/1.0";

const openReviewConfigSchema = z.object({
  groupId: z
    .string()
    .trim()
    .min(1, "OpenReview groupId 不能为空")
    .refine((value) => !/\s/.test(value), {
      message: "OpenReview groupId 不能包含空白字符",
    }),
  invitation: z.string().trim().min(1).optional(),
});

type OpenReviewConfig = z.infer<typeof openReviewConfigSchema>;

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

/** OpenReview API v2 wraps content fields as `{ value: ... }`. */
function fieldValue(value: unknown): unknown {
  if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "value" in (value as Record<string, unknown>)
  ) {
    return (value as Record<string, unknown>).value;
  }
  return value;
}

function contentValue(
  content: Record<string, unknown>,
  key: string,
): unknown {
  return fieldValue(content[key]);
}

function contentText(
  content: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = contentValue(content, key);
  if (typeof value !== "string") return undefined;
  const collapsed = collapse(value);
  return collapsed || undefined;
}

function isoDateFrom(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e11 ? value : value * 1000;
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return undefined;
    return date.toISOString().slice(0, 10);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return isoDateFrom(Number(trimmed));
    const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/);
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
  return undefined;
}

function normalizeLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (!Number.isFinite(value)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(value)));
}

function resolveVenue(config: OpenReviewConfig, year?: number) {
  const base = config.groupId.replace(/\/+$/, "");
  if (config.invitation) {
    return { venueId: base, invitation: config.invitation };
  }
  const pinnedToYear = /\/\d{4}(?:\/|$)/.test(base);
  const venueId =
    year !== undefined && !pinnedToYear ? `${base}/${year}/Conference` : base;
  return { venueId, invitation: `${venueId}/-/Submission` };
}

function buildNotesUrl(
  config: OpenReviewConfig,
  input: FetchInput,
  limit: number,
): string {
  const url = new URL(API_NOTES_URL);
  const { invitation } = resolveVenue(config, input.year);
  url.searchParams.set("invitation", invitation);
  url.searchParams.set("limit", String(limit));
  return url.toString();
}

async function requestNotes(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`OpenReview 请求失败或超时：${detail}`);
  }
  if (response.status === 403) {
    throw new Error("OpenReview 返回 HTTP 403（可能需要人机校验）");
  }
  if (!response.ok) {
    let detail = "";
    try {
      detail = collapse(await response.text()).slice(0, 160);
    } catch {
      // Ignore body read failures.
    }
    throw new Error(
      `OpenReview 返回 HTTP ${response.status}${detail ? `：${detail}` : ""}`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new Error("OpenReview 返回了无法解析的 JSON 响应");
  }
}

function resolvePdfUrl(content: Record<string, unknown>): string | undefined {
  const raw =
    contentValue(content, "pdf") ??
    contentValue(content, "pdf_url") ??
    contentValue(content, "pdfUrl");
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed)) return validHttpUrl(trimmed);
  if (trimmed.startsWith("/")) {
    return validHttpUrl(`https://openreview.net${trimmed}`);
  }
  return validHttpUrl(`https://openreview.net/${trimmed}`);
}

function mapNote(raw: unknown): NormalizedPaperCandidate | undefined {
  const note = record(raw);
  const content = record(note.content);
  const title = contentText(content, "title");
  if (!title) return undefined;

  const rawAuthors = contentValue(content, "authors");
  const authors = (Array.isArray(rawAuthors) ? rawAuthors : [])
    .map((author) =>
      typeof author === "string"
        ? collapse(author)
        : collapse(text(record(author).fullname ?? record(author).name) ?? ""),
    )
    .filter(Boolean);

  const abstract = contentText(content, "abstract");
  const pdfUrl = resolvePdfUrl(content);
  const forumId = text(note.forum) ?? text(note.id);
  if (!forumId) return undefined;
  const externalUrl = validHttpUrl(
    `https://openreview.net/forum?id=${encodeURIComponent(forumId)}`,
  );
  if (!externalUrl) return undefined;

  const doiRaw = contentText(content, "doi");
  const doi = normalizeDoi(doiRaw);
  const arxivRaw = contentText(content, "arxiv") ?? contentText(content, "arxiv_id");
  const arxivId = extractArxivId(arxivRaw) ?? extractArxivId(doiRaw);

  const publishedAt =
    isoDateFrom(note.pdate) ??
    isoDateFrom(note.cdate) ??
    isoDateFrom(note.tcdate) ??
    isoDateFrom(contentValue(content, "publication_date"));
  const year = publishedAt
    ? Number.parseInt(publishedAt.slice(0, 4), 10)
    : undefined;

  try {
    const uniqueKey = computeUniqueKey({ doi, arxivId, title });
    return normalizedPaperCandidate.parse({
      uniqueKey,
      title,
      authors,
      externalUrl,
      rawSource: "openreview",
      ...(abstract ? { abstract } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      ...(year !== undefined && Number.isInteger(year) ? { year } : {}),
      ...(doi ? { doi } : {}),
      ...(arxivId ? { arxivId } : {}),
      ...(pdfUrl ? { oaPdfUrl: pdfUrl } : {}),
    });
  } catch {
    return undefined;
  }
}

async function fetchOpenReview(
  config: OpenReviewConfig,
  input: FetchInput,
): Promise<NormalizedPaperCandidate[]> {
  const limit = normalizeLimit(input.limit);
  const payload = await requestNotes(buildNotesUrl(config, input, limit));
  const notes = record(payload).notes;
  if (!Array.isArray(notes)) {
    throw new Error("OpenReview 响应缺少 notes 数组");
  }
  const candidates: NormalizedPaperCandidate[] = [];
  const since = input.since?.slice(0, 10);
  for (const raw of notes) {
    const candidate = mapNote(raw);
    if (!candidate) continue;
    // `input.year` selects the venue edition invitation (e.g. ICLR.cc/2026/
    // Conference); submission dates can fall in the previous calendar year, so
    // do not drop notes based on publication date here.
    if (since && candidate.publishedAt && candidate.publishedAt < since) {
      continue;
    }
    candidates.push(candidate);
  }
  return candidates.slice(0, input.limit ?? candidates.length);
}

function configIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "OpenReview 配置无效";
}

export const openReviewConnector: SourceConnector = {
  type: "openreview",

  async validate(config: Record<string, unknown>): Promise<ConnectorValidation> {
    const parsed = openReviewConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, message: configIssue(parsed.error) };
    }
    try {
      const sample = await fetchOpenReview(parsed.data, {
        config: parsed.data,
        limit: 1,
      });
      return {
        ok: sample.length > 0,
        message:
          sample.length > 0
            ? `OpenReview 数据源 ${parsed.data.groupId} 连接正常，返回 ${sample.length} 条样例`
            : `OpenReview 数据源 ${parsed.data.groupId} 请求成功但未返回论文样例`,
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
    const parsed = openReviewConfigSchema.safeParse(input.config);
    if (!parsed.success) {
      return Promise.reject(new Error(configIssue(parsed.error)));
    }
    return fetchOpenReview(parsed.data, input);
  },
};

export default openReviewConnector;
