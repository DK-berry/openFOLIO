import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import * as database from "@/server/db";
import {
  radarEntries,
  radarItems,
  venueCoverage,
  venueCoverageLegacy,
  venueYearCoverage,
} from "@/server/db/schema";
import { seedTestWorkspace } from "./fixtures/workspace";
import { coarseFilter } from "@/server/ai/scorer";
import {
  computeUniqueKey,
  normalizeDoi,
  normalizeTitle,
} from "@/server/connectors/dedupe";
import { runInline } from "@/server/pipeline/job-runner";
import { GET as radarFeedRoute } from "@/app/api/radar/route";
import { GET as coverageRoute } from "@/app/api/venues/coverage/route";
import { venueReport } from "@/server/pipeline/coverage";
import {
  officialArchiveDetailUrl,
  parseOfficialArchiveDetail,
} from "@/server/connectors/abstract-index";
import { readCache, writeCache } from "@/server/social/cache";
import { venueCoverageResponse } from "@/shared";
import fixture from "./fixtures/historical-sources.json";

type OpenAlexFixture = {
  sourceId: string;
  pageSize: number;
  works: Array<Record<string, unknown>>;
};
const openAlex = fixture.openAlex as Record<string, OpenAlexFixture>;
const sourceToVenue = Object.fromEntries(
  Object.entries(openAlex).map(([abbr, entry]) => [entry.sourceId, abbr]),
);

let repo: database.Repository;

function directions() {
  return repo.listDirections();
}
function directionId(slug: string) {
  return directions().find((direction) => direction.slug === slug)!.id;
}

function coverageFor(abbr: string) {
  return venueCoverageResponse
    .parse(venueReport(repo))
    .items.find((item) => item.venueAbbr === abbr)!;
}

function installCacheFetch(
  options: {
    archiveOfficialBlocked?: boolean;
    openAlexOverride?: Record<string, OpenAlexFixture>;
    index?: (url: URL) => Response | Promise<Response>;
    archiveDetail?: (url: URL) => Response | Promise<Response>;
  } = {},
) {
  const requests: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    requests.push(url);
    if (url.hostname === "api.index.example.org") {
      if (options.index) return options.index(url);
      return Response.json({ response: { docs: [] } });
    }
    if (url.hostname === "api.openalex.org") {
      const filter = url.searchParams.get("filter") ?? "";
      const source = /primary_location\.source\.id:(S\d+)/i.exec(filter)?.[1];
      const abbr = source ? sourceToVenue[source.toUpperCase()] : undefined;
      if (!abbr)
        return Response.json({
          results: [],
          meta: { count: 0, next_cursor: null },
        });
      const config =
        options.openAlexOverride?.[abbr] ?? openAlex[abbr]!;
      const years = /publication_year:(\d{4})(?:-(\d{4}))?/.exec(filter);
      const from = years ? Number(years[1]) : 2000;
      const to = years ? Number(years[2] ?? years[1]) : 3000;
      const selected = config.works.filter((work) => {
        const year = Number(work.publication_year);
        return year >= from && year <= to;
      });
      const cursor = url.searchParams.get("cursor") ?? "*";
      const offset = cursor.startsWith("cur:") ? Number(cursor.slice(4)) : 0;
      const page = selected.slice(offset, offset + config.pageSize);
      const next =
        offset + page.length < selected.length
          ? `cur:${offset + page.length}`
          : null;
      return Response.json({
        results: page,
        meta: { count: selected.length, next_cursor: next },
      });
    }
    if (url.hostname === "archive.example.org") {
      if (options.archiveOfficialBlocked)
        return new Response("forbidden", { status: 403 });
      if (/\/proceedings\/[^/]+\/(?:index\.html)?$/i.test(url.pathname)) {
        if (options.archiveDetail) return options.archiveDetail(url);
        const detailHtml = (
          fixture.archiveDetailHtml as Record<string, string>
        )[url.href];
        return detailHtml
          ? new Response(detailHtml)
          : new Response(null, { status: 404 });
      }
      const year = /archive(\d{4})/i.exec(url.pathname)?.[1];
      const html =
        year && Object.hasOwn(fixture.archiveHtml, year)
          ? fixture.archiveHtml[year as keyof typeof fixture.archiveHtml]
          : "";
      return html
        ? new Response(html)
        : new Response(null, { status: 404 });
    }
    if (url.hostname === "proceedings.neurips.cc") {
      const year = /\/paper_files\/paper\/(\d{4})/.exec(url.pathname)?.[1];
      const html =
        year && Object.hasOwn(fixture.neuripsHtml, year)
          ? fixture.neuripsHtml[year as keyof typeof fixture.neuripsHtml]
          : "<ul></ul>";
      return new Response(html);
    }
    if (url.hostname === "api.crossref.org")
      return Response.json({ message: { "total-results": 0, items: [] } });
    if (url.hostname === "api.semanticscholar.org")
      return Response.json({ data: [], total: 0 });
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  return requests;
}

async function backfillFeed(query: string) {
  const response = await radarFeedRoute(
    new Request("http://localhost/api/radar?stream=backfill&" + query),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as Array<{
    id: string;
    title: string;
    publishedAt: string | null;
    publicationDate?: string | null;
    matchedDirectionIds: string[];
  }>;
}

beforeEach(() => {
  repo = database.openRepository(":memory:");
  vi.spyOn(database, "repository").mockReturnValue(repo);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  seedTestWorkspace(repo);
});

afterEach(() => {
  repo.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("keeps paginated LANGX 2015 IR papers beyond the old page cap and filters them by year and direction", async () => {
  const requests = installCacheFetch();
  const langx = repo.listVenues().find((venue) => venue.abbr === "LANGX")!;
  const ktId = directionId("information-retrieval");
  const result = await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [langx.id],
    yearFrom: 2015,
    yearTo: 2015,
    useLlm: false,
  });
  const openAlexRequests = requests.filter(
    (url) => url.hostname === "api.openalex.org",
  );
  expect(openAlexRequests.length).toBeGreaterThan(10);
  expect(
    openAlexRequests.every((url) =>
      url.searchParams
        .get("filter")
        ?.includes("primary_location.source.id:S900010002"),
    ),
  ).toBe(true);
  expect(result.inserted).toBeGreaterThanOrEqual(2);
  const filtered = await backfillFeed(`year=2015&directionId=${ktId}`);
  expect(filtered.map((item) => item.title)).toEqual(
    expect.arrayContaining([
      "Tracking participant progress in a game-like learning environment with a Monte Carlo Bayesian information retrieval model",
      "How does Bayesian information retrieval model emergence of knowledge about a mechanical system?",
    ]),
  );
  expect(filtered.every((item) => item.matchedDirectionIds.includes(ktId))).toBe(
    true,
  );
  expect(await backfillFeed(`year=2016&directionId=${ktId}`)).toEqual([]);
});

type IndexFixtureDoc = {
  id: string | null;
  title: string;
  description: string | null;
  publicationdateyear: number;
};

function indexDocsFor(url: URL, docs: IndexFixtureDoc[]) {
  const search = url.searchParams.get("search") ?? "";
  const idMatch = /^id:\((.*)\)$/.exec(search);
  if (idMatch) {
    const ids = idMatch[1]!.split(/\s+OR\s+/).filter(Boolean);
    return docs.filter((doc) => doc.id && ids.includes(doc.id));
  }
  const titleMatch = /^title:\((.*)\)$/.exec(search);
  if (titleMatch) {
    const titles = [...titleMatch[1]!.matchAll(/"([^"]+)"/g)].map(
      (match) => normalizeTitle(match[1]!),
    );
    return docs.filter((doc) =>
      titles.includes(normalizeTitle(doc.title)),
    );
  }
  return docs;
}

function realIndexHandler(docs: IndexFixtureDoc[]) {
  return (url: URL) =>
    Response.json({ response: { docs: indexDocsFor(url, docs) } });
}

it("recovers ARCH 2015-2017 IR papers with missing abstracts through the exact OpenAlex source and dedups reruns", async () => {
  installCacheFetch({ archiveOfficialBlocked: true });
  const archive = repo.listVenues().find((venue) => venue.abbr === "ARCH")!;
  const ktId = directionId("information-retrieval");
  const goingDeeper = openAlex.ARCH!.works.find((work) =>
    String(work.display_name).startsWith("Going Deeper with Deep Information"),
  )!;
  const goingDeeperTitle = String(goingDeeper.display_name);
  const existingKey = computeUniqueKey({ title: goingDeeperTitle });
  repo.db
    .insert(radarItems)
    .values({
      id: "legacy-archive-kt",
      uniqueKey: existingKey,
      title: goingDeeperTitle,
      authors: [],
      publishedAt: "2016-06-30",
      externalUrl: "https://example.org/legacy-archive-kt",
      venueId: archive.id,
      matchedDirectionIds: [],
    })
    .run();
  repo.db
    .insert(radarEntries)
    .values({
      radarItemId: "legacy-archive-kt",
      stream: "backfill",
      day: "2026-12-17",
      publicationDate: "2016-06-30",
      score: 80,
      directionIds: [],
      recommendReason: "legacy fixture",
    })
    .run();

  const input = {
    stream: "backfill" as const,
    mode: "exhaustive_venue_sweep" as const,
    venueIds: [archive.id],
    yearFrom: 2015,
    yearTo: 2017,
    useLlm: false,
  };
  const result = await runInline(repo, input);
  expect(result.inserted).toBeGreaterThanOrEqual(6);
  const rows = repo.db
    .select({ item: radarItems, entry: radarEntries })
    .from(radarEntries)
    .innerJoin(radarItems, sql`${radarEntries.radarItemId} = ${radarItems.id}`)
    .all()
    .filter(({ item }) => item.venueId === archive.id);
  const goingDeeperRow = rows.find(
    ({ item }) => item.title === goingDeeperTitle,
  )!;
  expect(goingDeeperRow.item).toMatchObject({
    id: "legacy-archive-kt",
    abstract: null,
  });
  expect(goingDeeperRow.entry.directionIds).toContain(ktId);
  expect(
    rows.find(({ item }) => item.title.startsWith("Identifiability of the Bayesian"))
      ?.entry.directionIds,
  ).toContain(ktId);
  expect(
    rows.find(({ item }) => item.title.startsWith("Individualizing Bayesian"))
      ?.entry.directionIds,
  ).toContain(ktId);
  const filtered2016 = await backfillFeed(`year=2016&directionId=${ktId}`);
  expect(filtered2016.map((item) => item.title)).toEqual(
    expect.arrayContaining([
      "Going Deeper with Deep Information Retrieval.",
      "Individualizing Bayesian Information Retrieval. Are Skill Parameters More Important Than Participant Parameters",
    ]),
  );
  const filtered2015 = await backfillFeed(`year=2015&directionId=${ktId}`);
  expect(filtered2015.map((item) => item.title)).toContain(
    "Evaluating Climateal Videos using Bayesian Information Retrieval and Big Data.",
  );
  const coverage = (await (
    await coverageRoute()
  ).json()) as {
    items: Array<{
      venueAbbr: string;
      status: string;
      yearsCovered: string;
      providerUsed: string | null;
    }>;
  };
  expect(
    coverage.items.find((item) => item.venueAbbr === "ARCH"),
  ).toMatchObject({
    status: "complete",
    yearsCovered: "2015-2017",
    providerUsed: "openalex",
  });

  // Clear the coverage ledger and rescan the same cached works: existing rows
  // must be updated in place with no duplicate radar items or entries.
  const beforeCount = (
    repo.db.get(sql`select count(*) n from radar_items`) as { n: number }
  ).n;
  repo.db.run(sql`delete from venue_year_coverage where venue_id=${archive.id}`);
  repo.db.run(sql`delete from venue_coverage where venue_id=${archive.id}`);
  const second = await runInline(repo, input);
  const afterCount = (
    repo.db.get(sql`select count(*) n from radar_items`) as { n: number }
  ).n;
  expect(second.inserted).toBe(0);
  expect(afterCount).toBe(beforeCount);
  expect(
    repo.db.all(
      sql`select unique_key, count(*) n from radar_items group by unique_key having n > 1`,
    ),
  ).toEqual([]);
  expect(
    repo.db.all(
      sql`select radar_item_id, count(*) n from radar_entries where stream='backfill' group by radar_item_id having n > 1`,
    ),
  ).toEqual([]);
  expect(await backfillFeed(`year=2016&directionId=${ktId}`)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ title: goingDeeperTitle }),
    ]),
  );
});

it("keeps KDD IR/GA papers across years, updates legacy duplicates, and excludes knowledge-transfer same-abbreviation records", async () => {
  installCacheFetch();
  const kdd = repo.listVenues().find((venue) => venue.abbr === "KDD")!;
  const ktId = directionId("information-retrieval");
  const cdId = directionId("graph-analysis");
  const contextual = openAlex.KDD!.works.find((work) =>
    String(work.display_name).startsWith("Context-Aware Attentive Information Retrieval"),
  )!;
  const contextualTitle = String(contextual.display_name);
  const contextualDoi = normalizeDoi(String(contextual.doi))!;
  const uniqueKey = computeUniqueKey({
    doi: contextualDoi,
    title: contextualTitle,
  });
  repo.db
    .insert(radarItems)
    .values({
      id: "legacy-kdd-kt",
      uniqueKey,
      title: contextualTitle,
      authors: [],
      publishedAt: "2020-08-23",
      doi: contextualDoi,
      externalUrl: `https://doi.org/${contextualDoi}`,
      venueId: kdd.id,
      matchedDirectionIds: [],
    })
    .run();
  repo.db
    .insert(radarEntries)
    .values({
      radarItemId: "legacy-kdd-kt",
      stream: "backfill",
      day: "2026-12-17",
      publicationDate: "2020-08-23",
      score: 80,
      directionIds: [],
      recommendReason: "legacy fixture",
    })
    .run();

  const input = {
    stream: "backfill" as const,
    mode: "exhaustive_venue_sweep" as const,
    venueIds: [kdd.id],
    yearFrom: 2018,
    yearTo: 2025,
    useLlm: false,
  };
  await runInline(repo, input);
  const kt2020 = await backfillFeed(`year=2020&directionId=${ktId}`);
  expect(kt2020).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "legacy-kdd-kt", title: contextualTitle }),
    ]),
  );
  expect(kt2020.filter((item) => item.id === "legacy-kdd-kt")).toHaveLength(1);
  for (const [year, slug, title] of [
    [2021, "information-retrieval", "Learning Process-consistent Information Retrieval"],
    [2022, "graph-analysis", "HierCDF: A Bayesian Network-based Hierarchical Graph Analysis Framework"],
    [2023, "information-retrieval", "Learning Behavior-oriented Information Retrieval"],
    [2024, "information-retrieval", "DyGKT: Dynamic Graph Learning for Information Retrieval"],
    [2025, "information-retrieval", "Denoising Programming Information Retrieval with a Code Graph-based Tuning Adaptor"],
  ] as const) {
    const rows = await backfillFeed(`year=${year}&directionId=${directionId(slug)}`);
    expect(rows.map((item) => item.title)).toContain(title);
  }
  // Same-abbreviation "index reconstruction" papers must not leak into IR/GA direction filters.
  const ktAll = await backfillFeed(`directionId=${ktId}`);
  const cdAll = await backfillFeed(`directionId=${cdId}`);
  for (const unrelated of [
    "TINET: Learning Invariant Networks via Index Reconstruction",
    "Spatio-Temporal Graph Few-Shot Learning with Cross-City Index Reconstruction",
  ]) {
    expect(ktAll.map((item) => item.title)).not.toContain(unrelated);
    expect(cdAll.map((item) => item.title)).not.toContain(unrelated);
    const stored = repo
      .listRadar()
      .find((item) => item.title === unrelated);
    if (stored) {
      expect(stored.matchedDirectionIds).not.toContain(ktId);
      expect(stored.matchedDirectionIds).not.toContain(cdId);
    }
  }

  // Rescanning after clearing coverage updates in place without duplicating.
  const beforeCount = (
    repo.db.get(sql`select count(*) n from radar_items`) as { n: number }
  ).n;
  repo.db.run(sql`delete from venue_year_coverage where venue_id=${kdd.id}`);
  repo.db.run(sql`delete from venue_coverage where venue_id=${kdd.id}`);
  const rerun = await runInline(repo, input);
  const afterCount = (
    repo.db.get(sql`select count(*) n from radar_items`) as { n: number }
  ).n;
  expect(rerun.inserted).toBe(0);
  expect(afterCount).toBe(beforeCount);
  expect(
    repo.db.all(
      sql`select unique_key, count(*) n from radar_items group by unique_key having n > 1`,
    ),
  ).toEqual([]);
  expect(
    repo.db.all(
      sql`select radar_item_id, count(*) n from radar_entries where stream='backfill' group by radar_item_id having n > 1`,
    ),
  ).toEqual([]);
});

it("parses synthetic NeurIPS archival and datasets-track IR papers and makes them filterable", async () => {
  installCacheFetch();
  const neurips = repo.listVenues().find((venue) => venue.abbr === "NeurIPS")!;
  const ktId = directionId("information-retrieval");
  const result = await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [neurips.id],
    yearFrom: 2015,
    yearTo: 2015,
    useLlm: false,
  });
  expect(result.inserted).toBe(1);
  expect(
    repo.listRadar().find((item) => item.title === "Deep Information Retrieval"),
  ).toMatchObject({ venueId: neurips.id, matchedDirectionIds: [ktId] });
  expect(
    (await backfillFeed(`year=2015&directionId=${ktId}`)).map(
      (item) => item.title,
    ),
  ).toContain("Deep Information Retrieval");

  await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [neurips.id],
    yearFrom: 2022,
    yearTo: 2023,
    useLlm: false,
  });
  expect(
    (await backfillFeed(`year=2022&directionId=${ktId}`)).map(
      (item) => item.title,
    ),
  ).toContain(
    "pyKT: A Python Library to Benchmark Deep Learning based Information Retrieval Models",
  );
  expect(
    (await backfillFeed(`year=2023&directionId=${ktId}`)).map(
      (item) => item.title,
    ),
  ).toContain(
    "XES3G5M: A Information Retrieval Benchmark Dataset with Auxiliary Information",
  );
});

it("parses synthetic ARCH 2018-2021 official pages and keeps title-explicit IR papers visible", async () => {
  const requests = installCacheFetch();
  const archive = repo.listVenues().find((venue) => venue.abbr === "ARCH")!;
  const ktId = directionId("information-retrieval");
  const result = await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [archive.id],
    yearFrom: 2018,
    yearTo: 2021,
    useLlm: false,
  });
  expect(result.inserted).toBe(4);
  expect(requests.some((url) => url.hostname === "api.openalex.org")).toBe(false);
  for (const [year, title] of [
    [2018, "Information Retrieval Using the Brain"],
    [2019, "A Self Attentive model for Information Retrieval"],
    [2020, "qDKT: Question-centric Deep Information Retrieval"],
    [2021, "pyBKT: An Accessible Library of Bayesian Information Retrieval Models"],
  ] as const) {
    const rows = await backfillFeed(`year=${year}&directionId=${ktId}`);
    expect(rows.map((item) => item.title)).toContain(title);
  }
});

it("enriches synthetic missing-abstract ARCH IR papers before coarse filtering and reuses the INDEX cache", async () => {
  seedTestWorkspace(repo);
  const archive = repo.listVenues().find((venue) => venue.abbr === "ARCH")!;
  const residualWorks = fixture.archiveResidualWorks as Array<
    Record<string, unknown>
  >;
  const indexDocs = fixture.archiveIndexDocs as IndexFixtureDoc[];
  const requests = installCacheFetch({
    archiveOfficialBlocked: true,
    openAlexOverride: {
      ARCH: { sourceId: "S900000001", pageSize: 2, works: residualWorks },
    },
    index: realIndexHandler(indexDocs),
  });
  const years = [
    ...new Set(residualWorks.map((work) => Number(work.publication_year))),
  ].sort();
  for (const year of years) {
    await runInline(repo, {
      stream: "backfill",
      mode: "exhaustive_venue_sweep",
      venueIds: [archive.id],
      yearFrom: year,
      yearTo: year,
      useLlm: false,
    });
  }
  const items = repo
    .listRadar()
    .filter((item) => item.venueId === archive.id);
  const expectedTitles = residualWorks.map((work) =>
    String(work.display_name),
  );
  for (const title of expectedTitles) {
    expect(items.some((item) => item.title === title)).toBe(true);
  }
  const entries = repo.db
    .select({ item: radarItems, entry: radarEntries })
    .from(radarEntries)
    .innerJoin(radarItems, sql`${radarEntries.radarItemId} = ${radarItems.id}`)
    .all()
    .filter(({ item }) => item.venueId === archive.id);
  expect(entries.every(({ item }) => !!item.abstract)).toBe(true);
  const cognitiveIds = [
    directionId("information-retrieval"),
    directionId("graph-analysis"),
  ];
  for (const { entry } of entries) {
    expect(
      entry.directionIds.some((id) => cognitiveIds.includes(id)),
    ).toBe(true);
  }
  for (const year of years) {
    const rows = await backfillFeed(
      `year=${year}&directionId=${directionId("information-retrieval")}`,
    );
    const cdRows = await backfillFeed(
      `year=${year}&directionId=${directionId("graph-analysis")}`,
    );
    const visibleIds = new Set(
      [...rows, ...cdRows].map((item) => item.id),
    );
    const expectedForYear = entries.filter(
      ({ entry }) =>
        entry.publicationDate?.startsWith(String(year)) &&
        entry.directionIds.some((id) => cognitiveIds.includes(id)),
    );
    expect(
      expectedForYear.every(({ item }) => visibleIds.has(item.id)),
    ).toBe(true);
  }
  const archiveRequests = requests.filter(
    (url) => url.hostname === "api.index.example.org",
  );
  expect(archiveRequests.length).toBeGreaterThan(0);
  expect(
    repo.db
      .select()
      .from(venueCoverage)
      .all()
      .filter((row) => row.venueId === archive.id)
      .length,
  ).toBeGreaterThan(0);
  // Rerun with the ledger cleared: positive INDEX matches must come from v3_cache.
  repo.db.run(sql`delete from venue_year_coverage where venue_id=${archive.id}`);
  repo.db.run(sql`delete from venue_coverage where venue_id=${archive.id}`);
  repo.db.run(sql`delete from venue_coverage_legacy where venue_id=${archive.id}`);
  const beforeCacheRun = requests.length;
  for (const year of years) {
    await runInline(repo, {
      stream: "backfill",
      mode: "exhaustive_venue_sweep",
      venueIds: [archive.id],
      yearFrom: year,
      yearTo: year,
      useLlm: false,
    });
  }
  expect(
    requests
      .slice(beforeCacheRun)
      .filter((url) => url.hostname === "api.index.example.org").length,
  ).toBe(0);
});

it("keeps an ARCH no-evidence gap retryable and only accepts exact INDEX matches", async () => {
  seedTestWorkspace(repo);
  const archive = repo.listVenues().find((venue) => venue.abbr === "ARCH")!;
  const target = (fixture.archiveResidualWorks as Array<Record<string, unknown>>).find(
    (work) => String(work.display_name).startsWith("Independent replication for corpus 0"),
  )!;
  const indexDocs = fixture.archiveIndexDocs as IndexFixtureDoc[];
  let ericMode: "none" | "mismatch" | "match" = "none";
  const requests = installCacheFetch({
    archiveOfficialBlocked: true,
    openAlexOverride: {
      ARCH: { sourceId: "S900000001", pageSize: 5, works: [target] },
    },
    index: (url) => {
      if (ericMode === "none")
        return Response.json({ response: { docs: [] } });
      if (ericMode === "mismatch") {
        const docs = indexDocsFor(url, indexDocs);
        return Response.json({
          response: {
            docs: docs.map((doc) => ({
              ...doc,
              title: "A Completely Unrelated ARCH Paper",
            })),
          },
        });
      }
      return realIndexHandler(indexDocs)(url);
    },
  });
  const input = {
    stream: "backfill" as const,
    mode: "exhaustive_venue_sweep" as const,
    venueIds: [archive.id],
    yearFrom: 2015,
    yearTo: 2015,
    useLlm: false,
  };
  const none = await runInline(repo, input);
  expect(none.inserted).toBe(0);
  expect(coverageFor("ARCH")).toMatchObject({
    status: "partial",
    yearsCovered: "2015",
    totalScanned: 1,
  });
  expect(coverageFor("ARCH").lastError).toContain("缺摘要待核 1 篇");
  expect(
    repo.db
      .select()
      .from(venueYearCoverage)
      .all()
      .find((row) => row.venueId === archive.id && row.year === 2015),
  ).toMatchObject({ status: "partial", evidenceVersion: 2 });

  ericMode = "mismatch";
  const mismatch = await runInline(repo, input);
  expect(mismatch.inserted).toBe(0);
  expect(coverageFor("ARCH").status).toBe("partial");
  expect(coverageFor("ARCH").lastError).toContain("缺摘要待核 1 篇");

  // Neither missing evidence nor mismatch is permanently cached/skipped.
  ericMode = "match";
  const matched = await runInline(repo, input);
  expect(matched.inserted).toBe(1);
  expect(coverageFor("ARCH")).toMatchObject({
    status: "complete",
    yearsCovered: "2015",
    totalScanned: 1,
    lastError: null,
  });
  expect(
    requests.filter((url) => url.hostname === "api.index.example.org").length,
  ).toBeGreaterThanOrEqual(3);
});

it("bounds INDEX rate-limit retries and leaves a retryable gap when evidence remains unavailable", async () => {
  seedTestWorkspace(repo);
  const archive = repo.listVenues().find((venue) => venue.abbr === "ARCH")!;
  const target = (fixture.archiveResidualWorks as Array<Record<string, unknown>>).find(
    (work) => String(work.display_name).startsWith("Independent replication for corpus 0"),
  )!;
  const indexDocs = fixture.archiveIndexDocs as IndexFixtureDoc[];
  let rateLimited = true;
  const requests = installCacheFetch({
    archiveOfficialBlocked: true,
    openAlexOverride: {
      ARCH: { sourceId: "S900000001", pageSize: 5, works: [target] },
    },
    index: (url) => {
      if (rateLimited)
        return new Response("too many requests", {
          status: 429,
          headers: { "Retry-After": "1" },
        });
      return realIndexHandler(indexDocs)(url);
    },
  });
  const input = {
    stream: "backfill" as const,
    mode: "exhaustive_venue_sweep" as const,
    venueIds: [archive.id],
    yearFrom: 2015,
    yearTo: 2015,
    useLlm: false,
  };
  const limited = await runInline(repo, input);
  expect(limited.inserted).toBe(0);
  const limitedRequests = requests.filter(
    (url) => url.hostname === "api.index.example.org",
  ).length;
  expect(limitedRequests).toBeGreaterThan(0);
  expect(limitedRequests).toBeLessThanOrEqual(3);
  expect(coverageFor("ARCH").status).toBe("partial");
  expect(coverageFor("ARCH").lastError).toContain("缺摘要待核 1 篇");
  expect(coverageFor("ARCH").lastError).toContain("限流");

  rateLimited = false;
  const recovered = await runInline(repo, input);
  expect(recovered.inserted).toBe(1);
  expect(coverageFor("ARCH")).toMatchObject({
    status: "complete",
    yearsCovered: "2015",
    lastError: null,
  });
});

it("re-checks old pre-enrichment ARCH cached coverage instead of skipping it", async () => {
  seedTestWorkspace(repo);
  const archive = repo.listVenues().find((venue) => venue.abbr === "ARCH")!;
  const residual2015 = (
    fixture.archiveResidualWorks as Array<Record<string, unknown>>
  ).filter((work) => Number(work.publication_year) === 2015);
  const indexDocs = fixture.archiveIndexDocs as IndexFixtureDoc[];
  const requests = installCacheFetch({
    archiveOfficialBlocked: true,
    openAlexOverride: {
      ARCH: { sourceId: "S900000001", pageSize: 5, works: residual2015 },
    },
    index: realIndexHandler(indexDocs),
  });
  const now = "2026-12-16T00:00:00.000Z";
  repo.db
    .insert(venueYearCoverage)
    .values({
      venueId: archive.id,
      year: 2015,
      status: "complete",
      yearsCovered: "2015",
      totalScanned: 1,
      matchedCount: 0,
      providerUsed: "archive",
      lastScannedAt: now,
      evidenceVersion: 0,
      updatedAt: now,
    })
    .run();
  repo.db
    .insert(venueCoverage)
    .values({
      venueId: archive.id,
      status: "complete",
      yearsCovered: "2015",
      totalScanned: 1,
      matchedCount: 0,
      providerUsed: "archive",
      lastScannedAt: now,
      updatedAt: now,
    })
    .run();
  const input = {
    stream: "backfill" as const,
    mode: "exhaustive_venue_sweep" as const,
    venueIds: [archive.id],
    yearFrom: 2015,
    yearTo: 2015,
    useLlm: false,
  };
  const refreshed = await runInline(repo, input);
  expect(refreshed.inserted).toBe(2);
  expect(
    requests.some((url) => url.hostname === "api.index.example.org"),
  ).toBe(true);
  expect(
    repo.db
      .select()
      .from(venueYearCoverage)
      .all()
      .find((row) => row.venueId === archive.id && row.year === 2015),
  ).toMatchObject({
    status: "complete",
    totalScanned: 2,
    evidenceVersion: 2,
  });

  // Old legacy single-year coverage is preserved as evidence but not reused
  // as proof for ARCH before the abstract-enrichment scan.
  repo.db.run(sql`delete from venue_year_coverage where venue_id=${archive.id}`);
  repo.db.run(sql`delete from venue_coverage where venue_id=${archive.id}`);
  repo.db.run(sql`delete from venue_coverage_legacy where venue_id=${archive.id}`);
  repo.db
    .insert(venueCoverage)
    .values({
      venueId: archive.id,
      status: "complete",
      yearsCovered: "2015",
      totalScanned: 1,
      matchedCount: 0,
      providerUsed: "archive",
      lastScannedAt: now,
      updatedAt: now,
    })
    .run();
  expect(coverageFor("ARCH")).toMatchObject({ status: "partial" });
  expect(coverageFor("ARCH").lastError).toContain("旧版档案覆盖");
  const legacyRun = await runInline(repo, input);
  expect(legacyRun.inserted).toBe(0);
  expect(
    repo.db
      .select()
      .from(venueYearCoverage)
      .all()
      .find((row) => row.venueId === archive.id && row.year === 2015),
  ).toMatchObject({ status: "complete", totalScanned: 2, evidenceVersion: 2 });
  expect(
    repo.db
      .select()
      .from(venueCoverageLegacy)
      .all()
      .find((row) => row.venueId === archive.id),
  ).toMatchObject({
    status: "complete",
    yearsCovered: "2015",
    totalScanned: 1,
  });
});

it("matches an ARCH paper without an INDEX URL by exact title and year", async () => {
  seedTestWorkspace(repo);
  const archive = repo.listVenues().find((venue) => venue.abbr === "ARCH")!;
  const source = (
    fixture.archiveResidualWorks as Array<Record<string, unknown>>
  ).find((work) => String(work.display_name).startsWith("Independent replication for corpus 0"))!;
  const work = {
    ...source,
    primary_location: {
      ...(source.primary_location as Record<string, unknown>),
      landing_page_url: "https://archive.example.org/archive2015/proceedings/",
    },
  };
  const requests = installCacheFetch({
    archiveOfficialBlocked: true,
    openAlexOverride: {
      ARCH: { sourceId: "S900000001", pageSize: 5, works: [work] },
    },
    index: realIndexHandler(fixture.archiveIndexDocs as IndexFixtureDoc[]),
  });
  const result = await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [archive.id],
    yearFrom: 2015,
    yearTo: 2015,
    useLlm: false,
  });
  expect(result.inserted).toBe(1);
  expect(
    requests.some(
      (url) =>
        url.hostname === "api.index.example.org" &&
        url.searchParams.get("search")?.startsWith("title:("),
    ),
  ).toBe(true);
  expect(coverageFor("ARCH")).toMatchObject({
    status: "complete",
    yearsCovered: "2015",
    lastError: null,
  });
});

type OfficialSample = {
  year: number;
  title: string;
  uniqueKey: string;
  externalUrl: string;
  expectedDirections: string[];
  abstractLength: number;
};

it("resolves all 10 synthetic ARCH 2022-2025 official detail pages and caches their abstracts", async () => {
  seedTestWorkspace(repo);
  const archive = repo.listVenues().find((venue) => venue.abbr === "ARCH")!;
  const samples = fixture.archiveOfficialSamples as OfficialSample[];
  const requests = installCacheFetch({
    index: () => Response.json({ response: { docs: [] } }),
  });
  const result = await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [archive.id],
    yearFrom: 2022,
    yearTo: 2025,
    useLlm: false,
  });
  expect(result.inserted).toBe(10);
  const items = repo.listRadar().filter((item) => item.venueId === archive.id);
  expect(items).toHaveLength(10);
  const detailRequests = requests.filter(
    (url) =>
      url.hostname === "archive.example.org" &&
      /\/proceedings\/[^/]+\/index\.html$/i.test(url.pathname),
  );
  expect(detailRequests).toHaveLength(10);
  const detailHtml = fixture.archiveDetailHtml as Record<string, string>;
  for (const sample of samples) {
    const item = items.find((row) => row.title === sample.title);
    expect(item, sample.title).toBeTruthy();
    expect(item!.abstract?.length).toBeGreaterThan(sample.abstractLength * 0.95);
    expect(item!.abstract).toBe(
      parseOfficialArchiveDetail(detailHtml[sample.externalUrl]!).abstract,
    );
    for (const slug of sample.expectedDirections) {
      const rows = await backfillFeed(
        `year=${sample.year}&directionId=${directionId(slug)}`,
      );
      expect(rows.map((row) => row.id)).toContain(item!.id);
    }
  }
  for (const year of [2022, 2023, 2024, 2025]) {
    expect(
      repo.db
        .select()
        .from(venueYearCoverage)
        .all()
        .find((row) => row.venueId === archive.id && row.year === year),
    ).toMatchObject({ status: "complete", evidenceVersion: 2 });
  }

  // Clearing the coverage ledger and replaying must reuse cached detail HTML.
  repo.db.run(sql`delete from venue_year_coverage where venue_id=${archive.id}`);
  repo.db.run(sql`delete from venue_coverage where venue_id=${archive.id}`);
  repo.db.run(sql`delete from venue_coverage_legacy where venue_id=${archive.id}`);
  const beforeCacheRun = requests.length;
  const cached = await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [archive.id],
    yearFrom: 2022,
    yearTo: 2025,
    useLlm: false,
  });
  expect(cached.inserted).toBe(0);
  expect(
    requests
      .slice(beforeCacheRun)
      .filter(
        (url) =>
          url.hostname === "archive.example.org" &&
          /\/proceedings\/[^/]+\/index\.html$/i.test(url.pathname),
      ).length,
  ).toBe(0);
});

it("rejects official detail mismatches, foreign domains, no-evidence pages, and bounded rate limits while keeping gaps retryable", async () => {
  expect(
    officialArchiveDetailUrl(
      "https://archive.example.org/archive2022/proceedings/2022.ARCH-posters.57/index.html",
    ),
  ).not.toBeNull();
  for (const rejected of [
    "https://evil.example/archive2022/proceedings/2022.ARCH-posters.57/index.html",
    "https://archive.example.org.evil.example/archive2022/proceedings/2022.ARCH-posters.57/index.html",
    "http://archive.example.org/archive2022/proceedings/2022.ARCH-posters.57/index.html",
    "https://archive.example.org/archive2022/proceedings/2022.ARCH-posters.57/paper.pdf",
    "https://archive.example.org/archive2022/proceedings/",
  ]) {
    expect(officialArchiveDetailUrl(rejected), rejected).toBeNull();
  }
  seedTestWorkspace(repo);
  const archive = repo.listVenues().find((venue) => venue.abbr === "ARCH")!;
  const detailHtml = fixture.archiveDetailHtml as Record<string, string>;
  let mode: "mismatch" | "missing" | "timeout" | "limited" | "match" =
    "mismatch";
  const requests = installCacheFetch({
    index: () => Response.json({ response: { docs: [] } }),
    archiveDetail: (url) => {
      if (mode === "mismatch") {
        const html = detailHtml[url.href] ?? "";
        return new Response(
          html.replace(
            /<title[^>]*>[\s\S]*?<\/title>/i,
            "<title>Wrong unrelated paper</title>",
          ),
        );
      }
      if (mode === "missing") return new Response(null, { status: 404 });
      if (mode === "timeout")
        throw new DOMException("The operation timed out", "TimeoutError");
      if (mode === "limited")
        return new Response("rate limited", {
          status: 429,
          headers: { "Retry-After": "1" },
        });
      return new Response(detailHtml[url.href] ?? "");
    },
  });
  const input = {
    stream: "backfill" as const,
    mode: "exhaustive_venue_sweep" as const,
    venueIds: [archive.id],
    yearFrom: 2022,
    yearTo: 2022,
    useLlm: false,
  };
  const mismatch = await runInline(repo, input);
  expect(mismatch.inserted).toBe(0);
  expect(coverageFor("ARCH").status).toBe("partial");
  expect(coverageFor("ARCH").lastError).toContain("缺摘要待核 3 篇");
  expect(coverageFor("ARCH").lastError).toContain("题名不匹配");
  expect(
    (fixture.archiveOfficialSamples as OfficialSample[]).some((sample) =>
      repo.listRadar().some((item) => item.title === sample.title),
    ),
  ).toBe(false);

  mode = "missing";
  const missing = await runInline(repo, input);
  expect(missing.inserted).toBe(0);
  expect(coverageFor("ARCH").status).toBe("partial");
  expect(coverageFor("ARCH").lastError).toContain("HTTP 404");

  mode = "timeout";
  const timeoutBefore = requests.length;
  const timedOut = await runInline(repo, input);
  expect(timedOut.inserted).toBe(0);
  expect(coverageFor("ARCH").status).toBe("partial");
  expect(coverageFor("ARCH").lastError).toContain("请求超时");
  expect(
    requests
      .slice(timeoutBefore)
      .filter(
        (url) =>
          url.hostname === "archive.example.org" &&
          /\/proceedings\/[^/]+\/index\.html$/i.test(url.pathname),
      ).length,
  ).toBeLessThanOrEqual(6);

  mode = "limited";
  const limitedBefore = requests.length;
  const limited = await runInline(repo, input);
  expect(limited.inserted).toBe(0);
  expect(coverageFor("ARCH").status).toBe("partial");
  expect(coverageFor("ARCH").lastError).toContain("限流");
  const limitedRequests = requests
    .slice(limitedBefore)
    .filter(
      (url) =>
        url.hostname === "archive.example.org" &&
        /\/proceedings\/[^/]+\/index\.html$/i.test(url.pathname),
    );
  expect(limitedRequests.length).toBeGreaterThan(0);
  expect(limitedRequests.length).toBeLessThanOrEqual(6);

  for (const sample of (
    fixture.archiveOfficialSamples as OfficialSample[]
  ).filter((item) => item.year === 2022)) {
    expect(
      readCache(repo, `archive:detail:v1:${sample.externalUrl}`),
    ).toBeUndefined();
  }

  mode = "match";
  const resolved = await runInline(repo, input);
  expect(resolved.inserted).toBe(3);
  expect(coverageFor("ARCH")).toMatchObject({
    status: "complete",
    yearsCovered: "2022",
    lastError: null,
  });
  expect(
    repo.listRadar().filter((item) => item.venueId === archive.id),
  ).toHaveLength(3);
});

it("prefers explicit abstract metadata and rejects navigation or empty Abstract sections", () => {
  const title = "DeepIRT with a Hypernetwork to Optimize the Degree of Forgetting of Past Data";
  expect(
    parseOfficialArchiveDetail(
      `<title>${title}</title>
       <meta content='Meta abstract &amp; evidence' name='citation_abstract'>
       <h1>Abstract</h1><p>Body abstract that differs</p>`,
    ),
  ).toEqual({ title, abstract: "Meta abstract & evidence" });
  expect(
    parseOfficialArchiveDetail(
      `<title>${title}</title>
       <nav><a href="#abstract">Abstract</a></nav>
       <h1>Introduction</h1><p>Introduction paragraph only</p>`,
    ).abstract,
  ).toBe("");
  expect(
    parseOfficialArchiveDetail(
      `<title>${title}</title>
       <h2>Abstract</h2><p></p><h2>Introduction</h2><p>Introduction paragraph</p>`,
    ).abstract,
  ).toBe("");
  expect(
    parseOfficialArchiveDetail(
      `<title>${title}</title>
       <h2>Abstract</h2><p>Valid bounded abstract.</p><h2>Introduction</h2><p>Introduction paragraph</p>`,
    ).abstract,
  ).toBe("Valid bounded abstract.");
});

it("does not cache bogus nav or empty Abstract detail pages and retries successfully", async () => {
  seedTestWorkspace(repo);
  const archive = repo.listVenues().find((venue) => venue.abbr === "ARCH")!;
  const samples = fixture.archiveOfficialSamples as OfficialSample[];
  const detailHtml = fixture.archiveDetailHtml as Record<string, string>;
  const titles = new Map(samples.map((sample) => [sample.externalUrl, sample.title]));
  let mode: "nav" | "empty" | "match" = "nav";
  const requests = installCacheFetch({
    index: () => Response.json({ response: { docs: [] } }),
    archiveDetail: (url) => {
      const title = titles.get(url.href) ?? "Unknown";
      if (mode === "nav")
        return new Response(
          `<html><head><title>${title}</title></head><body>
             <nav><a href="#abstract">Abstract</a></nav>
             <h1>Introduction</h1><p>Introduction text that must not be cached as an abstract.</p>
           </body></html>`,
        );
      if (mode === "empty")
        return new Response(
          `<html><head><title>${title}</title></head><body>
             <h2>Abstract</h2><p></p>
             <h2>Introduction</h2><p>Introduction text after an empty abstract section.</p>
           </body></html>`,
        );
      return new Response(detailHtml[url.href] ?? "");
    },
  });
  const input = {
    stream: "backfill" as const,
    mode: "exhaustive_venue_sweep" as const,
    venueIds: [archive.id],
    yearFrom: 2022,
    yearTo: 2022,
    useLlm: false,
  };
  for (const bogusMode of ["nav", "empty"] as const) {
    mode = bogusMode;
    const failed = await runInline(repo, input);
    expect(failed.inserted).toBe(0);
    expect(coverageFor("ARCH").status).toBe("partial");
    expect(coverageFor("ARCH").lastError).toContain("缺摘要待核 3 篇");
    for (const sample of samples) {
      expect(
        readCache(repo, `archive:detail:v1:${sample.externalUrl}`),
      ).toBeUndefined();
    }
  }
  mode = "match";
  const resolved = await runInline(repo, input);
  expect(resolved.inserted).toBe(3);
  expect(coverageFor("ARCH")).toMatchObject({
    status: "complete",
    yearsCovered: "2022",
    lastError: null,
  });
  for (const sample of samples.filter((item) => item.year === 2022)) {
    const cached = readCache<{ title: string; abstract: string }>(
      repo,
      `archive:detail:v1:${sample.externalUrl}`,
    );
    expect(cached?.title).toBe(sample.title);
    expect(cached?.abstract).toBe(
      parseOfficialArchiveDetail(detailHtml[sample.externalUrl]!).abstract,
    );
  }
  expect(
    requests.filter(
      (url) =>
        url.hostname === "archive.example.org" &&
        /\/proceedings\/[^/]+\/index\.html$/i.test(url.pathname),
    ).length,
  ).toBeGreaterThanOrEqual(6);
});

it("prefers metadata abstract over differing body text and only reuses cache with matching title", async () => {
  seedTestWorkspace(repo);
  const archive = repo.listVenues().find((venue) => venue.abbr === "ARCH")!;
  const samples = fixture.archiveOfficialSamples as OfficialSample[];
  const detailHtml = fixture.archiveDetailHtml as Record<string, string>;
  const titles = new Map(samples.map((sample) => [sample.externalUrl, sample.title]));
  const expectedMeta = new Map(
    samples.map((sample) => [
      sample.externalUrl,
      `Meta-only: ${parseOfficialArchiveDetail(detailHtml[sample.externalUrl]!).abstract}`,
    ]),
  );
  let mode: "meta" | "fail" = "meta";
  const requests = installCacheFetch({
    index: () => Response.json({ response: { docs: [] } }),
    archiveDetail: (url) => {
      if (mode === "fail")
        return new Response(null, { status: 503 });
      const title = titles.get(url.href) ?? "Unknown";
      return new Response(
        `<html><head><title>${title}</title>
         <meta name="citation_abstract" content="${expectedMeta.get(url.href) ?? ""}"></head>
         <body><h1>Abstract</h1><p>Different body paragraph that must not be used.</p></body></html>`,
      );
    },
  });
  const input = {
    stream: "backfill" as const,
    mode: "exhaustive_venue_sweep" as const,
    venueIds: [archive.id],
    yearFrom: 2022,
    yearTo: 2022,
    useLlm: false,
  };
  await runInline(repo, input);
  const items = repo.listRadar().filter((item) => item.venueId === archive.id);
  expect(items).toHaveLength(3);
  for (const sample of samples.filter((item) => item.year === 2022)) {
    expect(
      items.find((item) => item.title === sample.title)?.abstract,
    ).toBe(expectedMeta.get(sample.externalUrl));
  }

  // A stale cache with wrong title must not be reused.
  repo.db.run(sql`delete from venue_year_coverage where venue_id=${archive.id}`);
  repo.db.run(sql`delete from venue_coverage where venue_id=${archive.id}`);
  repo.db.run(sql`delete from venue_coverage_legacy where venue_id=${archive.id}`);
  for (const sample of samples.filter((item) => item.year === 2022)) {
    writeCache(
      repo,
      `archive:detail:v1:${sample.externalUrl}`,
      { title: "Wrong title", abstract: "Stale wrong abstract" },
      60_000,
    );
  }
  mode = "fail";
  const failed = await runInline(repo, input);
  expect(failed.updated).toBe(0);
  expect(coverageFor("ARCH").status).toBe("partial");
  expect(
    repo.listRadar().some((item) => item.abstract === "Stale wrong abstract"),
  ).toBe(false);

  mode = "meta";
  const refreshed = await runInline(repo, input);
  expect(refreshed.updated).toBeGreaterThan(0);
  expect(coverageFor("ARCH")).toMatchObject({
    status: "complete",
    yearsCovered: "2022",
    lastError: null,
  });
  for (const sample of samples.filter((item) => item.year === 2022)) {
    const cached = readCache<{ title: string; abstract: string }>(
      repo,
      `archive:detail:v1:${sample.externalUrl}`,
    );
    expect(cached).toMatchObject({
      title: sample.title,
      abstract: expectedMeta.get(sample.externalUrl),
    });
  }
  expect(
    repo
      .listRadar()
      .filter((item) => item.venueId === archive.id)
      .every(
        (item) =>
          item.abstract ===
          expectedMeta.get(
            samples.find((sample) => sample.title === item.title)?.externalUrl ??
              "",
          ),
      ),
  ).toBe(true);

  // With the ledger cleared but the positive cache intact, no detail fetch is needed.
  repo.db.run(sql`delete from venue_year_coverage where venue_id=${archive.id}`);
  repo.db.run(sql`delete from venue_coverage where venue_id=${archive.id}`);
  repo.db.run(sql`delete from venue_coverage_legacy where venue_id=${archive.id}`);
  const before = requests.length;
  const cachedRun = await runInline(repo, input);
  expect(cachedRun.updated).toBeGreaterThan(0);
  expect(coverageFor("ARCH").status).toBe("complete");
  expect(
    requests
      .slice(before)
      .filter(
        (url) =>
          url.hostname === "archive.example.org" &&
          /\/proceedings\/[^/]+\/index\.html$/i.test(url.pathname),
      ).length,
  ).toBe(0);
});

it("keeps a real CVPR DKT knowledge-transfer paper out of IR/GA direction matching", () => {
  const ktId = directionId("information-retrieval");
  const cdId = directionId("graph-analysis");
  const dkt = fixture.unrelatedDkt as {
    title: string;
    authors: string[];
    externalUrl: string;
    year: number;
  };
  const result = coarseFilter(
    {
      uniqueKey: computeUniqueKey({ title: dkt.title }),
      title: dkt.title,
      authors: dkt.authors,
      externalUrl: dkt.externalUrl,
      year: dkt.year,
      venueAbbr: "CVPR",
      rawSource: "cvf",
    },
    directions(),
  );
  const ktCdMatches =
    result?.matches.filter(
      (match) => match.direction.id === ktId || match.direction.id === cdId,
    ) ?? [];
  // DKT here is "Diverse Index Reconstruction Transformer", not Deep Knowledge
  // Tracing: it may only produce a weak unanchored candidate, never a
  // high-relevance anchored match that passes the historical backfill floor.
  expect(
    ktCdMatches.every((match) => match.strength < 45 && match.floor === 0),
  ).toBe(true);
});
