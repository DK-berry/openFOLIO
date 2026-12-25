import { offsetDay } from "./radar-sync";
import { sources as adapters } from "../connectors/source-capabilities";
import { contextProfile } from "@/server/ai/research-context";
import {
  yearFields,
  validScope,
  toLegacyScope,
  minYear,
} from "@/shared/backfill-range";
import { setTimeout as sleep } from "node:timers/promises";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { id, type Direction, type Venue } from "@/shared";
import { getAiConfig } from "../ai/provider";
import { coarseFilter, scoreCandidates } from "../ai/scorer";
import {
  OpenAlexQuotaError,
  fetchOpenAlexBackfillSlice,
  fetchOpenAlexBySourceId,
  fetchOpenAlexVenueBackfill,
  lookupOpenAlexAbstract,
} from "../connectors/openalex";
import {
  fetchCrossrefJournalWorks,
  fetchCrossrefJournals,
  fetchCrossrefVenueSweep,
  fetchCrossrefConferences,
  venueIssns,
} from "../connectors/crossref";
import {
  fetchProceedings,
  noEditionEvidence,
  proceedingsProvider,
} from "../connectors/proceedings";
import { fetchSemanticScholarVenue } from "../connectors/semantic-scholar";
import { normalizeDoi, normalizeTitle } from "../connectors/dedupe";
import {
  editionProceedingsProvider,
  hasVerifiedVenueScope,
} from "../connectors/venue-scope";
import { getConnector } from "../connectors/registry";
import {
  ARCH_ABSTRACT_EVIDENCE_VERSION,
  ARCH_DETAIL_MAX_REQUESTS_PER_SLICE,
  INDEX_MAX_REQUESTS_PER_SLICE,
  enrichArchiveAbstracts,
  enrichArchiveDetailAbstracts,
} from "../connectors/abstract-index";
import { abortable, normalizedPaperCandidate } from "../connectors/types";
import {
  radarEntries,
  radarItems,
  venueCoverage,
  venueCoverageLegacy,
  venueYearCoverage,
  scholars,
} from "../db/schema";
import {
  aggregateYearCoverage,
  isReusableYearCoverage,
  legacyYearEvidence,
  verifiedLegacyYears,
} from "./coverage";
import {
  directionQuery,
  isBannedHostOrVenue,
  processBatch,
  publicError,
  venueError,
  type Candidate,
  type Execution,
  type Slice,
  type Transaction,
} from "./radar-sync";

const VENUE_CHUNK_SIZE = 15;
const TOP_ENRICH_LIMIT = 12;
// The exact OpenAlex source for the Archive ARCH proceedings archive. The
// official site returns 403 for several historical editions, where this
// source index is the verified catalog fallback.
const ARCH_OPENALEX_SOURCE_ID = adapters.archiveSource;
const SWEEP_PAGE_LIMIT = 60;
const SWEEP_PAUSE_MS = 80;

function sweepFastMode() {
  return (
    process.env.VITEST === "true" ||
    process.env.NODE_ENV === "test" ||
    process.env.FOLIO_FAST_RETRY === "1"
  );
}

let lastSweepAt = 0;
async function paceSweep(signal: AbortSignal) {
  if (sweepFastMode()) return;
  const now = Date.now();
  const wait = Math.max(0, lastSweepAt + SWEEP_PAUSE_MS - now);
  lastSweepAt = now + wait;
  if (wait > 0) await sleep(wait, undefined, { signal });
}

function annualSweepSlice(venue: Venue, year: number): Slice {
  return {
    connectorVenueId: venue.id,
    venueIds: [venue.id],
    yearFrom: year,
    yearTo: year,
    annual: true,
    label: venue.abbr + " · " + year,
  };
}

export const backfillInput = z.strictObject({
  mode: z
    .enum(["exhaustive_venue_sweep", "direction_slices", "single_venue"])
    .optional(),
  ...yearFields,
  venueIds: z.array(id).optional(),
  directionIds: z.array(id).optional(),
  includeClassics: z.boolean().optional(),
  limitPerSlice: z.int().positive().max(1000).optional(),
  maxPerSlice: z.int().positive().max(1000).optional(),
  useLlm: z.boolean().optional(),
});
export const backfillRequest = backfillInput
  .refine(
    (v) => v.mode !== "single_venue" || v.venueIds?.length === 1,
    "单一来源补档须指定一个来源",
  )
  .refine(validScope, "年份区间必须完整且按先后顺序")
  .transform(toLegacyScope);
export type BackfillInput = z.infer<typeof backfillInput>;

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function openAlexSourceId(venue: Venue): string | null {
  if (venue.connectorType !== "openalex") return null;
  if (venue.abbr === adapters.archiveKey) return null;
  const raw = venue.connectorConfig?.sourceId;
  return typeof raw === "string" && /^S\d+$/i.test(raw) ? raw.toUpperCase() : null;
}

function venueOpenAlexSourceId(venue: Venue): string | null {
  const raw = venue.connectorConfig?.sourceId;
  if (typeof raw === "string" && /^S\d+$/i.test(raw.trim()))
    return raw.trim().toUpperCase();
  if (venue.abbr === adapters.archiveKey) return ARCH_OPENALEX_SOURCE_ID;
  return null;
}

export function planSlices(
  input: BackfillInput,
  directions: Direction[],
  asOf: string,
  enabledVenues: Venue[] = [],
): Slice[] {
  input = backfillRequest.parse(backfillInput.strip().parse(input));
  if (
    input.years?.length &&
    (input.mode || input.venueIds?.length || !directions.length)
  )
    return [...new Set(input.years)].flatMap((year) =>
      planSlices(
        {
          ...input,
          years: undefined,
          yearFrom: year,
          yearTo: year,
          includeClassics: false,
        },
        directions,
        asOf,
        enabledVenues,
      ),
    );
  const maxYear = Number(asOf.slice(0, 4));
  const slices: Slice[] = [];

  // Preserve exact V3 slice planning when caller supplies explicit `years` without V4 range/venue scoping.
  const isV3ExplicitYears =
    !input.mode &&
    input.years !== undefined &&
    !input.venueIds?.length &&
    input.yearFrom === undefined &&
    input.yearTo === undefined;

  if (isV3ExplicitYears) {
    const years = new Set(input.years);
    for (const d of directions) {
      const query = directionQuery([d], false) || d.name;
      for (const y of years) {
        if (y <= maxYear) slices.push({ directionId: d.id, year: y, query });
      }
      if (input.includeClassics !== false)
        slices.push({ directionId: d.id, year: "classic", query });
    }
    return slices;
  }

  // Use the Shanghai date captured for this job across all retries.
  const currentYear = Number(asOf.slice(0, 4));
  const rawFrom =
    input.yearFrom ?? (input.years?.length ? Math.min(...input.years) : minYear);
  const rawTo =
    input.yearTo ?? (input.years?.length ? Math.max(...input.years) : currentYear);
  const yFrom = Math.min(rawFrom, rawTo, currentYear);
  const yTo = Math.min(Math.max(rawFrom, rawTo), currentYear);
  // Historical depth backfills must cover the enabled whitelist one venue-year
  // at a time. Explicit direction_slices remains opt-in for topic queries.
  const mode =
    input.mode ??
    (input.venueIds?.length === 1 ? "single_venue" : "exhaustive_venue_sweep");
  if (!directions.length && !enabledVenues.some((v) => v.connectorConfig.field))
    return [];

  if (mode === "direction_slices") {
    const oaVenues = enabledVenues
      .map((venue) => ({ venue, sourceId: openAlexSourceId(venue) }))
      .filter((entry): entry is { venue: Venue; sourceId: string } => !!entry.sourceId);
    const otherVenues = input.venueIds?.length
      ? enabledVenues.filter((v) => !openAlexSourceId(v))
      : [];
    if (oaVenues.length > 0) {
      const venueChunks = chunkArray(oaVenues, VENUE_CHUNK_SIZE);
      for (const d of directions) {
        const query = directionQuery([d], false) || d.name;
        for (const chunk of venueChunks) {
          const chunkLabel =
            chunk.length === 1
              ? `${chunk[0]!.venue.abbr} · ${d.name} · ${yFrom}–${yTo}`
              : `${d.name} · ${yFrom}–${yTo}`;
          slices.push({
            directionId: d.id,
            yearFrom: yFrom,
            yearTo: yTo,
            sourceIds: chunk.map((c) => c.sourceId),
            venueIds: chunk.map((c) => c.venue.id),
            query,
            sort: "cited_by_count:desc",
            label: chunkLabel,
          });
        }
      }
    } else if (!otherVenues.length) {
      for (const d of directions) {
        const query = directionQuery([d], false) || d.name;
        slices.push({
          directionId: d.id,
          yearFrom: yFrom,
          yearTo: yTo,
          query,
          sort: "cited_by_count:desc",
          label: `${d.name} · ${yFrom}–${yTo}`,
        });
      }
    }
    for (const venue of otherVenues) {
      slices.push({
        connectorVenueId: venue.id,
        yearFrom: yFrom,
        yearTo: yTo,
        venueIds: [venue.id],
        label: `${venue.abbr} · ${yFrom}–${yTo}`,
      });
    }
    if (input.includeClassics !== false && !input.venueIds?.length) {
      for (const d of directions) {
        const query = directionQuery([d], false) || d.name;
        slices.push({
          directionId: d.id,
          year: "classic",
          query,
          label: `${d.name} · 经典`,
        });
      }
    }
    return slices;
  }

  if ((input.venueIds || input.mode === "single_venue") && !enabledVenues.length)
    return [];

  if (!enabledVenues.length) {
    // Minimal workspace without configured venues: fall back to direction queries.
    for (const d of directions) {
      const query = directionQuery([d], false) || d.name;
      slices.push({
        directionId: d.id,
        yearFrom: yFrom,
        yearTo: yTo,
        query,
        sort: "cited_by_count:desc",
        label: `${d.name} · ${yFrom}–${yTo}`,
      });
    }
    if (input.includeClassics !== false && !input.venueIds?.length) {
      for (const d of directions) {
        const query = directionQuery([d], false) || d.name;
        slices.push({
          directionId: d.id,
          year: "classic",
          query,
          label: `${d.name} · 经典`,
        });
      }
    }
    return slices;
  }

  for (let year = yFrom; year <= yTo; year++) {
    for (const venue of enabledVenues) {
      slices.push(annualSweepSlice(venue, year));
    }
  }
  return slices;
}

function attachVenueMetadata(
  rows: Candidate[],
  venuesBySourceId: Map<string, Venue>,
  fallbackVenue?: Venue,
): Candidate[] {
  return rows
    .filter(
      (row) =>
        !isBannedHostOrVenue(row.venueFullName ?? row.venueAbbr, row.externalUrl),
    )
    .flatMap((row) => {
      const matched =
        (row.venueSourceId
          ? venuesBySourceId.get(row.venueSourceId.toUpperCase())
          : undefined) ?? fallbackVenue;
      if (!matched) return row;
      if (!hasVerifiedVenueScope(row, matched.abbr)) return [];
      return {
        ...row,
        venueId: row.venueId ?? matched.id,
        venueAbbr: matched.abbr,
        venueFullName: row.venueFullName ?? matched.fullName,
        venueTier: row.venueTier ?? matched.rankValue ?? undefined,
      };
    });
}

async function enrichTopBackfillItems(ctx: Execution) {
  if (!getAiConfig().apiKey || ctx.signal.aborted) return;
  const enabledDirections = ctx.repo
    .listDirections()
    .filter((d) => d.enabled && ctx.plan.directionIds.includes(d.id));
  if (!enabledDirections.length) return;

  const topRows = ctx.repo.db
    .select({ item: radarItems, entry: radarEntries })
    .from(radarEntries)
    .innerJoin(radarItems, eq(radarEntries.radarItemId, radarItems.id))
    .where(eq(radarEntries.stream, "backfill"))
    .orderBy(desc(radarEntries.score), desc(radarItems.citationCount))
    .limit(TOP_ENRICH_LIMIT)
    .all();

  if (!topRows.length) return;
  const candidates: Array<Candidate & { radarItemId: string }> = [];
  for (const { item } of topRows) {
    if (!item.abstract?.trim()) continue;
    const parsed = normalizedPaperCandidate.safeParse({
      uniqueKey: item.uniqueKey,
      title: item.title,
      authors: item.authors,
      externalUrl: item.externalUrl,
      abstract: item.abstract,
      publishedAt: item.publishedAt ?? undefined,
      doi: item.doi ?? undefined,
      arxivId: item.arxivId ?? undefined,
      oaPdfUrl: item.oaPdfUrl ?? undefined,
      citationCount: item.citationCount ?? undefined,
      venueFullName: item.venueFullName ?? undefined,
      venueTier: item.venueTier ?? undefined,
      authorProfiles: item.authorProfiles,
      rawSource: "openalex",
    });
    if (parsed.success) {
      candidates.push({ ...parsed.data, radarItemId: item.id });
    }
  }
  if (!candidates.length) return;

  ctx.report("score", true);
  try {
    const scored = await scoreCandidates(
      candidates,
      enabledDirections,
      contextProfile(ctx.repo),
      true,
      { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]) },
    );
    ctx.stats.scoring.model = scored.stats.model ?? ctx.stats.scoring.model;
    ctx.stats.scoring.tokens += scored.stats.tokens;
    ctx.stats.scoring.llmScored += scored.stats.llmScored;
    ctx.stats.scoring.failedBatches += scored.stats.failedBatches;

    if (scored.stats.llmScored > 0 && !ctx.signal.aborted) {
      ctx.repo.db.transaction(
        (tx) => {
          for (const { candidate, score } of scored.items) {
            if (!score.aiTldr) continue;
            tx.update(radarItems)
              .set({
                aiTldr: score.aiTldr,
                aiTransferNote: score.aiTransferNote,
              })
              .where(eq(radarItems.id, candidate.radarItemId))
              .run();
          }
        },
        { behavior: "immediate" },
      );
    }
  } catch {
    // Bulk backfill already persisted all rule-scored items; inline top-12 enrichment is best-effort.
  }
}

type SweepState = { quota: boolean; lookups: number; followed: Set<string> };
type Sweep = {
  provider: string;
  candidates: Candidate[];
  scanned: number;
  error?: string;
  unavailable?: boolean;
};

async function fetchVenue(
  venue: Venue,
  yearFrom: number,
  yearTo: number,
  directions: Direction[],
  state: SweepState,
  signal: AbortSignal,
): Promise<Sweep> {
  let scanned = 0;
  let provider: string = venue.connectorType;
  const errors: string[] = [];
  const summary = () => [...new Set(errors)].join(" · ") || undefined;
  const evidence = yearFrom === yearTo && noEditionEvidence(venue.abbr, yearFrom);
  if (evidence)
    return {
      provider: "official_schedule",
      scanned,
      candidates: [],
      unavailable: true,
      error: evidence,
    };
  const candidates: Candidate[] = [];
  const addFallback = (rows: Candidate[], source: string) => {
    const verified = rows.filter(
      (row) =>
        row.year &&
        !noEditionEvidence(venue.abbr, row.year) &&
        hasVerifiedVenueScope(row, venue.abbr),
    );
    if (!verified.length) return;
    if (!candidates.length) provider = source;
    candidates.push(...verified);
  };
  const sourceLabels: Record<string, string> = {
    jmlr: "JMLR",
    oaj: adapters.journalKey,
    cvf: "CVF",
    archive: adapters.archiveKey,
    neurips: "NeurIPS",
    aaai_icwsm: "AAAI ICWSM",
    springer_volume: "Springer",
    icdm_program: "ICDM 官方议程",
    semantic_scholar: "Semantic Scholar",
  };
  const failure = (error: unknown, source = provider) => {
    signal.throwIfAborted();
    if (error instanceof OpenAlexQuotaError) state.quota = true;
    if (error instanceof Error && /^(Crossref|OpenAlex) 分页/.test(error.message)) {
      errors.push(error.message);
      return;
    }
    const label = sourceLabels[source];
    if (!label) {
      errors.push(venueError(source, error, yearFrom));
      return;
    }
    const message = publicError(error);
    const status = message.match(/\b[45]\d\d\b/)?.[0];
    errors.push(
      /超时|timed? ?out/i.test(message)
        ? `${label} 检索超时，可单刊重试`
        : /429|限流/.test(message)
          ? `${label} 请求受限，稍后可单刊重试`
          : `${label} 检索失败${status ? `（HTTP ${status}）` : ""}，可单刊重试`,
    );
  };

  const editionProvider = editionProceedingsProvider(venue.abbr);
  if (editionProvider && yearFrom <= 2026 && yearTo >= 2026) {
    provider = editionProvider;
    try {
      const edition = await fetchProceedings(
        venue.abbr,
        2026,
        2026,
        signal,
        directions,
      );
      candidates.push(...edition.candidates);
      scanned += edition.candidates.length;
      errors.push(...edition.problems);
    } catch (error) {
      failure(error);
    }
    const otherRanges: [number, number][] = [];
    if (yearFrom < 2026) otherRanges.push([yearFrom, 2025]);
    if (yearTo > 2026) otherRanges.push([2027, yearTo]);
    for (const [first, last] of otherRanges) {
      const other = await fetchVenue(venue, first, last, directions, state, signal);
      candidates.push(...other.candidates);
      scanned += other.scanned;
      if (other.error) errors.push(other.error);
      else errors.push(`${first}–${last} 仅核对索引，正式论文集覆盖未知`);
    }
    return { provider, scanned, candidates, error: summary() };
  }

  // Tier 1 — official proceedings / journal scrapers.
  const official = proceedingsProvider(venue.abbr);
  if (official) {
    provider = official;
    try {
      const page = await fetchProceedings(
        venue.abbr,
        yearFrom,
        yearTo,
        signal,
        directions,
        state.followed,
      );
      scanned += page.candidates.length;
      candidates.push(...page.candidates);
      errors.push(...page.problems);
      if (page.virtualYears.length) provider = "neurips_virtual";
      if (!page.missing.length && page.candidates.length) {
        if (official === "acl_anthology" && !page.problems.length)
          provider = "acl_anthology_scoped";
        return { provider, scanned, candidates, error: summary() };
      }
      if (!page.problems.length) errors.push("官方页未核实 " + page.missing.join(", "));
    } catch (error) {
      failure(error);
    }
  }

  if (venue.abbr === adapters.archiveKey) {
    // The official ARCH archive returns HTTP 403 or has no index for several
    // historical editions (for example 2015–2017). Fall back to the exact
    // Archive OpenAlex source so those years are not silently dropped.
    const archiveSourceId = venueOpenAlexSourceId(venue);
    if (archiveSourceId && !state.quota && !candidates.length) {
      try {
        const openAlexPage = await fetchOpenAlexBySourceId(
          archiveSourceId,
          yearFrom,
          yearTo,
          signal,
          yearFrom === yearTo ? { maxPages: SWEEP_PAGE_LIMIT } : undefined,
        );
        scanned += openAlexPage.scanned;
        addFallback(openAlexPage.candidates, "openalex");
        if (openAlexPage.error) failure(openAlexPage.error, "openalex");
        else if (openAlexPage.partial) errors.push("OpenAlex 分页未完成");
        if (candidates.length && !openAlexPage.error && !openAlexPage.partial) {
          return { provider: "openalex", scanned, candidates };
        }
      } catch (error) {
        failure(error, "openalex");
      }
    }
    return { provider, scanned, candidates, error: summary() };
  }

  const compareJournal = adapters.compare.includes(venue.abbr);
  const crossrefDois = new Set<string>();
  const openAlexDois = new Set<string>();
  let openAlexExhausted = false;
  let crossrefExhausted = false;

  // Tier 3 helper — OpenAlex exact source ID direct fetch.
  const sourceId = venueOpenAlexSourceId(venue);
  let openAlexDone = false;
  const runOpenAlexTier = async () => {
    if (!sourceId || state.quota || openAlexDone) return;
    openAlexDone = true;
    const queries: [string, number, number][] = [[sourceId, yearFrom, yearTo]];
    if (venue.abbr === "TASLP" && ["S4210169297", "S5407042752"].includes(sourceId)) {
      queries.length = 0;
      if (yearFrom < 2025)
        queries.push(["S4210169297", yearFrom, Math.min(yearTo, 2024)]);
      // OpenAlex assigns some early online papers from 2024 to the new ISSN.
      if (yearTo >= 2024)
        queries.push(["S5407042752", Math.max(yearFrom, 2024), yearTo]);
    }
    openAlexExhausted = true;
    for (const [source, first, last] of queries) {
      try {
        const page = await fetchOpenAlexBySourceId(
          source,
          first,
          last,
          signal,
          first === last ? { maxPages: SWEEP_PAGE_LIMIT } : undefined,
        );
        scanned += page.scanned;
        addFallback(page.candidates, "openalex");
        openAlexExhausted &&= !page.partial && page.totalReported !== undefined;
        for (const row of page.candidates) {
          const doi = normalizeDoi(row.doi);
          if (doi) openAlexDois.add(doi);
          else if (compareJournal) errors.push("OpenAlex 存在无 DOI 记录");
        }
        if (page.error) failure(page.error, "openalex");
        else if (page.partial) errors.push("OpenAlex 分页未完成");
      } catch (error) {
        openAlexExhausted = false;
        failure(error, "openalex");
        if (state.quota) break;
      }
    }
  };

  // Historical multi-year backfills (pre-2024) retain the canonical OpenAlex
  // source-first path, which is the most complete index for deep history.
  if (yearFrom < 2024 && !compareJournal && venue.abbr !== "CSCW") {
    await runOpenAlexTier();
    if (candidates.length && !errors.length) {
      return { provider, scanned, candidates, error: summary() };
    }
  }

  // Tier 2 — Crossref journals (by ISSN) and conferences (with publisher DOI
  // prefix rescue variants).
  if (venue.kind === "conference" || venue.kind === "journal") {
    if (!candidates.length) provider = "crossref";
    try {
      const page = await fetchCrossrefVenueSweep(venue, {
        fromDate: yearFrom + "-01-01",
        untilDate: yearTo + "-12-31",
        signal,
      });
      scanned += page.scanned;
      addFallback(page.candidates, "crossref");
      crossrefExhausted = !page.partial && page.totalReported !== undefined;
      for (const row of page.candidates) {
        const doi = normalizeDoi(row.doi);
        if (doi) crossrefDois.add(doi);
      }
      if (page.error) failure(page.error, "crossref");
      else if (page.partial) errors.push("Crossref 分页未完成");
    } catch (error) {
      failure(error, "crossref");
    }
  }

  if (venue.abbr === "CSCW") {
    errors.push("PACMHCI 主会已按期号筛选，独立目录未核对全量");
    return { provider, scanned, candidates, error: summary() };
  }
  if (compareJournal) {
    await runOpenAlexTier();
    if (
      !crossrefExhausted ||
      !openAlexExhausted ||
      !crossrefDois.size ||
      !openAlexDois.size
    ) {
      errors.push("Crossref 与 OpenAlex 尚无完整的独立 DOI 核对结果");
    } else {
      const crossrefOnly = [...crossrefDois].filter(
        (doi) => !openAlexDois.has(doi),
      ).length;
      const openAlexOnly = [...openAlexDois].filter(
        (doi) => !crossrefDois.has(doi),
      ).length;
      if (crossrefOnly || openAlexOnly)
        errors.push(
          `DOI 差集 Crossref ${crossrefOnly} 条，OpenAlex ${openAlexOnly} 条`,
        );
      else if (!errors.length) provider = "crossref_openalex";
    }
    return { provider, scanned, candidates, error: summary() };
  }

  if (!candidates.length || errors.length) await runOpenAlexTier();
  if (candidates.length && !errors.length) return { provider, scanned, candidates };

  // Tier 2.5 — configured connector fallback (DBLP / OpenReview / arXiv /
  // Hugging Face) for venues without an OpenAlex source.
  // Retain the configured source for venues without an OpenAlex ID (e.g.
  // OpenReview for ICLR), and use the actual edition for each requested year.
  if (venue.connectorType !== "openalex" && !candidates.length) {
    provider = venue.connectorType;
    const connector = getConnector(venue.connectorType);
    const limit = provider === "arxiv" ? 500 : provider === "hf_papers" ? 100 : 1000;
    const problems: string[] = [];
    if (provider === "hf_papers" && yearFrom !== yearTo)
      problems.push("仅可读取近期论文");
    for (let year = yearTo; year >= yearFrom; year--) {
      if (noEditionEvidence(venue.abbr, year)) continue;
      try {
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
        const rows = await abortable(deadline, () =>
          connector.fetchCandidates({
            config: venue.connectorConfig,
            year,
            limit,
            ...(provider === "arxiv"
              ? { query: directionQuery(directions, true) }
              : {}),
            signal: deadline,
          }),
        );
        scanned += rows.length;
        addFallback(
          rows.filter(
            (r) =>
              provider === "openreview" ||
              (provider === "hf_papers"
                ? r.year && r.year >= yearFrom && r.year <= yearTo
                : r.year === year),
          ),
          provider,
        );
        if (rows.length >= limit) problems.push(year + " 达到来源上限");
      } catch (error) {
        signal.throwIfAborted();
        problems.push(venueError(provider, error, year));
        if (problems.length >= 3 && !candidates.length) break;
      }
      if (provider === "hf_papers") break;
    }
    errors.push(...problems);
    if (candidates.length && !errors.length) return { provider, scanned, candidates };
  }

  // Tier 4 — Semantic Scholar bulk venue API (graceful on 429/timeouts).
  // Only exact venue + year metadata can supplement a partial sweep.
  // Never broaden an interrupted scan to arXiv or a keyword search.
  if (!candidates.length || errors.length) {
    try {
      const page = await fetchSemanticScholarVenue(
        venue.abbr,
        venue.fullName,
        yearFrom,
        yearTo,
        signal,
        true,
      );
      scanned += page.scanned;
      addFallback(page.candidates, "semantic_scholar");
      if (page.candidates.length)
        errors.push("Semantic Scholar 索引尚未与正式目录核对");
      if (page.error) {
        if (page.partial) {
          errors.push(publicError(page.error));
        } else {
          failure(page.error, "semantic_scholar");
        }
      }
      if (page.partial && !page.error) errors.push("Semantic Scholar 分页未完成");
    } catch (error) {
      failure(error, "semantic_scholar");
    }
  }
  if (candidates.length) {
    return { provider, scanned, candidates, error: summary() };
  }
  return {
    provider,
    scanned,
    candidates,
    error: summary() || "来源未返回可验证的论文",
  };
}

async function enrichAbstracts(
  rows: Candidate[],
  directions: Direction[],
  state: SweepState,
  signal: AbortSignal,
) {
  if (state.quota || state.lookups >= 40) return;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  for (const row of rows) {
    if (deadline.aborted || state.quota || state.lookups >= 40) break;
    if (
      row.abstract ||
      ![
        "acl_anthology",
        "pmlr",
        "crossref",
        "jmlr",
        "oaj",
        "cvf",
        "neurips",
        "semantic_scholar",
      ].includes(row.rawSource) ||
      (coarseFilter(row, directions)?.matches[0]?.strength ?? 0) < 70
    )
      continue;
    state.lookups++;
    try {
      row.abstract = await lookupOpenAlexAbstract(row, deadline);
      if (!row.abstract && !deadline.aborted) {
        const hits = await abortable(deadline, () =>
          getConnector("arxiv").fetchCandidates({
            config: { query: 'ti:"' + normalizeTitle(row.title) + '"' },
            limit: 3,
            signal: deadline,
          }),
        );
        row.abstract = hits.find(
          (hit) => normalizeTitle(hit.title) === normalizeTitle(row.title),
        )?.abstract;
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof OpenAlexQuotaError) state.quota = true;
    }
  }
}

// Preserve the pre-annual summary row once before it is replaced by an
// aggregate. Migrated databases already have this row; test fixtures or
// legacy rows inserted later are captured on their first annual write.
function preserveLegacyCoverage(tx: Transaction, venue: Venue) {
  const existing = tx
    .select({ venueId: venueCoverageLegacy.venueId })
    .from(venueCoverageLegacy)
    .where(eq(venueCoverageLegacy.venueId, venue.id))
    .get();
  if (existing) return;
  const annual = tx
    .select({ year: venueYearCoverage.year })
    .from(venueYearCoverage)
    .where(eq(venueYearCoverage.venueId, venue.id))
    .limit(1)
    .get();
  if (annual) return;
  const legacy = tx
    .select()
    .from(venueCoverage)
    .where(eq(venueCoverage.venueId, venue.id))
    .get();
  if (!legacy) return;
  tx.insert(venueCoverageLegacy)
    .values({
      venueId: venue.id,
      status: legacy.status,
      yearsCovered: legacy.yearsCovered,
      totalScanned: legacy.totalScanned,
      matchedCount: legacy.matchedCount,
      providerUsed: legacy.providerUsed,
      lastScannedAt: legacy.lastScannedAt,
      lastError: legacy.lastError,
      updatedAt: legacy.updatedAt,
      preservedAt: new Date().toISOString(),
    })
    .onConflictDoNothing()
    .run();
}

// A legacy row is authoritative for a year only when it names exactly one
// year. Partial/failed single-year evidence is retained and stays retryable;
// cross-year summaries and unknown years are never expanded into proof.
function materializeLegacyYearCoverage(
  tx: Transaction,
  venue: Venue,
  currentYear: number,
) {
  const evidence = tx
    .select()
    .from(venueCoverageLegacy)
    .where(eq(venueCoverageLegacy.venueId, venue.id))
    .get();
  if (!evidence) return;
  const row = legacyYearEvidence(venue.abbr, evidence);
  if (!row || row.year === currentYear) return;
  tx.insert(venueYearCoverage).values(row).onConflictDoNothing().run();
}

function refreshVenueAggregate(tx: Transaction, venue: Venue) {
  const rows = tx
    .select()
    .from(venueYearCoverage)
    .where(eq(venueYearCoverage.venueId, venue.id))
    .all();
  if (!rows.length) return;
  const legacy =
    tx
      .select()
      .from(venueCoverageLegacy)
      .where(eq(venueCoverageLegacy.venueId, venue.id))
      .get() ?? null;
  const summary = aggregateYearCoverage(venue.abbr, rows, legacy);
  const values = {
    venueId: venue.id,
    status: summary.status,
    yearsCovered: summary.yearsCovered,
    totalScanned: summary.totalScanned,
    matchedCount: summary.matchedCount,
    providerUsed: summary.providerUsed,
    lastScannedAt: summary.lastScannedAt,
    lastError: summary.lastError,
    updatedAt: summary.updatedAt,
  } satisfies typeof venueCoverage.$inferInsert;
  tx.insert(venueCoverage)
    .values(values)
    .onConflictDoUpdate({ target: venueCoverage.venueId, set: values })
    .run();
}

// Single-ISSN catalog venues are paged independently. The job's fenced
// transaction commits the page, receipt, cumulative evidence and next cursor.
async function journalPage(ctx: Execution, venue: Venue, year: number, issn: string) {
  const prior = ctx.checkpoint.journal;
  const offset = prior?.offset ?? 0;
  const page: Sweep = { provider: "crossref", candidates: [], scanned: 0 };
  let rows = 100,
    total: number | undefined,
    cursor: string | undefined;
  try {
    page.candidates = await fetchCrossrefJournalWorks(issn, venue, {
      fromDate: year + "-01-01",
      untilDate: year + "-12-31",
      signal: ctx.signal,
      cursor: prior ? prior.cursor : "*",
      offset,
      rows,
      onResize: (size) => {
        rows = size;
      },
      onPage: (n, expected, next) => {
        page.scanned = n;
        total = expected;
        cursor = next;
      },
    });
  } catch {
    ctx.signal.throwIfAborted();
    page.error = "无法完成本页核对";
  }
  const scanned = offset + page.scanned;
  const evidence = !!prior?.evidence || page.candidates.some((c) => c.year === year);
  const more = total !== undefined ? scanned < total : page.scanned >= rows;
  if (more && (!page.scanned || (!cursor && scanned >= 10000) || scanned > 1000000))
    page.error = "分页未完成";
  return { page, scanned, evidence, more: more && !page.error, cursor };
}
async function executeVenueSweep(
  ctx: Execution,
  venue: Venue,
  yearFrom: number,
  yearTo: number,
  directions: Direction[],
  state: SweepState,
  annual = false,
  forceRefresh = false,
) {
  const { progress, signal } = ctx;
  const next = { index: ctx.checkpoint.index + 1 };
  const annualYear = annual && yearFrom === yearTo ? yearFrom : undefined;

  if (annualYear !== undefined && !forceRefresh && !ctx.checkpoint.journal) {
    // Reuse an already verified historical year (complete or documented
    // no-edition). Explicit current-year and single-venue refreshes bypass
    // this so new additions are actually checked.
    const existing = ctx.repo.db
      .select()
      .from(venueYearCoverage)
      .where(
        and(
          eq(venueYearCoverage.venueId, venue.id),
          eq(venueYearCoverage.year, annualYear),
        ),
      )
      .get();
    // ARCH rows produced before abstract enrichment are stale evidence and
    // must be re-checked once instead of being skipped as complete.
    let reusable =
      isReusableYearCoverage(venue.abbr, existing ?? null) &&
      (venue.abbr !== adapters.archiveKey ||
        (existing?.evidenceVersion ?? 0) >= ARCH_ABSTRACT_EVIDENCE_VERSION);
    if (!existing && !reusable && venue.abbr !== adapters.archiveKey) {
      const annual = ctx.repo.db
        .select({ year: venueYearCoverage.year })
        .from(venueYearCoverage)
        .where(eq(venueYearCoverage.venueId, venue.id))
        .limit(1)
        .get();
      const legacy =
        ctx.repo.db
          .select()
          .from(venueCoverageLegacy)
          .where(eq(venueCoverageLegacy.venueId, venue.id))
          .get() ??
        (annual
          ? undefined
          : ctx.repo.db
              .select()
              .from(venueCoverage)
              .where(eq(venueCoverage.venueId, venue.id))
              .get());
      if (legacy)
        reusable = verifiedLegacyYears(venue.abbr, legacy).some(
          (row) => row.year === annualYear,
        );
    }
    if (reusable) {
      progress.completedVenues++;
      ctx.commit(() => {}, next);
      return;
    }
  }

  await paceSweep(signal);
  const [issn] = venueIssns(venue);
  const paged =
    annualYear &&
    issn &&
    venue.kind === "journal" &&
    venue.connectorConfig.issn === issn &&
    !venue.connectorConfig.sourceId
      ? await journalPage(ctx, venue, annualYear, issn)
      : undefined;
  const page =
    paged?.page ??
    (await fetchVenue(venue, yearFrom, yearTo, directions, state, signal));
  signal.throwIfAborted();
  if (
    !paged?.more &&
    !paged?.evidence &&
    !page.unavailable &&
    (!page.scanned || !page.candidates.length)
  ) {
    page.error ??= "未扫描到可验证的论文，覆盖情况未知";
  }
  const rows = page.unavailable
    ? []
    : attachVenueMetadata(page.candidates, new Map(), venue);
  if (paged?.more) {
    const journal = {
      offset: paged.scanned,
      cursor: paged.cursor,
      evidence: paged.evidence,
      matched: ctx.checkpoint.journal?.matched ?? 0,
    };
    progress.scanned += page.scanned;
    await enrichAbstracts(rows, directions, state, signal);
    await processBatch(ctx, rows, directions, {
      useLlm: false,
      strictWhitelist: true,
      minScore: 45,
      deadline: signal,
      next: { index: ctx.checkpoint.index, journal },
      onPublished: (_tx, n) => {
        journal.matched += n;
      },
    });
    return;
  }
  if (venue.abbr === adapters.archiveKey && rows.length) {
    const titleEvidenceSufficient = (row: Candidate) =>
      (coarseFilter(row, directions)?.matches ?? []).some((match) =>
        match.terms.some((term) => term.length >= 5),
      );
    const detailEnrichment = await enrichArchiveDetailAbstracts(ctx.repo, rows, {
      signal,
      maxRequests: ARCH_DETAIL_MAX_REQUESTS_PER_SLICE,
      shouldLookup: (row) => !titleEvidenceSufficient(row as Candidate),
    });
    const enrichment = await enrichArchiveAbstracts(ctx.repo, rows, {
      signal,
      maxRequests: INDEX_MAX_REQUESTS_PER_SLICE,
      shouldLookup: (row) => !titleEvidenceSufficient(row as Candidate),
    });
    const unresolved = rows.filter(
      (row) => !row.abstract?.trim() && !titleEvidenceSufficient(row),
    ).length;
    if (unresolved > 0) {
      const detail =
        detailEnrichment.rateLimited || enrichment.rateLimited
          ? "公开元数据限流"
          : detailEnrichment.errors.length
            ? detailEnrichment.errors[0]!
            : enrichment.errors.length
              ? enrichment.errors[0]!
              : "未匹配公开元数据";
      page.error = [page.error, `档案缺摘要待核 ${unresolved} 篇（${detail}）`]
        .filter(Boolean)
        .join(" · ");
    }
  }
  const observedYears = [
    ...new Set([
      ...(paged?.evidence ? [yearFrom] : []),
      ...page.candidates.flatMap((c) => c.year ?? []),
    ]),
  ].sort();
  const allYears = Array.from(
    { length: yearTo - yearFrom + 1 },
    (_, i) => yearFrom + i,
  ).filter((year) => !noEditionEvidence(venue.abbr, year));
  const unverifiedYears = allYears.filter((year) => !observedYears.includes(year));
  if (!page.unavailable && page.candidates.length && unverifiedYears.length)
    page.error = [page.error, "未核实年份 " + unverifiedYears.join(", ")]
      .filter(Boolean)
      .join(" · ");
  const status = page.unavailable
    ? "unavailable"
    : page.error
      ? paged?.evidence || (page.scanned && page.candidates.length)
        ? "partial"
        : "failed"
      : "complete";
  const yearsCovered =
    status !== "complete"
      ? observedYears.join(",")
      : allYears.length === yearTo - yearFrom + 1 && yearFrom !== yearTo
        ? yearFrom + "-" + yearTo
        : allYears.join(",");
  const record = (tx: Transaction, matchedCount: number) => {
    const now = new Date().toISOString();
    if (annualYear !== undefined) {
      preserveLegacyCoverage(tx, venue);
      materializeLegacyYearCoverage(tx, venue, annualYear);
      const yearValues = {
        venueId: venue.id,
        year: annualYear,
        status,
        yearsCovered,
        totalScanned: paged?.scanned ?? page.scanned,
        matchedCount: matchedCount + (ctx.checkpoint.journal?.matched ?? 0),
        providerUsed: page.provider,
        lastScannedAt: now,
        lastError: page.error?.slice(0, 500) ?? null,
        evidenceVersion:
          venue.abbr === adapters.archiveKey ? ARCH_ABSTRACT_EVIDENCE_VERSION : 1,
        updatedAt: now,
      } satisfies typeof venueYearCoverage.$inferInsert;
      tx.insert(venueYearCoverage)
        .values(yearValues)
        .onConflictDoUpdate({
          target: [venueYearCoverage.venueId, venueYearCoverage.year],
          set: yearValues,
        })
        .run();
      refreshVenueAggregate(tx, venue);
      return;
    }
    preserveLegacyCoverage(tx, venue);
    const values = {
      venueId: venue.id,
      status,
      yearsCovered,
      providerUsed: page.provider,
      totalScanned: page.scanned,
      matchedCount,
      lastScannedAt: now,
      lastError: page.error?.slice(0, 500) ?? null,
      updatedAt: now,
    } satisfies typeof venueCoverage.$inferInsert;
    tx.insert(venueCoverage)
      .values(values)
      .onConflictDoUpdate({ target: venueCoverage.venueId, set: values })
      .run();
  };
  progress.scanned += page.scanned;
  progress.completedVenues++;
  if (page.error && !page.unavailable) progress.partial = true;
  if (status === "failed") {
    progress.failedVenues.push({
      id: venue.id,
      abbr: venue.abbr,
      reason: page.error!.slice(0, 240),
    });
    ctx.commit((tx) => record(tx, 0), next);
    return;
  }
  if (page.unavailable) {
    ctx.commit((tx) => record(tx, 0), next);
    return;
  }
  await enrichAbstracts(rows, directions, state, signal);
  await processBatch(ctx, rows, directions, {
    useLlm: false,
    strictWhitelist: true,
    minScore: 45,
    next,
    deadline: signal,
    onPublished: record,
  });
}

type Page = {
  candidates: Candidate[];
  scanned: number;
  nextCursor?: string;
  crossref?: boolean;
};

// A quota outage applies to the whole job. Reuse one exact ISSN union per
// direction, routing each result back to its original checkpointed slice.
function recovery(
  ctx: Execution,
  venues: Venue[],
  directions: Direction[],
  until: string,
  state: SweepState,
) {
  const cache = new Map<string, Promise<Candidate[]>>();
  const journals = venues.filter(
    (v) => v.kind === "journal" && venueIssns(v).length > 0,
  );
  const conferences = venues.filter((v) => v.kind === "conference");
  const byAbbr = new Map(venues.map((v) => [v.abbr, v]));
  const combined = directions.map((d) => d.keywords[0] ?? d.name).join(" ");
  const queryFor = (id?: string) =>
    directions.find((d) => d.id === id)?.keywords[0] ?? combined;
  const cached = (key: string, load: () => Promise<Candidate[]>) => {
    let promise = cache.get(key);
    if (!promise) {
      promise = load();
      cache.set(key, promise);
      // Prefetched requests may finish before their slice is awaited.
      void promise.catch(() => {});
    }
    return promise;
  };
  return async (
    slice: Slice,
    remaining: number,
    primary: () => Promise<Page>,
  ): Promise<Page> => {
    let page: Page | undefined;
    if (!state.quota) {
      try {
        page = await primary();
        if (page.candidates.length || ctx.checkpoint.cursor) return page;
      } catch (error) {
        ctx.signal.throwIfAborted();
        if (!(error instanceof OpenAlexQuotaError)) throw error;
        state.quota = true;
      }
    }
    const classic = slice.year === "classic";
    const year = typeof slice.year === "number" ? slice.year : undefined;
    const fromDate = String(year ?? slice.yearFrom ?? minYear) + "-01-01";
    const to = String(year ?? slice.yearTo ?? Number(ctx.asOf.slice(0, 4))) + "-12-31";
    const untilDate = to < until ? to : until;
    const inSlice = (v: Venue) => !slice.venueIds || slice.venueIds.includes(v.id);
    const scopedJournals = journals.filter(inSlice);
    const scopedConferences = conferences.filter(inSlice);
    const options = {
      fromDate,
      untilDate,
      rows: Math.min(200, Math.max(remaining, 100)),
      signal: ctx.signal,
    };
    const tasks: Promise<Candidate[]>[] = [];
    // Re-score the already retrieved full-range evidence for classic and
    // source checkpoints instead of repeating every remote query.
    const reuse =
      state.quota &&
      cache.size > 0 &&
      (classic || !slice.directionId) &&
      !slice.connectorVenueId &&
      ctx.plan.slices?.some(
        (s) =>
          s.directionId &&
          s.yearFrom !== undefined &&
          s.yearFrom <= Number(fromDate.slice(0, 4)) &&
          s.yearTo !== undefined &&
          s.yearTo >= Number(untilDate.slice(0, 4)),
      );
    if (reuse)
      tasks.push(
        Promise.allSettled(cache.values()).then((results) =>
          results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])),
        ),
      );
    else {
      const query = queryFor(slice.directionId);
      const searchJournals = (term: string) =>
        cached(JSON.stringify([fromDate, untilDate, term]), () =>
          fetchCrossrefJournals(journals, { ...options, query: term }),
        );
      if (state.quota && slice.directionId && slice.yearFrom && journals.length) {
        for (const d of directions) searchJournals(queryFor(d.id));
      }
      if (scopedJournals.length) {
        tasks.push(
          (state.quota
            ? searchJournals(query)
            : fetchCrossrefJournals(scopedJournals, { ...options, query })
          ).then((rows) =>
            rows.filter((r) => scopedJournals.some((v) => v.abbr === r.venueAbbr)),
          ),
        );
      }
      if (scopedConferences.length) {
        // Include the DBLP/OpenReview-only conferences in a full range recovery.
        if (
          state.quota &&
          !slice.connectorVenueId &&
          slice.directionId &&
          slice.yearFrom &&
          scopedConferences.includes(conferences.find((v) => openAlexSourceId(v))!)
        ) {
          scopedConferences.push(...conferences.filter((v) => !openAlexSourceId(v)));
        }
        const term = scopedConferences.length === 1 ? query : combined;
        tasks.push(
          cached(
            JSON.stringify([
              fromDate,
              untilDate,
              term,
              scopedConferences.map((v) => v.id),
            ]),
            () =>
              fetchCrossrefConferences(scopedConferences, {
                ...options,
                query: term,
              }),
          ),
        );
      }
    }
    if (!tasks.length) {
      if (page) return page;
      throw new OpenAlexQuotaError();
    }
    const settled = await Promise.allSettled(tasks);
    ctx.signal.throwIfAborted();
    const candidates: Candidate[] = [];
    let scanned = page?.scanned ?? 0;
    const target = directions.filter(
      (d) => !slice.directionId || slice.directionId === d.id,
    );
    for (const result of settled) {
      if (result.status === "rejected") {
        if (tasks.length === 1) throw result.reason;
        ctx.progress.partial = true;
        ctx.progress.failedVenues.push({
          id: slice.directionId ?? "crossref",
          abbr: slice.label ?? "Crossref",
          reason: publicError(result.reason),
        });
        continue;
      }
      if (!reuse) scanned += result.value.length;
      for (const row of result.value) {
        const venue = byAbbr.get(row.venueAbbr ?? "");
        if (
          !venue ||
          !row.year ||
          row.year < Number(fromDate.slice(0, 4)) ||
          row.year > Number(untilDate.slice(0, 4)) ||
          (reuse && !inSlice(venue)) ||
          !coarseFilter(row, target) ||
          (classic && (row.citationCount ?? 0) < 50)
        )
          continue;
        candidates.push({ ...row, venueId: venue.id });
      }
    }
    const unique = [...new Map(candidates.map((row) => [row.uniqueKey, row])).values()];
    if (!slice.directionId || classic)
      unique.sort((a, b) =>
        slice.sort === "publication_date:desc"
          ? (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "")
          : (b.citationCount ?? 0) - (a.citationCount ?? 0),
      );
    // A slice budget must not discard a verified match already fetched.
    const selected = unique.filter(
      (row, index) =>
        index < remaining || (coarseFilter(row, target)?.matches[0]?.floor ?? 0) >= 75,
    );
    return {
      candidates: selected,
      scanned: reuse ? selected.length : scanned,
      crossref: true,
    };
  };
}

export async function executeBackfill(ctx: Execution, input: BackfillInput) {
  const { plan, progress: p, signal } = ctx;
  const slices = plan.slices!;
  const until = ctx.asOf;
  const allVenues = ctx.repo.listVenues();
  const venuesById = new Map(allVenues.map((v) => [v.id, v]));
  const venuesBySourceId = new Map<string, Venue>();
  for (const v of allVenues) {
    const sid = openAlexSourceId(v);
    if (sid) venuesBySourceId.set(sid, v);
  }
  const allEnabledDirections = ctx.repo
    .listDirections()
    .filter((d) => d.enabled && plan.directionIds.includes(d.id));

  const state: SweepState = {
    quota: false,
    lookups: 0,
    followed: new Set(
      ctx.repo.db
        .select({ name: scholars.displayName })
        .from(scholars)
        .where(isNotNull(scholars.followedAt))
        .all()
        .map((row) => row.name.toLowerCase()),
    ),
  };
  const currentYear = Number(ctx.asOf.slice(0, 4));
  const singleVenueForce =
    input.mode === "single_venue" || (!input.mode && input.venueIds?.length === 1);
  const explicitCurrentYear =
    input.yearFrom === currentYear && (input.yearTo ?? input.yearFrom) === currentYear;
  const recover = recovery(
    ctx,
    allVenues.filter((v) => v.enabled && plan.venueIds.includes(v.id)),
    allEnabledDirections,
    until,
    state,
  );
  while (ctx.checkpoint.index < slices.length) {
    signal.throwIfAborted();
    const {
      index,
      cursor,
      remaining = input.limitPerSlice ?? input.maxPerSlice ?? 50,
      fallback = false,
    } = ctx.checkpoint;
    const slice = slices[index]!;
    const direction = slice.directionId
      ? ctx.repo.getDirection(slice.directionId)
      : undefined;
    const targetDirections = direction ? [direction] : allEnabledDirections;
    const abbr =
      slice.label ??
      `${direction?.name ?? slice.directionId ?? "全部方向"} · ${slice.year === "classic" ? "经典" : (slice.year ?? `${slice.yearFrom}-${slice.yearTo}`)}`;
    p.currentVenue = abbr;
    ctx.report("fetch", true);

    if (slice.connectorVenueId) {
      const venue = venuesById.get(slice.connectorVenueId);
      if (venue?.enabled) {
        await executeVenueSweep(
          ctx,
          venue,
          slice.yearFrom!,
          slice.yearTo!,
          targetDirections,
          state,
          slice.annual === true || slice.yearFrom === slice.yearTo,
          !input.missingOnly && (singleVenueForce || explicitCurrentYear),
        );
      } else {
        p.failedVenues.push({
          id: slice.connectorVenueId,
          abbr,
          reason: "来源已移除或停用",
        });
        p.partial = true;
        p.completedVenues++;
        ctx.commit(() => {}, { index: index + 1 });
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      continue;
    }

    // V4 Deep Range Venue-Scoped Slice (`yearFrom..yearTo`)
    if (slice.yearFrom !== undefined && slice.yearTo !== undefined) {
      const sliceSourceIds = slice.sourceIds?.length ? slice.sourceIds : plan.sourceIds;
      const singleVenue =
        slice.venueIds?.length === 1 ? venuesById.get(slice.venueIds[0]!) : undefined;
      let page;
      try {
        if (slice.directionId && !direction?.enabled) {
          throw new Error("方向已停用");
        }
        const { yearFrom, yearTo } = slice;
        page = await recover(slice, remaining, () => {
          if (sliceSourceIds.length > 0) {
            return fetchOpenAlexVenueBackfill({
              sourceIds: sliceSourceIds,
              yearFrom,
              yearTo,
              until,
              query: slice.query,
              limit: Math.min(100, remaining),
              cursor,
              sort: slice.sort ?? "cited_by_count:desc",
              signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
            });
          } else {
            return fetchOpenAlexBackfillSlice({
              query: slice.query ?? direction?.name ?? "",
              year: yearTo,
              until,
              limit: Math.min(50, remaining),
              cursor,
              sort: slice.sort ?? "cited_by_count:desc",
              signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
            });
          }
        });
      } catch (error) {
        signal.throwIfAborted();
        p.failedVenues.push({
          id: slice.directionId ?? slice.venueIds?.[0] ?? `slice-${index}`,
          abbr,
          reason: publicError(error),
        });
        p.partial = true;
        p.completedVenues++;
        ctx.commit(() => {}, { index: index + 1 });
        continue;
      }
      p.scanned += page.scanned;
      const left = remaining - page.scanned;
      const more =
        left > 0 && page.scanned > 0 && page.nextCursor && page.nextCursor !== cursor;
      const next = more
        ? { index, cursor: page.nextCursor, remaining: left }
        : { index: index + 1 };
      if (next.index !== index) p.completedVenues++;
      const enriched = attachVenueMetadata(
        page.candidates.filter(
          (row) => !row.venueSourceId || sliceSourceIds.includes(row.venueSourceId),
        ),
        venuesBySourceId,
        singleVenue,
      );
      await processBatch(ctx, enriched, targetDirections, {
        next,
        classic: false,
        useLlm: false,
        strictWhitelist: sliceSourceIds.length > 0,
        minScore: 45,
        deadline: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      continue;
    }

    // V3 Single-Year or Classic Slice
    const sliceYear = slice.year ?? "classic";
    const scoped = !fallback && plan.sourceIds.length > 0;
    let page;
    try {
      if (!direction?.enabled) throw new Error("方向已停用");
      page = await recover(slice, remaining, () =>
        fetchOpenAlexBackfillSlice({
          query: slice.query ?? direction.name,
          year: sliceYear,
          until: sliceYear === "classic" ? offsetDay(ctx.asOf, -30) : until,
          limit: Math.min(50, remaining),
          cursor,
          sourceIds: scoped ? plan.sourceIds : undefined,
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        }),
      );
    } catch (error) {
      signal.throwIfAborted();
      if (scoped && sliceYear === "classic" && direction?.enabled) {
        ctx.commit(() => {}, { index, remaining, fallback: true });
        continue;
      }
      p.failedVenues.push({
        id: slice.directionId ?? `slice-${index}`,
        abbr,
        reason: publicError(error),
      });
      p.partial = true;
      p.completedVenues++;
      ctx.commit(() => {}, { index: index + 1 });
      continue;
    }
    p.scanned += page.scanned;
    const left = remaining - page.scanned;
    const more =
      left > 0 && page.scanned > 0 && page.nextCursor && page.nextCursor !== cursor;
    const exhaustedWithoutMatch =
      scoped &&
      sliceYear === "classic" &&
      !cursor &&
      !page.candidates.some((row) => coarseFilter(row, [direction]));
    const next = more
      ? { index, cursor: page.nextCursor, remaining: left, fallback }
      : !page.crossref &&
          scoped &&
          sliceYear === "classic" &&
          (left > 0 || exhaustedWithoutMatch)
        ? {
            index,
            remaining: exhaustedWithoutMatch ? remaining : left,
            fallback: true,
          }
        : { index: index + 1 };
    if (next.index !== index) p.completedVenues++;
    const enriched = attachVenueMetadata(page.candidates, venuesBySourceId);
    await processBatch(ctx, enriched, [direction], {
      next,
      classic: sliceYear === "classic",
      useLlm: false,
      strictWhitelist:
        !!page.crossref || (input.years === undefined && plan.venueIds.length > 0),
      deadline: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  // Inline DeepSeek enrichment for top 12 backfilled papers when LLM is enabled & configured.
  if (input.useLlm !== false && p.inserted + p.updated > 0) {
    await enrichTopBackfillItems(ctx);
  }
}
