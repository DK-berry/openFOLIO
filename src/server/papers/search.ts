import { cleanAcademicTitle, cleanAcademicAbstract } from "@/shared/abstract-structure";
import { eq, or } from "drizzle-orm";
import { identifiers, incompatible, matchesWork } from "@/shared/identifiers";
import { arxivRelation, combineEvidence, openAlexEvidence, subjectOf } from "@/shared/publication-status";
import { copyVersion, copyVersions, oaLocations, pdfLocationKey } from "./oa-locations";
import { searchVenue, sharesIssn, sourceIssns, venueText } from "./search-venue";
import { exactTitle, findWork, identityFields, resolvePaper, strong } from "./identity";
import { offerChanges } from "./review";
import { radarEvidence } from "./radar-evidence";
import { z } from "zod";
import {
  paperSearchAddInput,
  paperSearchCandidate,
  paperSearchPublication,
  type PaperSearchAddInput,
  type PaperSearchCandidate,
} from "@/components/library/paper-search-contract";
import { coarseFilter, isFrontMatter } from "@/server/ai/scorer";
import { parseCrossrefWork } from "@/server/connectors/crossref";
import {
  computeUniqueKey,
  distinctKey,
  extractArxivId,
  normalizeArxivId,
  normalizeDoi,
  normalizeTitle,
} from "@/server/connectors/dedupe";
import {
  getOpenAlexUserAgent,
  parseOpenAlexRetryAfterMs,
  reconstructAbstract,
} from "@/server/connectors/openalex";
import {
  parseSemanticScholarBulk,
  SEMANTIC_SCHOLAR_FIELDS,
  SEMANTIC_SCHOLAR_VENUE_ALIASES,
} from "@/server/connectors/semantic-scholar";
import { abortable, type NormalizedPaperCandidate } from "@/server/connectors/types";
import type { Repository } from "@/server/db";
import { onStop } from "@/server/lifecycle";
import { paperCollectionItems, papers, radarItems } from "@/server/db/schema";
import { createFeedFetcher, FeedHttpError } from "@/server/news/fetch";
import { httpUrl, year, type Venue } from "@/shared";

export const paperSearchQuery = z.strictObject({
  q: z.string().trim().min(1).max(512),
  venue: z.string().trim().max(256).optional(),
  year: z
    .string()
    .regex(/^\d{4}$/)
    .transform(Number)
    .pipe(year)
    .optional(),
  author: z.string().trim().max(256).optional(),
  limit: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.int().min(1).max(25))
    .default(12),
});

type Query = z.output<typeof paperSearchQuery>;
type Source = "OpenAlex" | "Crossref" | "Semantic Scholar" | "arXiv";
type Candidate = Omit<
  PaperSearchCandidate,
  | "uniqueKey"
  | "inLibrary"
  | "existingPaperId"
  | "inRadar"
  | "existingRadarId"
  | "matchedDirectionIds"
>;
function doiOf(value?: string | null) {
  return paperSearchAddInput.shape.doi.safeParse(value ?? undefined).success
    ? normalizeDoi(value)
    : undefined;
}

function arxivOf(value?: string | null) {
  const id = extractArxivId(value) ?? normalizeArxivId(value);
  return id && /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})$/i.test(id)
    ? id
    : undefined;
}

function searchableTitle(title: string) {
  return normalizeTitle(cleanAcademicTitle(title));
}

function lookup<T extends { id: string; uniqueKey: string; title: string; doi: string | null; arxivId: string | null; externalUrl: string | null }>(rows: T[], radar = false) {
  const index = new Map<string, T[]>();
  function keys(row: Candidate | T) {
    const { doi, arxivId } = identifiers(row);
    return [doi, arxivId, exactTitle(row.title)].filter(Boolean) as string[];
  }
  for (const row of rows) for (const key of keys(row)) {
    const bucket = index.get(key);
    if (bucket) bucket.push(row);
    else index.set(key, [row]);
  }
  return (row: Candidate, draft: ReturnType<typeof resultMetadata>) =>
    findWork([...new Set(keys(row).flatMap(key => index.get(key) ?? []))], draft, radar);
}

function upstreamRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function plain(value: unknown): string | undefined {
  return typeof value === "string" ? cleanAcademicTitle(value) || undefined : undefined;
}

function link(value: unknown) {
  const url = httpUrl.safeParse(value).data;
  if (!url) return;
  const parsed = new URL(url);
  if (!parsed.username && !parsed.password) return url;
}

function asCandidate(row: NormalizedPaperCandidate): Candidate {
  const { doi, arxivId } = identifiers(row);
  return {
    title: row.title,
    evidence: row.evidence,
    authors: row.authors,
    abstract: row.abstract,
    doi,
    arxivId,
    venueName: row.venueFullName ?? row.venueAbbr,
    year: row.year,
    url: link(row.externalUrl),
    openAccessPdfUrl: link(row.oaPdfUrl),
    citationCount: row.citationCount,
  };
}

function parseOpenAlex(value: unknown): Candidate | undefined {
  const row = upstreamRecord(value);
  const title = plain(row.title ?? row.display_name);
  if (!title) return;
  const primary = upstreamRecord(row.primary_location);
  const source = upstreamRecord(primary.source);
  const bestOa = upstreamRecord(row.best_oa_location);
  const openAccess = upstreamRecord(row.open_access);
  const rawDoi = row.doi ?? upstreamRecord(row.ids).doi;
  const doi = doiOf(typeof rawDoi === "string" ? rawDoi : undefined);
  const arxivId =
    arxivOf(doi) ??
    arxivOf(link(primary.landing_page_url)) ??
    arxivOf(link(bestOa.landing_page_url));
  const preferred = (bestOa.is_oa !== false ? link(bestOa.pdf_url) : undefined) ??
    (primary.is_oa === true ? link(primary.pdf_url) : undefined) ??
    (openAccess.is_oa === true && /\.pdf(?:$|[?#])/i.test(String(openAccess.oa_url))
      ? link(openAccess.oa_url) : undefined);
  const candidates = items(row.locations).map(upstreamRecord)
    .filter((location) => location.is_oa === true && location.pdf_url)
    .map(({ version, pdf_url }) => ({ doi, url: pdf_url, version, rank: copyVersions.findIndex(v => v === version) }))
    .sort((a, b) => (a.rank < 0 ? 3 : a.rank) - (b.rank < 0 ? 3 : b.rank));
  const openAccessPdfUrl = preferred ?? oaLocations(doi, undefined, candidates)[0]?.url;
  const alternatives = oaLocations(doi, openAccessPdfUrl, candidates);
  const version = openAccessPdfUrl && copyVersion([bestOa, primary, ...items(row.locations).map(upstreamRecord)]
    .find(l => l.is_oa !== false && l.version && typeof l.pdf_url === "string" &&
      pdfLocationKey(l.pdf_url) === pdfLocationKey(openAccessPdfUrl))?.version);
  return {
    title,
    evidence: doi ? openAlexEvidence(row, doi, new Date().toISOString()) : undefined,
    authors: items(row.authorships).flatMap((entry) => {
      const name = plain(
        upstreamRecord(upstreamRecord(entry).author).display_name,
      );
      return name ? [name] : [];
    }),
    abstract:
      reconstructAbstract(row.abstract_inverted_index) ?? plain(row.abstract),
    doi,
    arxivId,
    venueName: plain(source.display_name),
    venueIssns: sourceIssns(source.issn, source.issn_l),
    year: year.safeParse(row.publication_year).data,
    url: link(primary.landing_page_url) ?? link(row.doi) ?? link(row.id),
    openAccessPdfUrl,
    ...(version && { openAccessPdfVersion: version }),
    ...(alternatives.length && { openAccessPdfAlternatives: alternatives }),
    citationCount: z.int().nonnegative().safeParse(row.cited_by_count).data,
  };
}

// An automatic result needs an actual PDF link for the entry, not a
// directory, an unrelated link or a URL inferred from an arbitrary Atom id.
function hasArxivPdf(entry: string, id: string) {
  return [...entry.matchAll(/<link\b[^>]*?\shref=["']([^"']+)["']/gi)].some(([, href]) =>
    /^https?:\/\/(?:www\.)?arxiv\.org\/pdf\/[^?#\s]+[^/?#\s]$/i.test(href!) && arxivOf(href) === id);
}

function parseArxiv(xml: string, fallback = false): Candidate[] {
  if (fallback) {
    const atom = xml.trim().replace(/^<\?xml\s[^>]*\?>\s*/i, "");
    if (!/^<feed(?:\s[^>]*)?(?:\/>|>[\s\S]*<\/feed>)$/i.test(atom) ||
        /<id\b[^>]*>[^<]*\/api\/errors[#/]/i.test(atom))
      throw new Error("Invalid arXiv response");
  }
  return [...xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)].flatMap(
    ([, entry]) => {
      const title = plain(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(entry!)?.[1]);
      const arxivId = arxivOf(plain(/<id>([^<]+)<\/id>/i.exec(entry!)?.[1]));
      if (!title || !arxivId) return [];
      if (fallback && (isFrontMatter(title) || !hasArxivPdf(entry!, arxivId))) return [];
      const journalDoi = doiOf(plain(/<arxiv:doi[^>]*>([^<]+)<\/arxiv:doi>/i.exec(entry!)?.[1]));
      const journal = plain(
        /<arxiv:journal_ref[^>]*>([\s\S]*?)<\/arxiv:journal_ref>/i.exec(
          entry!,
        )?.[1],
      );
      return [
        {
          title,
          authors: [
            ...entry!.matchAll(/<name[^>]*>([\s\S]*?)<\/name>/gi),
          ].flatMap(([, name]) => {
            const text = plain(name);
            return text ? [text] : [];
          }),
          abstract: plain(
            /<summary[^>]*>([\s\S]*?)<\/summary>/i.exec(entry!)?.[1],
          ),
          evidence: journalDoi ? [arxivRelation(arxivId, journalDoi)] : undefined,
          arxivId,
          venueName: fallback ? "arXiv" : journal ?? "arXiv",
          ...(fallback && { openAccessPdfVersion: "submittedVersion" as const }),
          year: year.safeParse(
            Number(/<published[^>]*>(\d{4})-/i.exec(entry!)?.[1]),
          ).data,
          url: `https://arxiv.org/abs/${arxivId}`,
          openAccessPdfUrl: `https://arxiv.org/pdf/${arxivId}.pdf`,
        },
      ];
    },
  );
}

const venueAliases = {
  ...SEMANTIC_SCHOLAR_VENUE_ALIASES,
  ESWA: "Expert Systems with Applications",
};

function displayVenue(value?: string) {
  if (!value) return;
  if (/^(?:neural information processing systems|advances in neural information processing systems|neurips|nips)$/i.test(value))
    return "NeurIPS";
  const alias = Object.entries(venueAliases).find(([abbr, full]) =>
    venueText(value) === venueText(abbr) || venueText(value) === venueText(full),
  );
  if (alias) return alias[1];
  if (value !== value.toLowerCase()) return value;
  return value.replace(/\b[a-z][a-z'-]*/g, (word, offset) =>
    offset && /^(?:a|an|and|for|in|of|on|the|to|with)$/.test(word)
      ? word : word[0]!.toUpperCase() + word.slice(1));
}

function venueVariants(value: string) {
  const name = venueText(value);
  const aliases = Object.entries(venueAliases).find(
    ([abbr, full]) => name === venueText(abbr) || name === venueText(full),
  );
  return aliases ? aliases.map(venueText) : [name];
}

function venueMatch(actual?: string, expected?: string) {
  if (!actual || !expected) return 0;
  const left = venueVariants(actual);
  const right = venueVariants(expected);
  if (left.some((name) => name && right.includes(name))) return 2;
  if (
    left.some(
      (name) =>
        name &&
        right.some(
          (other) =>
            other &&
            (` ${name} `.includes(` ${other} `) ||
              ` ${other} `.includes(` ${name} `)),
        ),
    )
  )
    return 1;
  return 0;
}

function localVenue(row: Candidate, venues: Venue[], radarId?: string | null) {
  const ids = row.venueIssns;
  if (ids) {
    // [] records a disagreement between sources. Never fall back to the
    // local name or a radar association after such a disagreement.
    if (!ids.length) return;
    const matching = venues.filter(v => v.enabled && sharesIssn(ids, sourceIssns(v.connectorConfig?.issn)));
    const [v] = matching;
    if (!v || matching.length !== 1) return;
    const scope = searchVenue(sourceIssns(v.connectorConfig?.issn)[0]!, venues);
    if (!scope?.accepts(row.venueName, ids)) return;
    if (row.venueName && ![v.fullName, v.abbr].some(name => venueMatch(row.venueName, name) === 2))
      return;
    return v;
  }
  if (!row.venueName) return venues.find(v => v.id === radarId);
  const scope = searchVenue(row.venueName, venues);
  if (!scope) return;
  return findVenue(row.venueName, venues.filter(v =>
    !sourceIssns(v.connectorConfig?.issn).length && scope.accepts(v.fullName)));
}

function findVenue(name: string | undefined, venues: Venue[]) {
  const ranked = venues
    .filter((venue) => venue.enabled)
    .map((venue) => ({
      venue,
      score: Math.max(
        venueMatch(name, venue.abbr),
        venueMatch(name, venue.fullName),
      ),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.score !== ranked[1]?.score ? ranked[0]?.venue : undefined;
}

function titleMatch(title: string, query: string) {
  const a = normalizeTitle(title);
  if (!query) return 0;
  if (a === query) return 100;
  if (a.includes(query)) return 75 + (20 * query.length) / a.length;
  const words = new Set(a.split(" "));
  return (
    (70 * query.split(" ").filter((word) => words.has(word)).length) /
    query.split(" ").length
  );
}

const bilingualTerms = [
  ["生物医学","biomedicine"], ["气候建模","climate modeling"], ["宏观经济","macroeconomics"],
  ["材料科学","materials science"], ["数理统计","mathematical statistics"], ["量子物理","quantum physics"],
  ["信息检索", "資訊檢索", "information retrieval"],
  ["机器学习", "機器學習", "machine learning"],
  ["可复现性", "可重现性", "reproducibility"],
  ["图神经网络", "圖神經網路", "graph neural network", "gnn"],
  ["大模型", "大语言模型", "大型语言模型", "大語言模型", "large language model", "llm", "llms"],
];
// Keep broad single words scoped to exact queries. Substituting 学习
// inside a longer expression would change its meaning.
const scopedTerms = [
  ...bilingualTerms,
  ["学习", "學習", "learning"],
  ["市场", "市場", "market"],
];

function scopedTopic(query: string) {
  if (!/\p{Script=Han}/u.test(query)) return;
  const group = scopedTerms.find(words => words.includes(query));
  const english = group?.find(word => !/\p{Script=Han}/u.test(word));
  return group && english ? { group, english } : undefined;
}

const searchStopWords = new Set(["a", "an", "and", "are", "for", "in", "of", "on", "the", "to", "using", "with", "query"]);
const hanWords = new Intl.Segmenter("zh", { granularity: "word" });
const han = /\p{Script=Han}/u;

function topicTerms(input: string) {
  let text = normalizeTitle(input);
  const groups: string[][] = [];
  for (const aliases of bilingualTerms) {
    for (const term of [...aliases].sort((a, b) => b.length - a.length)) {
      if (!mentions(text, term)) continue;
      if (!groups.includes(aliases)) groups.push(aliases);
      text = text.replaceAll(term, " ");
    }
  }
  for (const { segment, isWordLike } of hanWords.segment(text)) {
    if (isWordLike && !searchStopWords.has(segment) && segment.length >= 2 &&
        !groups.some(([first]) => first === segment))
      groups.push([segment]);
  }
  return groups;
}

function mentions(text: string, term: string) {
  if (han.test(term)) return text.includes(term);
  const words = ` ${text} `;
  return words.includes(` ${term} `) || words.includes(` ${term}s `);
}

function topicMatch(row: Candidate, groups: string[][]) {
  const title = normalizeTitle(row.title);
  const abstract = normalizeTitle(row.abstract);
  let titleHits = 0;
  let hits = 0;
  for (const terms of groups) {
    if (terms.some((term) => mentions(title, term))) titleHits++;
    if (terms.some((term) => mentions(title, term) || mentions(abstract, term))) hits++;
  }
  const relevant = groups.length === 1 ? hits > 0 :
    hits >= Math.max(2, Math.ceil(groups.length / 2));
  return { relevant, complete: titleHits > 0 && hits === groups.length, score: 10 * hits + 15 * titleHits };
}

function rank(
  row: Candidate,
  query: Query,
  title: string,
  venue: string | undefined,
) {
  const name = normalizeTitle(query.author);
  const alternate = query.venue && scopedTopic(query.q)?.english;
  return (
    Math.max(titleMatch(row.title, title), alternate ? titleMatch(row.title, alternate) : 0) +
    (venue ? (venueMatch(row.venueName, venue) || -1) * 45 : 0) +
    (query.year ? (row.year === query.year ? 50 : row.year ? -45 : -15) : 0) +
    (name && row.authors.some((author) => normalizeTitle(author).includes(name))
      ? 35
      : 0)
  );
}

function searchEditionTitle(title: string) {
  // Only trailing sentence punctuation is optional. Preserve internal symbols.
  return exactTitle(title).replace(/[.!?。！？]+$/u, "").trim();
}

function mergeCandidates(rows: Candidate[], query: Query, venue?: string) {
  const groups: Candidate[][] = [];
  // Strong keys first. A row lacking identifiers can supplement exactly one
  // corroborated search result, never join two groups or decide library identity.
  for (const row of [...rows].sort((a,b) => Number(strong(b)) - Number(strong(a)))) {
    const matches = groups.filter(group => {
      if (group.some(other => incompatible(row, other))) return false;
      if (strong(row)) return group.some(other => matchesWork(row, other));
      return group.some(other => row.year && row.year === other.year && row.authors[0] &&
        row.authors[0] === other.authors[0] && searchEditionTitle(row.title) === searchEditionTitle(other.title) &&
        (!row.venueName || !other.venueName || venueMatch(row.venueName, other.venueName) === 2));
    });
    if (matches.length === 1) matches[0]!.push(row);
    else groups.push([row]);
  }
  const title = normalizeTitle(query.q);
  return groups
    .map((group) => {
      const [preferred, ...others] = group.sort(
        (a, b) => rank(b, query, title, venue) - rank(a, query, title, venue),
      );
      const merged = { ...preferred!, evidence: combineEvidence(...group.map(row => row.evidence)) };
      const sets = group.flatMap(row => row.venueIssns?.length ? [row.venueIssns] : []);
      if (sets.length) {
        const combined = sourceIssns(...sets);
        merged.venueIssns = combined.length <= 8 && sets.every(a => sets.every(b => sharesIssn(a, b)))
          ? combined : [];
      }
      for (const row of others) {
        if ((row.abstract?.length ?? 0) > (merged.abstract?.length ?? 0))
          merged.abstract = row.abstract;
        if (row.authors.length > merged.authors.length)
          merged.authors = row.authors;
        if (row.citationCount !== undefined)
          merged.citationCount = Math.max(
            merged.citationCount ?? 0,
            row.citationCount,
          );
        merged.year ??= row.year;
        if (
          !merged.venueName ||
          (merged.venueName === "arXiv" && !venueMatch(merged.venueName, venue))
        ) {
          merged.venueName = row.venueName ?? merged.venueName;
        }
        merged.doi ??= row.doi;
        merged.arxivId ??= row.arxivId;
        merged.url ??= row.url;
        if (!merged.openAccessPdfUrl && row.openAccessPdfUrl) {
          merged.openAccessPdfUrl = row.openAccessPdfUrl;
          merged.openAccessPdfVersion = row.openAccessPdfVersion;
        }
      }
      // A different source's first choice is also a fallback. Carry the
      // version with its own URL and never borrow a URL by title alone.
      const locations = oaLocations(merged.doi, merged.openAccessPdfUrl, [
        ...group.map(row => ({ doi: row.doi, url: row.openAccessPdfUrl, version: row.openAccessPdfVersion })),
        ...group.flatMap(row => row.openAccessPdfAlternatives ?? []),
      ]);
      if (locations.length) merged.openAccessPdfAlternatives = locations;
      else delete merged.openAccessPdfAlternatives;
      return merged;
    })
    .sort(
      (a, b) =>
        rank(b, query, title, venue) - rank(a, query, title, venue) ||
        (b.citationCount ?? 0) - (a.citationCount ?? 0),
    );
}

function resultMetadata(
  row: Candidate,
  directions: ReturnType<Repository["listDirections"]>,
  venue?: Venue,
) {
  const identity = identifiers(row);
  const uniqueKey = computeUniqueKey({ title: row.title, ...identity });
  const externalUrl =
    row.url ??
    (identity.doi
      ? `https://doi.org/${identity.doi}`
      : identity.arxivId
        ? `https://arxiv.org/abs/${identity.arxivId}`
        : `https://folio.local/papers/${encodeURIComponent(uniqueKey)}`);
  const oaPdfUrl =
    row.openAccessPdfUrl ??
    (identity.arxivId
      ? `https://arxiv.org/pdf/${identity.arxivId}.pdf`
      : undefined);
  const candidate = {
    ...identity,
    uniqueKey,
    title: row.title,
    abstract: row.abstract,
    authors: row.authors,
    externalUrl,
    oaPdfUrl,
    venueAbbr: venue?.abbr,
    venueId: venue?.id,
    venueFullName: row.venueName,
    rawSource: "paper_search",
  };
  return {
    ...candidate,
    matchedDirectionIds:
      coarseFilter(candidate, directions)?.matches.map(
        ({ direction }) => direction.id,
      ) ?? [],
  };
}

// Manual paper search already supports arXiv. Only send simple submitted
// words on failover. Never translate, append local topics, forward author
// details or try to approximate a scoped search on arXiv.
function fallbackKeywords(query: Query) {
  if (query.venue || query.year || query.author) return;
  const words = query.q.split(/ +/);
  if (words.length > 12 || words.some(word =>
    !/^\p{L}[\p{L}\p{M}]*(?:-\p{L}[\p{L}\p{M}]*)*$/u.test(word) || /^(AND|OR|NOT)$/.test(word))) return;
  return words.map(word => 'all:"' + word + '"').join(" AND ");
}

function allowsArxiv(venues: Venue[]) {
  return !venues.some(v => !v.enabled && (v.connectorType === "arxiv" || venueText(v.abbr) === "arxiv"));
}

// Keep only host deadlines across searches, never queries or library data.
// An optional lookup cannot queue or take the next slot from an explicit ID.
const retryUntil = new Map<string, number>();
const searchTimeout = 5000;
const arxivInterval = 3000;
let arxivPending = 0;
let arxivActive: { released: Promise<void>; optional?: AbortController } | undefined;

async function waitForArxiv(ms: number, signal: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await abortable(signal, () => new Promise<void>(resolve => { timer = setTimeout(resolve, ms); }));
  } finally {
    clearTimeout(timer);
  }
}

const radarIdentityFields = { ...identityFields(radarItems), venueId: radarItems.venueId };

export async function searchPapers(repo: Repository, query: Query, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const venues = repo.listVenues();
  const scope = query.venue ? searchVenue(query.venue, venues) : undefined;
  if (scope === null) return { results: [], unavailableSources: [], venueStatus: "ambiguous" as const };
  const venueName = scope?.name;
  const equivalent = scope ? scopedTopic(query.q) : undefined;
  const doi = doiOf(query.q);
  const arxivId = arxivOf(query.q);
  const lookupDoi = doi ?? (arxivId && `10.48550/arXiv.${arxivId}`);
  const limit = String(Math.min(25, query.limit * 2));
  const openAlex = new URL(
    lookupDoi
      ? `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(lookupDoi)}`
      : "https://api.openalex.org/works",
  );
  const crossref = new URL(
    doi
      ? `https://api.crossref.org/works/${encodeURIComponent(doi)}`
      : "https://api.crossref.org/works",
  );
  const s2 = new URL(
    "https://api.semanticscholar.org/graph/v1/paper/" +
      (doi
        ? `DOI:${encodeURIComponent(doi)}`
        : arxivId
          ? `ARXIV:${encodeURIComponent(arxivId)}`
          : "search"),
  );
  const arxiv = new URL("https://export.arxiv.org/api/query");

  const openAlexKey = process.env.OPENALEX_API_KEY?.trim();
  if (openAlexKey) openAlex.searchParams.set("api_key", openAlexKey);
  s2.searchParams.set("fields", SEMANTIC_SCHOLAR_FIELDS);
  if (!lookupDoi) {
    openAlex.searchParams.set("search", query.q);
    openAlex.searchParams.set("per_page", limit);
    // Keep the native query on the other sources, with one request each.
    crossref.searchParams.set("query.bibliographic", equivalent?.english ?? query.q);
    crossref.searchParams.set("rows", limit);
    s2.searchParams.set("query", query.q);
    s2.searchParams.set("limit", limit);
    if (venueName) {
      crossref.searchParams.set("query.container-title", venueName);
      s2.searchParams.set("venue", venueName);
    }
    if (query.author) crossref.searchParams.set("query.author", query.author);
    if (query.year) {
      openAlex.searchParams.set("filter", `publication_year:${query.year}`);
      crossref.searchParams.set(
        "filter",
        `from-pub-date:${query.year}-01-01,until-pub-date:${query.year}-12-31`,
      );
      s2.searchParams.set("year", String(query.year));
    }
    if (scope?.ids.length) {
      for (const [url, filter] of [
        [openAlex, "primary_location.source.issn:" + scope.ids.join("|")],
        [crossref, scope.ids.map((id) => "issn:" + id).join(",")],
      ] as const) {
        const params = url.searchParams;
        params.set("filter", [params.get("filter"), filter].filter(Boolean).join(","));
      }
    }
  }
  if (arxivId) {
    arxiv.searchParams.set("id_list", arxivId);
  } else {
    const keywords = query.q
      .replace(/\barxiv\b|\bpreprints?\b|预印本/gi, " ")
      .replace(/["\\]/g, " ")
      .trim();
    arxiv.searchParams.set(
      "search_query",
      keywords ? `all:"${keywords}"` : "all:*",
    );
    arxiv.searchParams.set("max_results", limit);
  }

  const terms = equivalent ? [equivalent.group] : topicTerms(query.q.replace(/\barxiv\b|\bpreprints?\b|预印本/gi, " "));
  const explicitArxiv = !!arxivId || /\barxiv\b|\bpreprints?\b|预印本/i.test(query.q + " " + (query.venue ?? ""));
  const fallback = !lookupDoi && !explicitArxiv && terms.length > 0 && allowsArxiv(venues)
    ? fallbackKeywords(query) : undefined;
  const closing = new AbortController();
  const release = onStop(() => closing.abort(), repo.client);
  const cancelled = signal ? AbortSignal.any([signal, closing.signal]) : closing.signal;
  const expires = Date.now() + searchTimeout;
  const deadline = AbortSignal.any([cancelled, AbortSignal.timeout(searchTimeout)]);
  const fetcher = createFeedFetcher();
  const cooldown = (url: URL) => (retryUntil.get(url.host) ?? 0) - Date.now();
  const get = async (url: URL, request: AbortSignal) => {
    request.throwIfAborted();
    if (cooldown(url) > 0) throw new Error("Source cooling down");
    if (url === arxiv) retryUntil.set(url.host, Date.now() + arxivInterval);
    try {
      return await abortable(request, () => fetcher.text(url.href, {
        "User-Agent": url === arxiv ? getOpenAlexUserAgent("") : getOpenAlexUserAgent(),
        Accept: url === arxiv ? "application/atom+xml" : "application/json",
      }, request));
    } catch (error) {
      if (error instanceof FeedHttpError) {
        const delay = parseOpenAlexRetryAfterMs(error.retryAfter, Infinity);
        if (delay && delay > cooldown(url)) retryUntil.set(url.host, Date.now() + delay);
      }
      throw error;
    }
  };
  const json = async (url: URL) => {
    const ms = url === s2 ? 3500 : scope && url === crossref ? 8000 : searchTimeout;
    const request = AbortSignal.any([cancelled, AbortSignal.timeout(ms)]);
    return upstreamRecord(JSON.parse(await get(url, request)));
  };
  const sources = new Map<Source, Promise<(Candidate | undefined)[]>>([
    [
      "OpenAlex",
      (async () => {
        const body = await json(openAlex);
        return (lookupDoi ? [body] : items(body.results)).map(parseOpenAlex);
      })(),
    ],
    [
      "Semantic Scholar",
      (async () => {
        const body = await json(s2);
        return (lookupDoi ? [body] : items(body.data)).flatMap((row) => {
          const venue = plain(upstreamRecord(row).venue);
          // The bulk parser requires a nonempty venue scope, but individual
          // Semantic Scholar records can be useful without a venue.
          const scope = venue ?? "Semantic Scholar";
          return parseSemanticScholarBulk(
            { data: [row] },
            scope,
            scope,
            1000,
            9999,
          ).map((paper) => ({ ...asCandidate(paper), venueName: venue }));
        });
      })(),
    ],
  ]);
  if (!arxivId || doi)
    sources.set(
      "Crossref",
      (async () => {
        const body = upstreamRecord((await json(crossref)).message);
        return (doi ? [body] : items(body.items)).flatMap((row) => {
          const paper = parseCrossrefWork(row, true);
          return paper ? [{ ...asCandidate(paper), venueIssns: sourceIssns(upstreamRecord(row).ISSN) }] : [];
        });
      })(),
    );
  async function requestArxiv(optional?: AbortController) {
    if (!optional) {
      arxivPending++;
      try {
        for (let delay = cooldown(arxiv); delay > 0; delay = cooldown(arxiv)) {
          if (delay >= expires - Date.now()) throw new Error("arXiv cooling down");
          await waitForArxiv(delay, deadline);
        }
        deadline.throwIfAborted();
        if (!allowsArxiv(repo.listVenues()) || Date.now() >= expires) throw new Error("arXiv unavailable");
        // Yield a hung optional connection only when the next request is allowed.
        if (arxivActive?.optional) {
          arxivActive.optional.abort();
          await arxivActive.released;
        }
      } finally {
        arxivPending--;
      }
    }
    if (arxivActive) throw new Error("arXiv busy");
    const slot = Promise.withResolvers<void>();
    arxivActive = { released: slot.promise, optional };
    try {
      const request = optional ? AbortSignal.any([deadline, optional.signal]) : deadline;
      return parseArxiv(await get(arxiv, request), !!optional);
    } finally {
      arxivActive = undefined;
      slot.resolve();
    }
  }
  if (explicitArxiv && allowsArxiv(venues)) sources.set("arXiv", requestArxiv());

  const rows: Candidate[] = [];
  const unavailableSources: Source[] = [];
  try {
    const outcomes = await Promise.allSettled(sources.values());
    cancelled.throwIfAborted();
    // Even one healthy, empty response is decisive. Never shorten a primary
    // timeout or open another request after the shared budget is spent.
    if (fallback && outcomes.length === 3 && !outcomes.some(result => result.status === "fulfilled") &&
        !deadline.aborted && !arxivActive && !arxivPending && cooldown(arxiv) <= 0 &&
        allowsArxiv(repo.listVenues()) && Date.now() < expires) {
      arxiv.searchParams.set("search_query", fallback);
      const backup = requestArxiv(new AbortController());
      sources.set("arXiv", backup);
      outcomes.push(...await Promise.allSettled([backup]));
      cancelled.throwIfAborted();
    }
    // An all-fields query can match categories or a background example.
    // Require a title hit and all topics in this entry before deduplication.
    // Accept a discipline's adjectival form locally, without changing the
    // submitted query or the usual relevance ranking.
    const required = fallback && sources.has("arXiv") && terms.map(group =>
      group.flatMap(term => /ology$/.test(term) ? [term, term.slice(0, -1) + "ical"] : [term]));
    [...sources.keys()].forEach((source, index) => {
      const result = outcomes[index]!;
      if (result.status === "fulfilled") {
        for (const row of result.value) {
          if (!row || !normalizeTitle(row.title)) continue;
          if (source === "arXiv" && required && !topicMatch(row, required).complete) continue;
          const { venueIssns, ...publication } = row;
          if (scope && !scope.accepts(row.venueName, venueIssns)) continue;
          const valid = paperSearchPublication.safeParse({
            ...publication,
            ...(venueIssns?.length && { venueIssns }),
            authors: row.authors
              .filter((author) => author.length <= 512)
              .slice(0, 300),
            title: cleanAcademicTitle(row.title),
            abstract: row.abstract ? cleanAcademicAbstract(row.abstract.slice(0, 80_000)) || undefined : undefined,
            venueName: (scope?.name ?? row.venueName)?.slice(0, 512),
          });
          if (valid.success) rows.push(valid.data);
        }
      } else if (!(
        result.reason instanceof FeedHttpError &&
        result.reason.status === 404 &&
        lookupDoi
      )) {
        unavailableSources.push(source);
      }
    });
  } finally {
    release();
    fetcher.close();
  }
  const empty = () => ({
    results: [],
    unavailableSources,
    ...(scope && unavailableSources.length && {
      venueStatus: unavailableSources.length === sources.size ? "unavailable" as const : "partial" as const,
    }),
  });
  if (!rows.length) return empty();

  const directions = repo.listDirections();
  const library = repo.db
    .select({ ...identityFields(papers), radarItemId: papers.radarItemId })
    .from(papers)
    .all();
  const radar = repo.db.select(radarIdentityFields).from(radarItems).all();
  const findPaper = lookup(library);
  const findRadar = lookup(radar, true);
  const usedKeys = new Set<string>();
  const radarById = new Map(radar.map((entry) => [entry.id, entry]));
  const papersByRadar = new Map(
    library.map((entry) => [entry.radarItemId, entry]),
  );
  const title = normalizeTitle(query.q);
  const results = mergeCandidates(rows, query, venueName)
    .filter((row) => !query.year || row.year === undefined || row.year === query.year)
    .map((row) => {
      const identity = identifiers(row);
      const match = topicMatch(row, terms);
      const exact = doi ? identity.doi === doi : arxivId ? identity.arxivId === arxivId : searchableTitle(row.title) === title;
      return { row, exact, ...match };
    })
    .filter(({ exact, relevant }) => exact || (!lookupDoi && (!terms.length || relevant)))
    .sort((a, b) => Number(b.exact) - Number(a.exact) ||
      b.score + rank(b.row, query, title, venueName) - a.score - rank(a.row, query, title, venueName))
    .slice(0, query.limit)
    .map(({ row }) => row)
    .map((row) => {
      const metadata = resultMetadata(
        row,
        directions,
        localVenue(row, venues),
      );
      const paper = findPaper(row, metadata);
      const linked = radarById.get(paper?.radarItemId ?? "");
      const match = findRadar(row, metadata) ?? linked;
      const owner = papersByRadar.get(match?.id ?? "");
      const radarItem = match && (!owner || owner.id === paper?.id) && !incompatible(match, row) ? match : undefined;
      const key = usedKeys.has(metadata.uniqueKey) ? distinctKey(metadata) : metadata.uniqueKey;
      usedKeys.add(key);
      return paperSearchCandidate.parse({
        ...row,
        venueName: displayVenue(row.venueName),
        openAccessPdfUrl: metadata.oaPdfUrl,
        uniqueKey: key,
        inLibrary: !!paper,
        existingPaperId: paper?.id,
        inRadar: !!radarItem,
        existingRadarId: radarItem?.id,
        matchedDirectionIds: metadata.matchedDirectionIds,
      });
    });
  return results.length ? { results, unavailableSources } : empty();
}

export function addSearchedPaper(repo: Repository, input: PaperSearchAddInput) {
  return repo.db.transaction(
    (tx) => {
      const venues = repo.listVenues();
      const draft = resultMetadata(input, [], undefined);
      const { paper: saved, key } = resolvePaper(tx, draft);
      if (saved) return {
        paper: offerChanges(tx, saved, input, "检索", input.evidence), alreadyExists: true,
      };
      const match = findWork(tx.select(radarIdentityFields).from(radarItems).all(), draft, true);
      const radar = match && !tx.select({ id: papers.id }).from(papers)
        .where(or(eq(papers.radarItemId, match.id), eq(papers.uniqueKey, match.uniqueKey))).get() ? match : undefined;
      // Resolve again at save time in case the local catalog changed.
      const venue = localVenue(input, venues, radar?.venueId);
      const matched = resultMetadata(input, repo.listDirections(), venue);
      const alternatives = oaLocations(matched.doi, matched.oaPdfUrl, input.openAccessPdfAlternatives);
      const paper = tx
        .insert(papers)
        .values({
          // Radar triage upserts by uniqueKey, including older title-keyed items.
          uniqueKey: radar?.uniqueKey ?? key,
          title: input.title,
          authors: input.authors,
          abstract: input.abstract,
          doi: matched.doi,
          arxivId: matched.arxivId,
          externalUrl: matched.externalUrl,
          oaPdfUrl: matched.oaPdfUrl,
          publishedAt: input.year ? `${input.year}-01-01` : null,
          citationCount: input.citationCount,
          directionIds: matched.matchedDirectionIds,
          radarItemId: radar?.id,
          importance: input.importance,
          metadata: {
            source: "paper_search",
            ...(input.openAccessPdfVersion && { openAccessPdfVersion: input.openAccessPdfVersion }),
            ...(alternatives.length && { openAccessPdfAlternatives: alternatives }),
            publicationEvidence: combineEvidence(input.evidence, radar && radarEvidence(tx, radar.id))
              .filter(item => item.subject === subjectOf({ ...matched, doi: matched.doi ?? null, arxivId: matched.arxivId ?? null })),
            ...(input.venueName && { venueName: input.venueName }),
            ...(input.venueIssns && { venueIssns: sourceIssns(input.venueIssns) }),
            ...(venue && { venueId: venue.id, venueAbbr: venue.abbr }),
          },
        })
        .returning()
        .get();
      if (input.collectionIds.length) {
        tx.insert(paperCollectionItems)
          .values(
            [...new Set(input.collectionIds)].map((collectionId) => ({
              paperId: paper.id,
              collectionId,
            })),
          )
          .run();
      }
      return { paper, alreadyExists: false };
    },
    { behavior: "immediate" },
  );
}
