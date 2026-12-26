import { resolvePaper } from "../papers/identity";
import { researchContext } from "../ai/research-context";
import {
  cleanAcademicTitle,
  cleanAcademicAbstract,
} from "@/shared/abstract-structure";
import { truncateAtBoundary } from "@/shared/text-boundaries";
import { createHash } from "node:crypto";
import { between, eq } from "drizzle-orm";
import { z } from "zod";
import { paper as paperSchema, id } from "@/shared";
import { serendipityPaper } from "@/shared/v6";
import { shanghaiDay, type Repository } from "../db";
import { dailySerendipity, papers, v3Cache } from "../db/schema";
import { resolveAiConfig } from "../ai/provider";
import { createFeedFetcher } from "./fetch";
import { getOpenAlexApiKey, getOpenAlexMailto } from "../connectors/openalex";
import { SERENDIPITY_FALLBACK_CATALOG } from "./serendipity-catalog";
import {
  SERENDIPITY_DISCIPLINES,
  assessOriginality,
  classifyPaperOriginalityGate,
  merit,
  type SerendipityDiscipline,
} from "./serendipity-originality";
import {
  rankWithModel,
  readingSchema,
  type Reading,
} from "./serendipity-ranking";

import {
  computeUniqueKey,
  extractArxivId,
  normalizeDoi,
  normalizeTitle,
} from "../connectors/dedupe";

export { SERENDIPITY_FALLBACK_CATALOG };
export {
  SERENDIPITY_DISCIPLINES,
  classifyPaperOriginalityGate,
  isExcludedCrossDomainPaper,
  matchesSerendipityDiscipline,
  type SerendipityDiscipline,
} from "./serendipity-originality";

export type SerendipityCandidate = {
  title: string;
  authors: string[];
  venue: string;
  year: number | null;
  publicationDate?: string;
  externalUrl: string;
  doi: string | null;
  abstract: string;
  discipline: string;
  scores: Reading["scores"];
  reasons: Reading["reasons"];
};

const SERENDIPITY_TIMEOUT_MS = 8000;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function cleanText(value: unknown, max = 4000) {
  if (typeof value !== "string") return "";
  return truncateAtBoundary(cleanAcademicTitle(value), max, false);
}

export function cleanSerendipityAbstract(value: unknown) {
  if (typeof value !== "string") return "";
  return truncateAtBoundary(cleanAcademicAbstract(value), 4000, false);
}

function validHttp(value: unknown) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:"
      ? trimmed
      : null;
  } catch {
    return null;
  }
}

function validYear(value: unknown): number | null {
  const number =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d{4}$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isInteger(number) && number >= 1000 && number <= 9999
    ? number
    : null;
}

function reconstructOpenAlexAbstract(index: unknown) {
  const record = asRecord(index);
  if (!record) return "";
  const positions: Array<[number, string]> = [];
  for (const [word, rawPositions] of Object.entries(record)) {
    if (!Array.isArray(rawPositions)) continue;
    for (const position of rawPositions) {
      if (typeof position === "number" && Number.isFinite(position))
        positions.push([position, word]);
    }
  }
  return positions
    .sort((a, b) => a[0] - b[0])
    .map((entry) => entry[1])
    .join(" ");
}

function firstString(value: unknown) {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return "";
}

function normalizeCandidate(input: {
  title: string;
  authors: string[];
  venue: string;
  year: number | null;
  publicationDate?: string;
  externalUrl: string | null;
  doi: string | null;
  abstract: string;
  topics?: string[];
}): SerendipityCandidate | null {
  const title = cleanText(input.title, 600);
  if (!title) return null;
  const fullAbstract = cleanAcademicAbstract(input.abstract);
  const abstract = truncateAtBoundary(fullAbstract, 4000, false);
  if (
    abstract !== fullAbstract &&
    classifyPaperOriginalityGate({ title, abstract: fullAbstract }).rejected
  )
    return null;
  const venue = cleanText(input.venue, 200);
  const assessment = assessOriginality({
    title,
    abstract,
    venue,
    topics: input.topics,
  });
  if (!assessment) return null;
  const doi = normalizeDoi(input.doi) ?? null;
  const externalUrl =
    validHttp(input.externalUrl) ?? (doi ? `https://doi.org/${doi}` : null);
  if (!externalUrl) return null;
  const authors = input.authors
    .map((author) => cleanText(author, 120))
    .filter(Boolean)
    .slice(0, 20);
  return {
    title,
    authors,
    venue,
    year: validYear(input.year),
    publicationDate: input.publicationDate,
    externalUrl,
    doi,
    abstract,
    ...assessment,
  };
}

function names(items: unknown, key: string) {
  return Array.isArray(items)
    ? items.map((item) => firstString(asRecord(item)?.[key])).filter(Boolean)
    : [];
}

// The original parser API takes a query field. It may break ties but must
// never determine a paper's label.
function preferDiscipline(parsed: SerendipityCandidate[], query?: string) {
  return parsed.sort(
    (a, b) =>
      merit(b.scores) - merit(a.scores) ||
      Number(b.discipline === query) - Number(a.discipline === query),
  );
}

export function parseOpenAlexSerendipity(
  payload: unknown,
  queryDiscipline?: string,
): SerendipityCandidate[] {
  const results = asRecord(payload)?.results;
  if (!Array.isArray(results)) return [];
  const parsed: SerendipityCandidate[] = [];
  for (const raw of results) {
    const work = asRecord(raw);
    if (!work || work.is_retracted || (work.type && work.type !== "article"))
      continue;
    const location = asRecord(work.primary_location);
    const source = asRecord(location?.source);
    const hostVenue = asRecord(work.host_venue);
    const authorships = Array.isArray(work.authorships)
      ? work.authorships
          .map((entry) => {
            const authorship = asRecord(entry);
            const author = asRecord(authorship?.author);
            return typeof author?.display_name === "string"
              ? author.display_name
              : "";
          })
          .filter(Boolean)
      : [];
    const candidate = normalizeCandidate({
      title:
        typeof work.display_name === "string"
          ? work.display_name
          : typeof work.title === "string"
            ? work.title
            : "",
      authors: authorships,
      venue:
        typeof source?.display_name === "string"
          ? source.display_name
          : typeof hostVenue?.display_name === "string"
            ? hostVenue.display_name
            : "",
      year: validYear(work.publication_year),
      publicationDate:
        typeof work.publication_date === "string"
          ? work.publication_date
          : undefined,
      externalUrl:
        validHttp(location?.landing_page_url) ??
        validHttp(work.doi) ??
        validHttp(work.id),
      doi: typeof work.doi === "string" ? work.doi : null,
      abstract: reconstructOpenAlexAbstract(work.abstract_inverted_index),
      topics: [
        ...names(work.concepts, "display_name"),
        ...names(work.topics, "display_name"),
        firstString(asRecord(work.primary_topic)?.display_name),
      ],
    });
    if (candidate) parsed.push(candidate);
  }
  return preferDiscipline(parsed, queryDiscipline);
}

export function parseCrossrefSerendipity(
  payload: unknown,
  queryDiscipline?: string,
): SerendipityCandidate[] {
  const items = asRecord(asRecord(payload)?.message)?.items;
  if (!Array.isArray(items)) return [];
  const parsed: SerendipityCandidate[] = [];
  for (const raw of items) {
    const item = asRecord(raw);
    if (
      !item ||
      (item.type &&
        !["journal-article", "proceedings-article"].includes(
          firstString(item.type),
        ))
    )
      continue;
    const authors = Array.isArray(item.author)
      ? item.author
          .map((entry) => {
            const author = asRecord(entry);
            if (!author) return "";
            return [author.given, author.family]
              .filter((part): part is string => typeof part === "string")
              .join(" ");
          })
          .filter(Boolean)
      : [];
    const issued = asRecord(item.issued);
    const dateParts = issued?.["date-parts"];
    const parts =
      Array.isArray(dateParts) && Array.isArray(dateParts[0])
        ? dateParts[0]
        : [];
    const candidate = normalizeCandidate({
      title: firstString(item.title),
      authors,
      venue:
        firstString(item["container-title"]) ||
        (typeof item.publisher === "string" ? item.publisher : ""),
      year: validYear(parts[0]),
      publicationDate:
        parts.length === 3 && parts.every(Number.isInteger)
          ? parts.map((part) => String(part).padStart(2, "0")).join("-")
          : undefined,
      externalUrl: validHttp(item.URL),
      doi: typeof item.DOI === "string" ? item.DOI : null,
      abstract: firstString(item.abstract),
    });
    if (candidate) parsed.push(candidate);
  }
  return preferDiscipline(parsed, queryDiscipline);
}

function parseArxivEntries(xml: string) {
  if (!xml || xml.length > 2_000_000) return [];
  const entries = [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].map(
    (match) => match[1] ?? "",
  );
  const candidates: SerendipityCandidate[] = [];
  for (const entry of entries) {
    const tag = (name: string) => {
      const match = new RegExp(
        `<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`,
        "i",
      ).exec(entry);
      if (name === "summary") return match?.[1] ?? "";
      return match?.[1] ? cleanText(match[1]) : "";
    };
    const title = tag("title");
    if (!title) continue;
    const authors = [
      ...entry.matchAll(
        /<author\b[^>]*>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi,
      ),
    ].map((match) => cleanText(match[1]));
    const published = tag("published");
    const year = validYear(published.slice(0, 4));
    const idValue = tag("id");
    const doiValue = tag("arxiv:doi");
    const abstract = tag("summary");
    const candidate = normalizeCandidate({
      title,
      authors,
      venue: "arXiv",
      year,
      publicationDate: published.slice(0, 10),
      externalUrl: validHttp(idValue),
      doi: doiValue || null,
      abstract,
    });
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

function parseSemanticScholar(payload: unknown) {
  const data = asRecord(payload)?.data;
  if (!Array.isArray(data)) return [];
  return data.flatMap((raw) => {
    const paper = asRecord(raw);
    if (
      !paper ||
      (Array.isArray(paper.publicationTypes) &&
        paper.publicationTypes.includes("Review"))
    )
      return [];
    const candidate = normalizeCandidate({
      title: firstString(paper.title),
      authors: names(paper.authors, "name"),
      venue: firstString(paper.venue),
      year: validYear(paper.year),
      publicationDate: firstString(paper.publicationDate) || undefined,
      externalUrl: validHttp(paper.url),
      doi: firstString(asRecord(paper.externalIds)?.DOI),
      abstract: firstString(paper.abstract),
    });
    return candidate ? [candidate] : [];
  });
}

// Rotate which index covers each field. One bounded request per index, in parallel.
async function fetchLiveCandidates(
  disciplines: SerendipityDiscipline[],
  day: string,
  seed: number,
) {
  const cutoff = new Date(day + "T00:00:00Z");
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 18);
  const since = cutoff.toISOString().slice(0, 10);
  const queries = disciplines.map(
    ({ queries }) => queries[seed % queries.length],
  );
  const fetcher = createFeedFetcher();
  const signal = AbortSignal.timeout(SERENDIPITY_TIMEOUT_MS);
  async function search(
    base: string,
    params: Record<string, string>,
    parse: (payload: string) => SerendipityCandidate[],
  ) {
    const url = new URL(base);
    url.search = new URLSearchParams(params).toString();
    const text = await fetcher.text(
      url.toString(),
      {
        "User-Agent": "FolioSerendipity/7.0",
        Accept:
          url.hostname === "export.arxiv.org"
            ? "application/atom+xml"
            : "application/json",
      },
      signal,
    );
    return parse(text);
  }
  try {
    const openAlexKey = getOpenAlexApiKey();
    const results = await Promise.allSettled([
      search(
        "https://api.openalex.org/works",
        {
          search: queries[0],
          filter: `from_publication_date:${since},to_publication_date:${day},type:article,has_abstract:true,is_retracted:false`,
          "per-page": "20",
          ...(getOpenAlexMailto() ? { mailto: getOpenAlexMailto() } : {}),
          ...(openAlexKey ? { api_key: openAlexKey } : {}),
        },
        (text) => parseOpenAlexSerendipity(JSON.parse(text)),
      ),
      search(
        "https://api.crossref.org/works",
        {
          "query.bibliographic": queries[1],
          filter: `from-pub-date:${since},until-pub-date:${day},type:journal-article,has-abstract:true`,
          rows: "20",
        },
        (text) => parseCrossrefSerendipity(JSON.parse(text)),
      ),
      search(
        "https://export.arxiv.org/api/query",
        {
          search_query: `all:"${queries[2]}" AND submittedDate:[${since.replaceAll("-", "")}0000 TO ${day.replaceAll("-", "")}2359]`,
          max_results: "15",
          sortBy: "relevance",
        },
        parseArxivEntries,
      ),
      search(
        "https://api.semanticscholar.org/graph/v1/paper/search",
        {
          query: queries[3],
          limit: "15",
          publicationDateOrYear: since + ":" + day,
          fields:
            "title,abstract,authors,year,venue,publicationDate,url,externalIds,publicationTypes",
        },
        (text) => parseSemanticScholar(JSON.parse(text)),
      ),
    ]);
    return results
      .flatMap((result) => (result.status === "fulfilled" ? result.value : []))
      .filter((candidate) =>
        candidate.publicationDate
          ? candidate.publicationDate >= since &&
            candidate.publicationDate <= day
          : candidate.year !== null &&
            candidate.year >= cutoff.getUTCFullYear() &&
            candidate.year <= Number(day.slice(0, 4)),
      );
  } finally {
    fetcher.close();
  }
}

function dayHash(day: string) {
  return createHash("sha256").update(day).digest().readUInt32BE(0);
}

export function serendipityDisciplineForDay(day: string, historyCount = 0) {
  const index = (dayHash(day) + historyCount) % SERENDIPITY_DISCIPLINES.length;
  return SERENDIPITY_DISCIPLINES[index]!;
}

function excludedPaperKeys(
  shown: readonly { title: string; doi: string | null }[],
  library: readonly { title: string; doi: string | null }[],
) {
  const titles = new Set<string>();
  const dois = new Set<string>();
  for (const row of [...shown, ...library]) {
    const title = normalizeTitle(row.title);
    if (title) titles.add(title);
    const doi = normalizeDoi(row.doi);
    if (doi) dois.add(doi);
  }
  return { titles, dois };
}

function isExcludedCandidate(
  candidate: Pick<SerendipityCandidate, "title" | "doi">,
  excluded: { titles: Set<string>; dois: Set<string> },
) {
  const title = normalizeTitle(candidate.title);
  if (title && excluded.titles.has(title)) return true;
  const doi = normalizeDoi(candidate.doi);
  return Boolean(doi && excluded.dois.has(doi));
}

function orderedDisciplines(start: SerendipityDiscipline) {
  const startIndex = SERENDIPITY_DISCIPLINES.indexOf(start);
  return [
    ...SERENDIPITY_DISCIPLINES.slice(startIndex),
    ...SERENDIPITY_DISCIPLINES.slice(0, startIndex),
  ];
}

const historyKey = (day: string) => "serendipity:v2:" + day;
const identity = z.object({ title: z.string(), doi: z.string().nullable() });
const historySchema = z.object({
  previous: z.array(identity),
  current: identity,
  reading: readingSchema,
});
function history(repo: Repository, day: string) {
  const cached = repo.db
    .select()
    .from(v3Cache)
    .where(eq(v3Cache.key, historyKey(day)))
    .get();
  return historySchema.safeParse(cached?.value).data;
}

export async function pickSerendipityCandidate(repo: Repository, day: string) {
  const since = new Date(Date.parse(day) - 29 * 86400000)
    .toISOString()
    .slice(0, 10);
  const shown = repo.db
    .select({ title: dailySerendipity.title, doi: dailySerendipity.doi })
    .from(dailySerendipity)
    .where(between(dailySerendipity.day, since, day))
    .all();
  const swapped = repo.db
    .select()
    .from(v3Cache)
    .where(between(v3Cache.key, historyKey(since), historyKey(day)))
    .all()
    .flatMap((row) => historySchema.safeParse(row.value).data?.previous ?? []);
  const library = repo.db
    .select({ title: papers.title, doi: papers.doi })
    .from(papers)
    .all();
  const excluded = excludedPaperKeys([...shown, ...swapped], library);
  const context = researchContext(repo);
  const focus = context.directions[0]?.name || context.research_profile?.details.researchLines?.[0];
  const exclusions = [
    ...(context.research_profile?.details.exclusions ?? []),
    ...context.directions.flatMap(direction => direction.exclude),
  ].map(term => term.trim().toLowerCase()).filter(Boolean);
  function excludedByProfile(paper: { title: string; abstract?: string | null }) {
    const text = (paper.title + " " + (paper.abstract ?? "")).toLowerCase();
    return exclusions.some(term => text.includes(term));
  }
  const count = shown.length + swapped.length;
  const disciplines = orderedDisciplines(
    serendipityDisciplineForDay(day, count),
  );
  if (
    process.env.FOLIO_DISABLE_LLM !== "1" &&
    resolveAiConfig({ role: "scorer" }).apiKey
  ) {
    const live = await fetchLiveCandidates(
      disciplines,
      day,
      dayHash(day) + count,
    );
    const shortlist: SerendipityCandidate[] = [];
    for (const paper of live.sort(
      (a, b) => merit(b.scores) - merit(a.scores),
    )) {
      if (
        excludedByProfile(paper) ||
        isExcludedCandidate(paper, excluded) ||
        isExcludedCandidate(paper, excludedPaperKeys(shortlist, []))
      )
        continue;
      shortlist.push(paper);
      if (shortlist.length === 6) break;
    }
    const pick = await rankWithModel(shortlist, context);
    if (pick) return pick;
  }
  for (const field of disciplines) {
    for (const paper of SERENDIPITY_FALLBACK_CATALOG) {
      if (
        paper.discipline !== field.name ||
        excludedByProfile(paper) ||
        isExcludedCandidate(paper, excluded)
      )
        continue;
      const assessment = assessOriginality(paper);
      if (assessment?.discipline !== field.name) continue;
      const reading = readingSchema.parse({
        ...paper, ...assessment,
        transferIdea: focus
          ? "围绕「" + truncateAtBoundary(focus, 28, false) + "」，" + paper.transferIdea
          : paper.transferIdea,
      });
      return { ...paper, ...assessment, reading };
    }
  }
  return null;
}

export function serendipityPaperFromRow(
  row: typeof dailySerendipity.$inferSelect,
) {
  return serendipityPaper.parse({
    ...row,
    title: cleanAcademicTitle(row.title),
    abstract: cleanSerendipityAbstract(row.abstract),
  });
}

async function createSerendipityPaper(
  repo: Repository,
  day: string,
  now: number,
  previous?: typeof dailySerendipity.$inferSelect,
) {
  const started = Date.now();
  const candidate = await pickSerendipityCandidate(repo, day);
  if (!candidate) return readDaily(repo, day);
  const { reading } = candidate;
  const createdAt = new Date(now).toISOString();
  const row = {
    day,
    title: candidate.title,
    authors: candidate.authors,
    venue: candidate.venue,
    year: candidate.year,
    discipline: candidate.discipline,
    externalUrl: candidate.externalUrl,
    doi: candidate.doi,
    abstract: candidate.abstract,
    whyReadZh: reading.breakthroughMechanism,
    crossDomainInsightZh: reading.transferIdea,
    sharpTakeZh: reading.whyNotSurvey,
    savedPaperId: null,
    createdAt,
  };
  return repo.db.transaction(
    (tx) => {
      const latest = readDaily(repo, day);
      if (
        shanghaiDay(now + Math.max(0, Date.now() - started)) !== day ||
        JSON.stringify(latest) !== JSON.stringify(previous)
      )
        return latest;
      const previousPicks = history(repo, day)?.previous ?? [];
      if (latest) previousPicks.push(identity.parse(latest));
      const value = {
        current: identity.parse(row),
        previous: previousPicks,
        reading,
      };
      const expiresAt = new Date(Date.parse(day) + 30 * 86400000).toISOString();
      tx.insert(v3Cache)
        .values({ key: historyKey(day), value, expiresAt })
        .onConflictDoUpdate({ target: v3Cache.key, set: { value, expiresAt } })
        .run();
      if (latest)
        return tx
          .update(dailySerendipity)
          .set(row)
          .where(eq(dailySerendipity.day, day))
          .returning()
          .get();
      return (
        tx
          .insert(dailySerendipity)
          .values(row)
          .onConflictDoNothing()
          .returning()
          .get() ?? readDaily(repo, day)
      );
    },
    { behavior: "immediate" },
  );
}

function readDaily(repo: Repository, day: string) {
  return repo.db
    .select()
    .from(dailySerendipity)
    .where(eq(dailySerendipity.day, day))
    .get();
}

const generations = new WeakMap<
  Repository,
  Map<string, ReturnType<typeof createSerendipityPaper>>
>();

function generateDaily(
  repo: Repository,
  day: string,
  now: number,
  current?: typeof dailySerendipity.$inferSelect,
) {
  let flights = generations.get(repo);
  if (!flights) {
    flights = new Map();
    generations.set(repo, flights);
  }
  const existing = flights.get(day);
  if (existing) return existing;
  const byDay = flights;
  const flight = createSerendipityPaper(repo, day, now, current).finally(() =>
    byDay.delete(day),
  );
  flights.set(day, flight);
  return flight;
}

export const serendipityResponse = z.strictObject({
  day: z.iso.date(),
  paper: serendipityPaper.nullable(),
  cached: z.boolean().optional(),
  reading: readingSchema.optional(),
});
export const serendipityRefreshInput = z.strictObject({
  force: z.boolean().optional(),
});
export const serendipitySaveInput = z.strictObject({
  day: z.iso.date().optional(),
});
export const serendipitySaveResponse = z.strictObject({
  ok: z.literal(true),
  paperId: id,
  paper: paperSchema,
});

export type SerendipityResponse = z.infer<typeof serendipityResponse>;

function dailyResponse(
  repo: Repository,
  day: string,
  row: typeof dailySerendipity.$inferSelect | undefined,
  cached: boolean,
): SerendipityResponse {
  if (!row) return { day, paper: null };
  const entry = history(repo, day);
  const reading =
    entry?.current.title === row.title && entry.current.doi === row.doi
      ? entry.reading
      : undefined;
  return { day, paper: serendipityPaperFromRow(row), cached, reading };
}

async function selectToday(
  repo: Repository,
  day: string,
  now: number,
  force: boolean,
) {
  const existing = readDaily(repo, day);
  const valid = (row: typeof existing) =>
    row &&
    !classifyPaperOriginalityGate({
      ...row,
      title: cleanAcademicTitle(row.title),
      abstract: cleanAcademicAbstract(row.abstract),
    }).rejected &&
    !/^GPT-4 Technical Report$/i.test(row.title.trim());
  if (!force && valid(existing))
    return dailyResponse(repo, day, existing, true);
  const created = await generateDaily(repo, day, now, existing);
  return dailyResponse(
    repo,
    day,
    valid(created) ? created : undefined,
    created?.title === existing?.title,
  );
}

export async function getDailySerendipity(
  repo: Repository,
  options: { day?: string; now?: number } = {},
): Promise<SerendipityResponse> {
  const now = options.now ?? Date.now();
  const today = shanghaiDay(now);
  const day = options.day ?? today;
  if (day !== today)
    return dailyResponse(repo, day, readDaily(repo, day), true);
  return selectToday(repo, day, now, false);
}

export async function refreshDailySerendipity(
  repo: Repository,
  input: z.infer<typeof serendipityRefreshInput> = {},
  now = Date.now(),
): Promise<SerendipityResponse> {
  return selectToday(repo, shanghaiDay(now), now, input.force !== false);
}

export function saveSerendipityPaper(
  repo: Repository,
  input: z.infer<typeof serendipitySaveInput> = {},
  now = Date.now(),
) {
  const day = input.day ?? shanghaiDay(now);
  const row = repo.db
    .select()
    .from(dailySerendipity)
    .where(eq(dailySerendipity.day, day))
    .get();
  if (!row) return null;
  if (row.savedPaperId) {
    const existing = repo.db
      .select()
      .from(papers)
      .where(eq(papers.id, row.savedPaperId))
      .get();
    if (existing)
      return { ok: true as const, paperId: existing.id, paper: existing };
  }
  const uniqueKey = computeUniqueKey({ doi: row.doi, title: row.title });
  const metadata = {
    source: "serendipity",
    status: "unread",
    venue: row.venue,
    year: row.year,
    discipline: row.discipline,
    whyReadZh: row.whyReadZh,
    crossDomainInsightZh: row.crossDomainInsightZh,
    sharpTakeZh: row.sharpTakeZh,
  };
  const saved = repo.db.transaction((tx) => {
    const target = resolvePaper(tx, { ...row, uniqueKey, arxivId: extractArxivId(row.doi ?? row.externalUrl) });
    let paper = target.paper;
    if (!paper) {
      paper = tx
        .insert(papers)
        .values({
          uniqueKey: target.key,
          title: row.title,
          authors: row.authors,
          abstract: row.abstract || null,
          publishedAt: row.year ? `${row.year}-01-01` : null,
          doi: row.doi,
          arxivId: extractArxivId(row.doi ?? row.externalUrl) ?? null,
          externalUrl: row.externalUrl,
          oaPdfUrl: null,
          citationCount: null,
          readStatus: "unread",
          metadata,
        })
        .returning()
        .get();
    }
    tx.update(dailySerendipity)
      .set({ savedPaperId: paper.id })
      .where(eq(dailySerendipity.day, day))
      .run();
    return paper;
  });
  return { ok: true as const, paperId: saved.id, paper: saved };
}
