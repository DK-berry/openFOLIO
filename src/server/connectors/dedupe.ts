import { arxivIdentifier, doiId } from "@/shared";
import { createHash } from "node:crypto";
import { normalizedPaperCandidate, type NormalizedPaperCandidate } from "./types";

export type UniqueKeyInput = {
  doi?: string | null;
  arxivId?: string | null;
  /** Alias accepted for convenience when callers use the OpenAlex/API field name. */
  arxiv?: string | null;
  title?: string | null;
};

const DOI_PREFIXES = [
  /^doi:\s*/i,
  /^https?:\/\/(?:dx\.)?doi\.org\//i,
  /^https?:\/\/(?:www\.)?doi\.org\//i,
];

/** Normalize a DOI to its bare lowercase form (without URL / doi: prefix). */
export function normalizeDoi(raw?: string | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  let value = raw.trim();
  if (!value) return undefined;
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefix of DOI_PREFIXES) {
      const next = value.replace(prefix, "");
      if (next !== value) {
        value = next;
        changed = true;
      }
    }
  }
  value = value
    .replace(/^['"<]+|['">]+$/g, "")
    .replace(/[.,;]+$/g, "")
    .toLowerCase();
  return doiId.safeParse(value).success ? value : undefined;
}

/** Normalize an arXiv identifier (without URL, arXiv: prefix or version suffix). */
export function normalizeArxivId(raw?: string | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  let value = raw.trim();
  if (!value) return undefined;
  value = value.replace(/^arxiv:\s*/i, "");
  const url = URL.parse(value);
  if (url) {
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
        !["arxiv.org", "www.arxiv.org", "export.arxiv.org"].includes(url.hostname))
      return undefined;
    const match = /^\/(?:abs|pdf|html)\/(.+)$/.exec(url.pathname);
    if (!match?.[1]) return undefined;
    value = match[1].replace(/\/+$/g, "").replace(/\.pdf$/i, "");
  }
  value = value.replace(/v\d+$/i, "");
  value = value.trim().toLowerCase();
  return arxivIdentifier.safeParse(value).success ? value : undefined;
}

/** Extract an arXiv id from a URL, DOI (10.48550/arXiv.*) or prefixed string. */
export function extractArxivId(raw?: string | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  const url = URL.parse(value);
  if (url && ["arxiv.org", "www.arxiv.org", "export.arxiv.org"].includes(url.hostname))
    return normalizeArxivId(value);
  const doi = normalizeDoi(value);
  const doiMatch = doi?.match(/^10\.48550\/arxiv\.(.+)$/);
  if (doiMatch?.[1]) return normalizeArxivId(doiMatch[1]);
  if (/^arxiv:/i.test(value)) return normalizeArxivId(value);
  if (
    /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?$/i.test(value)
  ) {
    return normalizeArxivId(value);
  }
  return undefined;
}

/** Normalize a title for deterministic hashing (case/punctuation/space-insensitive). */
export function normalizeTitle(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/<[^>]*>/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Deterministic unique key: normalized doi > normalized arxiv > title SHA-1. */
export function computeUniqueKey(input: UniqueKeyInput): string;
export function computeUniqueKey(
  doi?: string | null,
  arxivId?: string | null,
  title?: string | null,
): string;
export function computeUniqueKey(
  inputOrDoi?: UniqueKeyInput | string | null,
  positionalArxivId?: string | null,
  positionalTitle?: string | null,
): string {
  const input: UniqueKeyInput =
    typeof inputOrDoi === "object" && inputOrDoi !== null
      ? inputOrDoi
      : {
          doi: typeof inputOrDoi === "string" ? inputOrDoi : undefined,
          arxivId: positionalArxivId,
          title: positionalTitle,
        };
  const doi = normalizeDoi(input.doi);
  if (doi) return `doi:${doi}`;
  const arxivId = normalizeArxivId(input.arxivId ?? input.arxiv);
  if (arxivId) return `arxiv:${arxivId}`;
  const title = normalizeTitle(input.title);
  if (!title) {
    throw new Error("无法生成唯一键：缺少 DOI、arXiv ID 与标题");
  }
  const digest = createHash("sha1").update(title).digest("hex");
  return `title:${digest}`;
}

function hasText(value?: string): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function richness(candidate: NormalizedPaperCandidate): number {
  let score = 0;
  if (hasText(candidate.oaPdfUrl)) score += 8;
  if (hasText(candidate.abstract)) score += 4;
  if (typeof candidate.citationCount === "number") score += 2;
  if (hasText(candidate.doi)) score += 2;
  if (hasText(candidate.arxivId)) score += 2;
  if (candidate.authors.length > 0) score += 1;
  if (hasText(candidate.publishedAt)) score += 1;
  if (hasText(candidate.venueAbbr)) score += 1;
  return score;
}

function longerText(
  a?: string,
  b?: string,
): string | undefined {
  if (!hasText(a)) return hasText(b) ? b : undefined;
  if (!hasText(b)) return a;
  return b.trim().length > a.trim().length ? b : a;
}

function mergeGroup(
  uniqueKey: string,
  group: NormalizedPaperCandidate[],
): NormalizedPaperCandidate {
  const ranked = group
    .map((candidate, index) => ({
      candidate,
      index,
      score: richness(candidate),
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.candidate);
  const base = ranked[0]!;
  let abstract: string | undefined;
  let authors: string[] = [];
  let citationCount: number | undefined;
  let publishedAt: string | undefined;
  let year: number | undefined;
  let venueAbbr: string | undefined;
  let doi: string | undefined;
  let arxivId: string | undefined;
  let oaPdfUrl: string | undefined;

  for (const candidate of ranked) {
    abstract = longerText(abstract, candidate.abstract);
    if (candidate.authors.length > authors.length) authors = candidate.authors;
    if (typeof candidate.citationCount === "number") {
      citationCount =
        citationCount === undefined
          ? candidate.citationCount
          : Math.max(citationCount, candidate.citationCount);
    }
    publishedAt ??= hasText(candidate.publishedAt)
      ? candidate.publishedAt
      : undefined;
    year ??= candidate.year;
    venueAbbr ??= hasText(candidate.venueAbbr) ? candidate.venueAbbr : undefined;
    doi ??= hasText(candidate.doi) ? candidate.doi : undefined;
    arxivId ??= hasText(candidate.arxivId) ? candidate.arxivId : undefined;
    oaPdfUrl ??= hasText(candidate.oaPdfUrl) ? candidate.oaPdfUrl : undefined;
  }
  if (year === undefined && publishedAt) {
    const parsed = Number.parseInt(publishedAt.slice(0, 4), 10);
    if (Number.isInteger(parsed) && parsed >= 1000 && parsed <= 9999) {
      year = parsed;
    }
  }

  return normalizedPaperCandidate.parse({
    uniqueKey,
    title: base.title,
    authors,
    externalUrl: base.externalUrl,
    rawSource: base.rawSource,
    ...(abstract !== undefined ? { abstract } : {}),
    ...(publishedAt !== undefined ? { publishedAt } : {}),
    ...(year !== undefined ? { year } : {}),
    ...(venueAbbr !== undefined ? { venueAbbr } : {}),
    ...(doi !== undefined ? { doi } : {}),
    ...(arxivId !== undefined ? { arxivId } : {}),
    ...(oaPdfUrl !== undefined ? { oaPdfUrl } : {}),
    ...(citationCount !== undefined ? { citationCount } : {}),
  });
}

/**
 * Deterministically merge duplicate candidates by `uniqueKey`, keeping the
 * richest metadata (OA PDF URL, longest abstract, highest citation count).
 * Output order follows the first occurrence of each key.
 */
export function dedupeCandidates(
  candidates: NormalizedPaperCandidate[],
): NormalizedPaperCandidate[] {
  const groups = new Map<string, NormalizedPaperCandidate[]>();
  for (const candidate of candidates) {
    const key =
      candidate.uniqueKey ||
      computeUniqueKey({
        doi: candidate.doi,
        arxivId: candidate.arxivId,
        title: candidate.title,
      });
    const bucket = groups.get(key);
    if (bucket) bucket.push(candidate);
    else groups.set(key, [candidate]);
  }
  const result: NormalizedPaperCandidate[] = [];
  for (const [key, group] of groups) {
    result.push(mergeGroup(key, group));
  }
  return result;
}
