import starterDirections from "../../../data/presets/directions.seed.json";
import type { Direction } from "@/shared";
import type { Locale } from "@/i18n/core/locale";

export type TopicDirectionDraft = {
  name: string;
  slug: string;
  keywords: string[];
  searchQuery: string;
};

const STARTER_CATALOG_TITLES = new Set([
  "acm computing surveys",
  "the lancet",
  "physical review letters",
  "proceedings of the ieee",
  "american economic review",
  "the annals of statistics",
  "artificial intelligence",
  "cell",
  "science",
  "journal of materials science",
  "american sociological review",
  "environmental science & technology",
]);

const ENGLISH_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "based",
  "by",
  "for",
  "from",
  "in",
  "into",
  "of",
  "on",
  "or",
  "research",
  "study",
  "studies",
  "the",
  "to",
  "using",
  "via",
  "with",
]);

const CJK_STOP_TERMS = new Set([
  "研究",
  "分析",
  "方法",
  "系统",
  "应用",
  "基于",
  "相关",
  "方向",
]);

function normalizeSpaces(input: string): string {
  return input.normalize("NFKC").replace(/\s+/g, " ").trim();
}

function splitBilingualSegments(rawTopic: string): string[] {
  return normalizeSpaces(rawTopic)
    .split(/\s*[\/｜|]\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function hasHan(text: string): boolean {
  return /\p{Script=Han}/u.test(text);
}

function hasLatin(text: string): boolean {
  return /[A-Za-z]{2,}/.test(text);
}

/**
 * Normalizes mixed Chinese/English topic input for OpenAlex / Crossref lookup.
 * When a user enters "城市热岛效应与遥感监测 / Urban heat island remote sensing",
 * extracting the English side prevents literal slash queries from killing recall.
 */
export function extractRecommendQuery(rawTopic: string): string {
  const cleaned = normalizeSpaces(rawTopic);
  if (!cleaned) return "";
  const segments = splitBilingualSegments(cleaned);
  if (segments.length >= 2) {
    const latinOnly = segments.find((seg) => hasLatin(seg) && !hasHan(seg));
    if (latinOnly && latinOnly.length >= 3) {
      return latinOnly;
    }
  }
  return cleaned;
}

/**
 * Parses a comma/newline-separated keyword string into clean deduplicated terms.
 */
export function parseKeywordInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，;\n]+/)) {
    const term = normalizeSpaces(part);
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
  }
  return out.slice(0, 12);
}

/**
 * Derives a ready-to-save Research Direction draft from a free-text research topic
 * so cold-start radar sync matches real papers immediately without requiring an LLM.
 */
export function deriveDirectionDraft(rawTopic: string): TopicDirectionDraft {
  const cleaned = normalizeSpaces(rawTopic);
  const segments = splitBilingualSegments(cleaned);
  const searchQuery = extractRecommendQuery(cleaned);

  const primaryName = (segments[0] ?? cleaned).slice(0, 48).trim();
  const slugBase = (searchQuery || primaryName)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const slug = slugBase || "research-focus";

  const keywords: string[] = [];
  const seen = new Set<string>();
  const push = (term: string) => {
    const norm = normalizeSpaces(term);
    if (!norm) return;
    const lower = norm.toLowerCase();
    if (seen.has(lower)) return;
    if (hasHan(norm)) {
      if (norm.length < 2 || CJK_STOP_TERMS.has(norm)) return;
      seen.add(lower);
      keywords.push(norm);
    } else {
      if (norm.length < 2 || ENGLISH_STOP_WORDS.has(lower)) return;
      seen.add(lower);
      keywords.push(lower);
    }
  };

  for (const segment of segments) {
    if (!hasHan(segment) && hasLatin(segment)) {
      // Split by logical conjunctions/commas first to keep meaningful phrases
      const phrases = segment
        .split(/\s*(?:,|&|\band\b|\bor\b)\s*/i)
        .map((p) => normalizeSpaces(p))
        .filter(Boolean);
      for (const phrase of phrases) {
        const words = phrase
          .split(/\s+/)
          .map((w) => w.replace(/^[^\p{L}\p{N}-]+|[^\p{L}\p{N}-]+$/gu, ""))
          .filter(Boolean);
        const meaningful = words.filter(
          (w) => w.length >= 3 && !ENGLISH_STOP_WORDS.has(w.toLowerCase()),
        );
        if (meaningful.length >= 2 && meaningful.length <= 4) {
          push(meaningful.join(" "));
        }
        // Add adjacent bigrams for longer phrases so coarseFilter hits partial matches
        if (meaningful.length >= 3) {
          for (let i = 0; i < meaningful.length - 1; i++) {
            push(`${meaningful[i]} ${meaningful[i + 1]}`);
          }
        }
        for (const w of meaningful) {
          if (w.length >= 4) push(w);
        }
      }
    } else if (hasHan(segment)) {
      const cjkParts = segment
        .split(/[、，,与和及的在]+/)
        .map((p) => p.trim())
        .filter((p) => p.length >= 2);
      for (const part of cjkParts) {
        push(part);
      }
      if (cjkParts.length === 0) {
        push(segment);
      }
    }
  }

  if (keywords.length === 0 && primaryName) {
    push(primaryName);
  }

  return {
    name: primaryName,
    slug,
    keywords: keywords.slice(0, 8),
    searchQuery,
  };
}

/**
 * Detects when `/api/desktop/recommend` fell back to the generic 12-journal starter list
 * because no catalog or OpenAlex venue matched the user's topic.
 */
export function isGenericFallbackRows(
  rawTopic: string,
  rows: ReadonlyArray<{ title: string; abbr?: string }>,
): boolean {
  if (rows.length !== STARTER_CATALOG_TITLES.size) return false;
  const allStarter = rows.every((row) =>
    STARTER_CATALOG_TITLES.has(row.title.trim().toLowerCase()),
  );
  if (!allStarter) return false;

  const draft = deriveDirectionDraft(rawTopic);
  const tokens = [
    ...draft.keywords,
    ...extractRecommendQuery(rawTopic)
      .toLowerCase()
      .split(/[\s,，/｜|&]+/)
      .filter((t) => t.length >= 3),
  ].map((t) => t.toLowerCase());

  if (tokens.length === 0) return true;

  const catalogCorpus = rows
    .map((r) => `${r.title} ${r.abbr ?? ""}`.toLowerCase())
    .join(" ");

  return !tokens.some(
    (token) =>
      !ENGLISH_STOP_WORDS.has(token) &&
      !CJK_STOP_TERMS.has(token) &&
      catalogCorpus.includes(token),
  );
}

/**
 * Localizes backend venue verification evidence badges so EN UI never leaks Chinese labels.
 */
export function localizeRecommendEvidence(
  evidence: string,
  locale: Locale,
): string {
  if (locale !== "en-US") return evidence;
  const trimmed = evidence.trim();
  if (trimmed === "内置目录") return "Built-in catalog";
  if (trimmed === "待核验") return "Pending check";
  return trimmed;
}

/**
 * Localizes the unmodified starter direction preset in English UI without mutating SQLite.
 */
export function localizeStarterDirection(
  entry: Pick<Direction, "slug" | "name" | "rubricPrompt" | "keywords"> &
    Partial<Pick<Direction, "weight" | "exclude" | "color">>,
  locale: Locale,
): {
  name: string;
  rubricPrompt: string;
  keywords: string[];
  isLocalizedStarter: boolean;
} {
  const preset = starterDirections.directions.find((d) => d.slug === "reproducible-research");
  if (
    locale === "en-US" && preset &&
    entry.slug === preset.slug && entry.name === preset.name &&
    entry.rubricPrompt === preset.rubricPrompt &&
    entry.keywords.length === preset.keywords.length &&
    entry.keywords.every((word, index) => word === preset.keywords[index]) &&
    !entry.exclude?.length &&
    (entry.color === undefined || entry.color === preset.color) &&
    (entry.weight === undefined || entry.weight === preset.weight)
  ) {
    return {
      name: "Reproducible Research",
      rubricPrompt:
        "Evaluate whether the title and abstract provide explicit evidence of reproducibility or independent replication.",
      keywords: ["reproducibility", "replication study"],
      isLocalizedStarter: true,
    };
  }
  return {
    name: entry.name,
    rubricPrompt: entry.rubricPrompt,
    keywords: entry.keywords,
    isLocalizedStarter: false,
  };
}

/**
 * Prioritizes papers that include a direct open-access HTTPS PDF URL
 * so new users reach readable full text on the first try.
 */
export function sortFirstPaperCandidates<
  T extends { openAccessPdfUrl?: string },
>(items: ReadonlyArray<T>): T[] {
  const hasHttpsPdf = (item: T) =>
    Boolean(item.openAccessPdfUrl && /^https:\/\//i.test(item.openAccessPdfUrl));
  return [...items].sort((a, b) => Number(hasHttpsPdf(b)) - Number(hasHttpsPdf(a)));
}
