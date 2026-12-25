import { cleanAcademicTitle, cleanAcademicAbstract } from "@/shared/abstract-structure";
import { eq, or } from "drizzle-orm";
import { z } from "zod";
import {
  paperSearchAddInput,
  paperSearchCandidate,
  paperSearchPublication,
  type PaperSearchAddInput,
  type PaperSearchCandidate,
} from "@/components/library/paper-search-contract";
import { coarseFilter } from "@/server/ai/scorer";
import { parseCrossrefWork } from "@/server/connectors/crossref";
import {
  computeUniqueKey,
  extractArxivId,
  normalizeArxivId,
  normalizeDoi,
  normalizeTitle,
} from "@/server/connectors/dedupe";
import {
  getOpenAlexUserAgent,
  reconstructAbstract,
} from "@/server/connectors/openalex";
import {
  parseSemanticScholarBulk,
  SEMANTIC_SCHOLAR_FIELDS,
  SEMANTIC_SCHOLAR_VENUE_ALIASES,
} from "@/server/connectors/semantic-scholar";
import type { NormalizedPaperCandidate } from "@/server/connectors/types";
import type { Repository } from "@/server/db";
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
type Identity = { title: string; doi?: string | null; arxivId?: string | null };
type Existing = Identity & {
  uniqueKey: string;
  id: string;
  radarItemId?: string | null;
};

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

function identifiers(row: Identity & { uniqueKey?: string }) {
  const doi = doiOf(row.doi) ?? doiOf(row.uniqueKey);
  return {
    doi,
    arxivId: arxivOf(row.arxivId) ?? arxivOf(row.uniqueKey) ?? arxivOf(doi),
  };
}

function searchableTitle(title: string) {
  return normalizeTitle(cleanAcademicTitle(title));
}

function identityScore(a: Identity, b: Identity) {
  const first = identifiers(a);
  const second = identifiers(b);
  if (first.doi && first.doi === second.doi) return 3;
  if (first.arxivId && first.arxivId === second.arxivId) return 2;
  if ((first.doi && second.doi) || (first.arxivId && second.arxivId)) return 0;
  const title = searchableTitle(a.title);
  return title && title === searchableTitle(b.title) ? 1 : 0;
}

function publicationLookup<T extends Existing>(rows: T[]) {
  const byKey = new Map<string, T>();
  const byTitle = new Map<string, T[]>();
  for (const row of rows) {
    byKey.set(row.uniqueKey, row);
    const { doi, arxivId } = identifiers(row);
    if (doi && !byKey.has(`doi:${doi}`)) byKey.set(`doi:${doi}`, row);
    if (arxivId && !byKey.has(`arxiv:${arxivId}`))
      byKey.set(`arxiv:${arxivId}`, row);
    const title = searchableTitle(row.title);
    const bucket = byTitle.get(title);
    if (bucket) bucket.push(row);
    else byTitle.set(title, [row]);
  }
  return (candidate: Identity) => {
    const { doi, arxivId } = identifiers(candidate);
    const key = computeUniqueKey({ title: candidate.title, doi, arxivId });
    return (
      byKey.get(key) ??
      (arxivId ? byKey.get(`arxiv:${arxivId}`) : undefined) ??
      byTitle
        .get(searchableTitle(candidate.title))
        ?.find((row) => identityScore(candidate, row) > 0)
    );
  };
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
  const bestOa = upstreamRecord(row.best_oa_location);
  const openAccess = upstreamRecord(row.open_access);
  const rawDoi = row.doi ?? upstreamRecord(row.ids).doi;
  const doi = doiOf(typeof rawDoi === "string" ? rawDoi : undefined);
  const arxivId =
    arxivOf(doi) ??
    arxivOf(link(primary.landing_page_url)) ??
    arxivOf(link(bestOa.landing_page_url));
  return {
    title,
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
    venueName: plain(upstreamRecord(primary.source).display_name),
    year: year.safeParse(row.publication_year).data,
    url: link(primary.landing_page_url) ?? link(row.doi) ?? link(row.id),
    openAccessPdfUrl:
      link(bestOa.pdf_url) ??
      (primary.is_oa === true ? link(primary.pdf_url) : undefined) ??
      (openAccess.is_oa === true &&
      /\.pdf(?:$|[?#])/i.test(String(openAccess.oa_url))
        ? link(openAccess.oa_url)
        : undefined),
    citationCount: z.int().nonnegative().safeParse(row.cited_by_count).data,
  };
}

function parseArxiv(xml: string): Candidate[] {
  return [...xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)].flatMap(
    ([, entry]) => {
      const title = plain(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(entry!)?.[1]);
      const arxivId = arxivOf(plain(/<id>([^<]+)<\/id>/i.exec(entry!)?.[1]));
      if (!title || !arxivId) return [];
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
          doi: doiOf(
            plain(/<arxiv:doi[^>]*>([^<]+)<\/arxiv:doi>/i.exec(entry!)?.[1]),
          ),
          arxivId,
          venueName: journal ?? "arXiv",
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

function venueAlias(value?: string) {
  return Object.entries(venueAliases).find(
    ([abbr]) => venueText(abbr) === venueText(value),
  )?.[1];
}

function venueText(value?: string) {
  return normalizeTitle(value?.replace(/&/g, " and "));
}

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
  return { relevant, score: 10 * hits + 15 * titleHits };
}

function rank(
  row: Candidate,
  query: Query,
  title: string,
  venue: string | undefined,
) {
  const name = normalizeTitle(query.author);
  return (
    titleMatch(row.title, title) +
    (venue ? (venueMatch(row.venueName, venue) || -1) * 45 : 0) +
    (query.year ? (row.year === query.year ? 50 : row.year ? -45 : -15) : 0) +
    (name && row.authors.some((author) => normalizeTitle(author).includes(name))
      ? 35
      : 0)
  );
}

function mergeCandidates(rows: Candidate[], query: Query, venue?: string) {
  const groups: Candidate[][] = [];
  for (const row of rows) {
    const matches = groups.map((group) =>
      Math.max(...group.map((other) => identityScore(row, other))),
    );
    const best = Math.max(0, ...matches);
    if (!best) {
      groups.push([row]);
      continue;
    }
    const group = groups[matches.indexOf(best)]!;
    group.push(row);
    // A record with both identifiers can connect groups from earlier sources.
    for (let index = groups.length - 1; index >= 0; index--) {
      if (groups[index] !== group && matches[index]! >= 2)
        group.push(...groups.splice(index, 1)[0]!);
    }
  }
  const title = normalizeTitle(query.q);
  return groups
    .map((group) => {
      const [preferred, ...others] = group.sort(
        (a, b) => rank(b, query, title, venue) - rank(a, query, title, venue),
      );
      const merged = { ...preferred! };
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
        merged.openAccessPdfUrl ??= row.openAccessPdfUrl;
      }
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

const identityFields = {
  id: papers.id,
  title: papers.title,
  uniqueKey: papers.uniqueKey,
  doi: papers.doi,
  arxivId: papers.arxivId,
};
const radarIdentityFields = {
  id: radarItems.id,
  title: radarItems.title,
  uniqueKey: radarItems.uniqueKey,
  doi: radarItems.doi,
  arxivId: radarItems.arxivId,
  venueId: radarItems.venueId,
};

export async function searchPapers(repo: Repository, query: Query, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const venues = repo.listVenues();
  const venue = findVenue(query.venue, venues);
  const venueName = venue?.fullName ?? venueAlias(query.venue) ?? query.venue;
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
    crossref.searchParams.set("query.bibliographic", query.q);
    crossref.searchParams.set("rows", limit);
    s2.searchParams.set("query", query.q);
    s2.searchParams.set("limit", limit);
    if (venueName)
      crossref.searchParams.set("query.container-title", venueName);
    if (query.author) crossref.searchParams.set("query.author", query.author);
    if (query.year) {
      openAlex.searchParams.set("filter", `publication_year:${query.year}`);
      crossref.searchParams.set(
        "filter",
        `from-pub-date:${query.year}-01-01,until-pub-date:${query.year}-12-31`,
      );
      s2.searchParams.set("year", String(query.year));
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

  const fetcher = createFeedFetcher();
  const headers = {
    "User-Agent": getOpenAlexUserAgent(),
    Accept: "application/json",
  };
  const get = (url: URL, accept = headers.Accept) => {
    const timeout = AbortSignal.timeout(url === s2 ? 3500 : 5000);
    return fetcher.text(
      url.href,
      { ...headers, Accept: accept },
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    );
  };
  const json = async (url: URL) => upstreamRecord(JSON.parse(await get(url)));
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
          const paper = parseCrossrefWork(row);
          return paper ? [asCandidate(paper)] : [];
        });
      })(),
    );
  if (
    arxivId ||
    /\barxiv\b|\bpreprints?\b|预印本/i.test(`${query.q} ${query.venue ?? ""}`)
  ) {
    sources.set("arXiv", get(arxiv, "application/atom+xml").then(parseArxiv));
  }

  const rows: Candidate[] = [];
  const unavailableSources: Source[] = [];
  try {
    const outcomes = await Promise.allSettled(sources.values());
    signal?.throwIfAborted();
    [...sources.keys()].forEach((source, index) => {
      const result = outcomes[index]!;
      if (result.status === "fulfilled") {
        for (const row of result.value) {
          if (!row || !normalizeTitle(row.title)) continue;
          const valid = paperSearchPublication.safeParse({
            ...row,
            authors: row.authors
              .filter((author) => author.length <= 512)
              .slice(0, 300),
            title: cleanAcademicTitle(row.title),
            abstract: row.abstract ? cleanAcademicAbstract(row.abstract.slice(0, 80_000)) || undefined : undefined,
            venueName: row.venueName?.slice(0, 512),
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
    fetcher.close();
  }
  if (!rows.length) return { results: [], unavailableSources };

  const directions = repo.listDirections();
  const library = repo.db
    .select({ ...identityFields, radarItemId: papers.radarItemId })
    .from(papers)
    .all();
  const radar = repo.db.select(radarIdentityFields).from(radarItems).all();
  const findPaper = publicationLookup(library);
  const findRadar = publicationLookup(radar);
  const radarById = new Map(radar.map((entry) => [entry.id, entry]));
  const papersByRadar = new Map(
    library.map((entry) => [entry.radarItemId, entry]),
  );
  const terms = topicTerms(query.q.replace(/\barxiv\b|\bpreprints?\b|预印本/gi, " "));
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
        findVenue(row.venueName, venues),
      );
      const matchedPaper = findPaper(row);
      const radarItem =
        findRadar(row) ?? radarById.get(matchedPaper?.radarItemId ?? "");
      const paper = matchedPaper ?? papersByRadar.get(radarItem?.id ?? "");
      return paperSearchCandidate.parse({
        ...row,
        venueName: displayVenue(row.venueName),
        openAccessPdfUrl: metadata.oaPdfUrl,
        uniqueKey: metadata.uniqueKey,
        inLibrary: !!paper,
        existingPaperId: paper?.id,
        inRadar: !!radarItem,
        existingRadarId: radarItem?.id,
        matchedDirectionIds: metadata.matchedDirectionIds,
      });
    });
  return { results, unavailableSources };
}

export function addSearchedPaper(repo: Repository, input: PaperSearchAddInput) {
  return repo.db.transaction(
    (tx) => {
      const radar = publicationLookup(
        tx.select(radarIdentityFields).from(radarItems).all(),
      )(input);
      const existing = publicationLookup(
        tx
          .select({ ...identityFields, radarItemId: papers.radarItemId })
          .from(papers)
          .all(),
      )(input);
      const byRadar =
        radar &&
        tx
          .select()
          .from(papers)
          .where(
            or(
              eq(papers.radarItemId, radar.id),
              eq(papers.uniqueKey, radar.uniqueKey),
            ),
          )
          .get();
      const saved = existing
        ? tx.select().from(papers).where(eq(papers.id, existing.id)).get()
        : byRadar;
      if (saved) return { paper: saved, alreadyExists: true };

      const venues = repo.listVenues();
      const venue =
        findVenue(input.venueName, venues) ??
        venues.find(({ id }) => id === radar?.venueId);
      const matched = resultMetadata(input, repo.listDirections(), venue);
      const paper = tx
        .insert(papers)
        .values({
          // Radar triage upserts by uniqueKey, including older title-keyed items.
          uniqueKey: radar?.uniqueKey ?? matched.uniqueKey,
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
            ...(input.venueName && { venueName: input.venueName }),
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
