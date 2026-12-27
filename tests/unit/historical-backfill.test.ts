import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as database from "@/server/db";
import {
  jobs,
  radarEntries,
  radarItems,
  venueCoverage,
  venueCoverageLegacy,
  venueYearCoverage,
} from "@/server/db/schema";
import { directionInput, venueInput } from "@/shared";
import { planSlices } from "@/server/pipeline/backfill";
import { venueReport } from "@/server/pipeline/coverage";
import {
  enqueueBackfill,
  getJob,
  runInline,
  startJobRunner,
} from "@/server/pipeline/job-runner";
import { initialStats } from "@/server/pipeline/radar-sync";
import { computeUniqueKey } from "@/server/connectors/dedupe";
import { fetchCrossrefVenueSweep } from "@/server/connectors/crossref";
import { venueCoverageResponse } from "@/shared";
import { GET as radarFeedRoute } from "@/app/api/radar/route";

let repo: database.Repository;

function oaWork(sourceId: string, title: string, year: number, suffix = "") {
  const key = suffix || `${year}-${title.length}`;
  return {
    id: `https://openalex.org/W-${key}`,
    display_name: title,
    doi: `https://doi.org/10.5555/${sourceId}.${key}`,
    publication_year: year,
    publication_date: `${year}-06-01`,
    cited_by_count: 12,
    abstract_inverted_index: {
      A: [0],
      replication: [1],
      study: [2],
      compares: [3],
      experiments: [4],
    },
    authorships: [{ author: { display_name: "Sample Author" } }],
    primary_location: {
      landing_page_url: `https://example.org/${sourceId}/${key}`,
      source: { id: `https://openalex.org/${sourceId}` },
    },
  };
}

function replicationDirection() {
  return repo
    .listDirections()
    .find((direction) =>
      direction.keywords.some((keyword) =>
        /replication study/i.test(keyword),
      ),
    )!;
}

function coverageFor(abbr: string) {
  return venueCoverageResponse
    .parse(venueReport(repo))
    .items.find((item) => item.venueAbbr === abbr)!;
}

beforeEach(() => {
  repo = database.openRepository(":memory:");
  repo.addVenue(venueInput.parse({
    abbr: "KDD",
    fullName: "Knowledge Discovery and Data Mining",
    kind: "conference",
    connectorType: "openalex",
    connectorConfig: { sourceId: "S42" },
  }));
  repo.addDirection(directionInput.parse({
    slug: "replication",
    name: "可复现性研究",
    keywords: ["replication study"],
  }));
  vi.spyOn(database, "repository").mockReturnValue(repo);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
});

afterEach(() => {
  repo.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("reuses verified legacy years, preserves the annual ledger, and deduplicates reruns", async () => {
  const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
  const sourceId = String(venue.connectorConfig.sourceId);
  repo.db
    .insert(venueCoverage)
    .values({
      venueId: venue.id,
      status: "complete",
      yearsCovered: "2025",
      totalScanned: 42,
      matchedCount: 7,
      providerUsed: "openalex",
      lastScannedAt: "2026-12-16T00:00:00.000Z",
    })
    .run();
  const requests: URL[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    requests.push(url);
    if (url.hostname === "api.crossref.org")
      return Response.json({ message: { "total-results": 0, items: [] } });
    if (url.hostname === "api.openalex.org")
      return Response.json({
        results: [oaWork(sourceId, "Replication study with synthetic inputs", 2026)],
        meta: { count: 1, next_cursor: null },
      });
    return new Response(null, { status: 404 });
  });
  const input = {
    stream: "backfill" as const,
    mode: "exhaustive_venue_sweep" as const,
    venueIds: [venue.id],
    yearFrom: 2025,
    yearTo: 2026,
    useLlm: false,
  };
  const first = await runInline(repo, input);
  expect(first.inserted).toBe(1);
  // 2025 came from the verified ledger, so only 2026 was fetched.
  expect(
    requests.some((url) =>
      url.searchParams.get("filter")?.includes("publication_year:2025-2025"),
    ),
  ).toBe(false);
  expect(coverageFor("KDD")).toMatchObject({
    status: "complete",
    yearsCovered: "2025-2026",
    totalScanned: 43,
    matchedCount: 8,
    providerUsed: "openalex",
  });
  expect(
    repo.db
      .select()
      .from(venueYearCoverage)
      .all()
      .map((row) => [row.year, row.status, row.totalScanned])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
  ).toEqual([
    [2025, "complete", 42],
    [2026, "complete", 1],
  ]);

  const beforeSecond = requests.length;
  const second = await runInline(repo, input);
  expect(second.inserted).toBe(0);
  expect(requests.length).toBe(beforeSecond);
  expect(repo.listRadar()).toHaveLength(1);
});

it("protects an existing completed 2026 ledger while a historical year fails", async () => {
  const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
  repo.db
    .insert(venueCoverage)
    .values({
      venueId: venue.id,
      status: "complete",
      yearsCovered: "2026",
      totalScanned: 50,
      matchedCount: 5,
      providerUsed: "openalex",
      lastScannedAt: "2026-12-16T00:00:00.000Z",
    })
    .run();
  const requests: URL[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    requests.push(url);
    return new Response(null, { status: 503 });
  });
  const ticket = enqueueBackfill(repo, {
    mode: "exhaustive_venue_sweep",
    venueIds: [venue.id],
    yearFrom: 2025,
    yearTo: 2026,
    useLlm: false,
  });
  await vi.waitFor(
    () =>
      expect(getJob(repo, ticket.jobId)).toMatchObject({
        status: "succeeded",
      }),
    { timeout: 3000, interval: 10 },
  );
  expect(getJob(repo, ticket.jobId)).toMatchObject({ partial: true });
  expect(
    requests.some((url) =>
      url.searchParams.get("filter")?.includes("publication_year:2026-2026"),
    ),
  ).toBe(false);
  expect(coverageFor("KDD")).toMatchObject({
    status: "partial",
    yearsCovered: "2026",
    totalScanned: 50,
    matchedCount: 5,
    providerUsed: "openalex",
  });
  const yearRows = repo.db.select().from(venueYearCoverage).all();
  expect(
    yearRows.find((row) => row.year === 2025),
  ).toMatchObject({ status: "failed" });
  expect(
    yearRows.find((row) => row.year === 2026),
  ).toMatchObject({ status: "complete", totalScanned: 50 });
});

it("records accurate partial status when one annual slice completes and another fails", async () => {
  const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
  const sourceId = String(venue.connectorConfig.sourceId);
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    if (url.hostname === "api.crossref.org")
      return Response.json({ message: { "total-results": 0, items: [] } });
    if (url.hostname === "api.openalex.org") {
      const filter = url.searchParams.get("filter") ?? "";
      if (filter.includes("publication_year:2025-2025"))
        return Response.json({
          results: [
            oaWork(sourceId, "Replication study with synthetic inputs", 2025),
          ],
          meta: { count: 1, next_cursor: null },
        });
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 404 });
  });
  const ticket = enqueueBackfill(repo, {
    mode: "exhaustive_venue_sweep",
    venueIds: [venue.id],
    yearFrom: 2025,
    yearTo: 2026,
    useLlm: false,
  });
  await vi.waitFor(
    () =>
      expect(getJob(repo, ticket.jobId)).toMatchObject({
        status: "succeeded",
      }),
    { timeout: 3000, interval: 10 },
  );
  const progress = getJob(repo, ticket.jobId)!;
  expect(progress.partial).toBe(true);
  expect(progress.inserted).toBe(1);
  expect(progress.failedVenues).toHaveLength(1);
  expect(progress.failedVenues[0]).toMatchObject({ abbr: "KDD" });
  expect(coverageFor("KDD")).toMatchObject({
    status: "partial",
    yearsCovered: "2025",
    totalScanned: 1,
    matchedCount: 1,
  });
  expect(
    repo.db
      .select()
      .from(venueYearCoverage)
      .all()
      .map((row) => [row.year, row.status])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
  ).toEqual([
    [2025, "complete"],
    [2026, "failed"],
  ]);
});

it("paginates a whole annual venue sweep past the old page cap", async () => {
  const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
  const sourceId = String(venue.connectorConfig.sourceId);
  let calls = 0;
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    expect(url.hostname).toBe("api.openalex.org");
    calls++;
    return Response.json({
      results: [
        oaWork(
          sourceId,
          `Replication study batch ${calls}`,
          2015,
          `page-${calls}`,
        ),
      ],
      meta:
        calls < 12
          ? { count: 12, next_cursor: `cursor-${calls + 1}` }
          : { count: 12 },
    });
  });
  const result = await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [venue.id],
    yearFrom: 2015,
    yearTo: 2015,
    useLlm: false,
  });
  expect(calls).toBe(12);
  expect(result.inserted).toBe(12);
  expect(coverageFor("KDD")).toMatchObject({
    status: "complete",
    yearsCovered: "2015",
    totalScanned: 12,
  });
});

it("pages single-year conference sweeps past the previous twenty-page cap", async () => {
  const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
  let calls = 0;
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    expect(url.hostname).toBe("api.crossref.org");
    const offset = Number(url.searchParams.get("offset") ?? 0);
    calls++;
    return Response.json({
      message: {
        "total-results": 21,
        items: [
          {
            DOI: `10.1145/fixture.${offset}`,
            title: ["Replication study with synthetic inputs"],
            type: "proceedings-article",
            "container-title": [
              "Proceedings of the 21st ACM SIGKDD Conference on Knowledge Discovery and Data Mining",
            ],
            issued: { "date-parts": [[2015]] },
          },
        ],
      },
    });
  });
  const page = await fetchCrossrefVenueSweep(venue, {
    fromDate: "2015-01-01",
    untilDate: "2015-12-31",
  });
  expect(calls).toBe(21);
  expect(page.partial).toBe(false);
  expect(page.candidates).toHaveLength(21);
});

it("keeps explicit direction_slices mode as a direction query backfill", async () => {
  const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
  const sourceId = String(venue.connectorConfig.sourceId);
  const direction = replicationDirection();
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    requests.push(url.searchParams.get("filter") ?? "");
    return Response.json({
      results: [
        oaWork(sourceId, "Replication study with synthetic inputs", 2025),
      ],
      meta: { count: 1, next_cursor: null },
    });
  });
  const planned = planSlices(
    {
      mode: "direction_slices",
      venueIds: [venue.id],
      directionIds: [direction.id],
      yearFrom: 2025,
      yearTo: 2025,
      includeClassics: false,
    },
    [direction],
    "2026-12-17",
    [venue],
  );
  expect(planned.every((slice) => slice.directionId === direction.id)).toBe(
    true,
  );
  const result = await runInline(repo, {
    stream: "backfill",
    mode: "direction_slices",
    venueIds: [venue.id],
    directionIds: [direction.id],
    yearFrom: 2025,
    yearTo: 2025,
    includeClassics: false,
    useLlm: false,
  });
  expect(result.inserted).toBe(1);
  expect(requests.some((filter) => filter.includes("publication_year:2025"))).toBe(
    true,
  );
});

it("resumes a pending legacy historical job at its checkpoint and deduplicates results", async () => {
  const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
  const sourceId = String(venue.connectorConfig.sourceId);
  const direction = replicationDirection();
  const existingWork = oaWork(
    sourceId,
    "Replication study with synthetic inputs",
    2025,
    "existing",
  );
  const uniqueKey = computeUniqueKey({
    doi: existingWork.doi,
    title: existingWork.display_name,
  });
  const existingId = "legacy-existing-item";
  repo.db
    .insert(radarItems)
    .values({
      id: existingId,
      uniqueKey,
      title: existingWork.display_name,
      authors: ["Sample Author"],
      abstract: "A replication study compares the experiments.",
      publishedAt: existingWork.publication_date,
      doi: existingWork.doi,
      externalUrl: `https://doi.org/${existingWork.doi}`,
      venueId: venue.id,
      matchedDirectionIds: [direction.id],
    })
    .run();
  repo.db
    .insert(radarEntries)
    .values({
      radarItemId: existingId,
      stream: "backfill",
      day: "2026-12-16",
      publicationDate: existingWork.publication_date,
      score: 80,
      directionIds: [direction.id],
      recommendReason: "fixture",
    })
    .run();

  const filters: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    filters.push(url.searchParams.get("filter") ?? "");
    return Response.json({
      results: [
        existingWork,
        oaWork(
          sourceId,
          "Further evidence from replication study logs",
          2025,
          "resumed-new",
        ),
      ],
      meta: { count: 2, next_cursor: null },
    });
  });
  const jobId = "legacy-historical-job";
  const legacySlice = (year: number) => ({
    directionId: direction.id,
    yearFrom: year,
    yearTo: year,
    sourceIds: [sourceId],
    venueIds: [venue.id],
    query: "replication study",
    sort: "cited_by_count:desc" as const,
    label: `KDD · ${year}`,
  });
  const asOf = database.shanghaiDay();
  repo.db
    .insert(jobs)
    .values({
      id: jobId,
      kind: "fetch",
      status: "pending",
      runAt: new Date().toISOString(),
      payload: {
        v: 3,
        scope: "radar",
        key: "legacy-historical-key",
        stream: "backfill",
        input: {
          stream: "backfill",
          venueIds: [venue.id],
          yearFrom: 2015,
          yearTo: 2025,
          includeClassics: false,
          limitPerSlice: 50,
        },
        asOf,
        plan: {
          venueIds: [venue.id],
          directionIds: [direction.id],
          followed: false,
          sourceIds: [sourceId],
          slices: [legacySlice(2015), legacySlice(2025)],
        },
        checkpoint: { index: 1 },
        progress: {
          jobId,
          stream: "backfill",
          status: "pending",
          phase: "queued",
          completedVenues: 1,
          totalVenues: 2,
          currentVenue: null,
          scanned: 1,
          filtered: 0,
          scored: 1,
          inserted: 1,
          duplicates: 0,
          updated: 0,
          failedVenues: [],
          partial: false,
          updatedAt: new Date().toISOString(),
          lastError: null,
          result: null,
        },
        stats: initialStats(),
        leaseUntil: null,
        partial: false,
        result: null,
      },
      attempts: 0,
    })
    .run();
  startJobRunner(repo);
  await vi.waitFor(
    () => expect(getJob(repo, jobId)).toMatchObject({ status: "succeeded" }),
    { timeout: 3000, interval: 10 },
  );
  expect(filters.length).toBeGreaterThan(0);
  expect(
    filters.every(
      (filter) =>
        filter.includes("publication_year:2025") &&
        !filter.includes("publication_year:2015"),
    ),
  ).toBe(true);
  expect(repo.listRadar()).toHaveLength(2);
  expect(
    repo.listRadar().filter((item) => item.uniqueKey === uniqueKey),
  ).toHaveLength(1);
  expect(
    repo.db.select().from(venueCoverage).all().some((row) => row.venueId === venue.id),
  ).toBe(false);
});

it("normalizes historical month or year precision dates so year filtering stays 200", async () => {
  const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
  const direction = replicationDirection();
  const rows = [
    { id: "month-date", publishedAt: "2025-12", publicationDate: "2025-12" },
    { id: "year-date", publishedAt: "2025", publicationDate: "2025" },
  ];
  for (const row of rows) {
    repo.db
      .insert(radarItems)
      .values({
        id: row.id,
        uniqueKey: `title:${row.id}`,
        title: `Historical record ${row.id}`,
        authors: [],
        publishedAt: row.publishedAt,
        externalUrl: `https://example.org/${row.id}`,
        venueId: venue.id,
      })
      .run();
    repo.db
      .insert(radarEntries)
      .values({
        radarItemId: row.id,
        stream: "backfill",
        day: "2026-12-17",
        publicationDate: row.publicationDate,
        score: 80,
        directionIds: [direction.id],
        recommendReason: "fixture",
      })
      .run();
  }
  const response = await radarFeedRoute(
    new Request("http://localhost/api/radar?stream=backfill&year=2025"),
  );
  expect(response.status).toBe(200);
  const items = (await response.json()) as Array<{
    id: string;
    publishedAt: string | null;
    publicationDate?: string | null;
  }>;
  expect(items.map((item) => item.id).sort()).toEqual([
    "month-date",
    "year-date",
  ]);
  expect(items.find((item) => item.id === "month-date")).toMatchObject({
    publishedAt: "2025-12-01",
    publicationDate: "2025-12-01",
  });
  expect(items.find((item) => item.id === "year-date")).toMatchObject({
    publishedAt: null,
    publicationDate: "2025",
  });
});

function stubOpenAlexByYear(
  byYear: Record<number, Array<Record<string, unknown>>>,
  requests: URL[] = [],
) {
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    requests.push(url);
    if (url.hostname === "api.crossref.org")
      return Response.json({ message: { "total-results": 0, items: [] } });
    if (url.hostname === "api.openalex.org") {
      const match = /publication_year:(\d{4})(?:-(\d{4}))?/.exec(
        url.searchParams.get("filter") ?? "",
      );
      const year = Number(match?.[1] ?? 0);
      const works = byYear[year] ?? [];
      return Response.json({
        results: works,
        meta: { count: works.length, next_cursor: null },
      });
    }
    return new Response(null, { status: 404 });
  });
  return requests;
}

function legacyEvidence(venueId: string) {
  return repo.db
    .select()
    .from(venueCoverageLegacy)
    .all()
    .find((row) => row.venueId === venueId);
}

it("scans a cross-year legacy summary year by year without duplicating totals and preserves its evidence", async () => {
  const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
  const sourceId = String(venue.connectorConfig.sourceId);
  repo.db
    .insert(venueCoverage)
    .values({
      venueId: venue.id,
      status: "complete",
      yearsCovered: "2015-2016",
      totalScanned: 100,
      matchedCount: 20,
      providerUsed: "crossref",
      lastScannedAt: "2026-12-16T00:00:00.000Z",
    })
    .run();
  const requests = stubOpenAlexByYear({
    2015: [
      oaWork(sourceId, "Replication study legacy 2015 a", 2015, "legacy-2015-a"),
      oaWork(sourceId, "Replication study legacy 2015 b", 2015, "legacy-2015-b"),
    ],
    2016: [
      oaWork(sourceId, "Replication study legacy 2016 a", 2016, "legacy-2016-a"),
      oaWork(sourceId, "Replication study legacy 2016 b", 2016, "legacy-2016-b"),
      oaWork(sourceId, "Replication study legacy 2016 c", 2016, "legacy-2016-c"),
    ],
  });

  const first = await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [venue.id],
    yearFrom: 2015,
    yearTo: 2015,
    useLlm: false,
  });
  expect(first.inserted).toBe(2);
  expect(
    requests.some((url) =>
      url.searchParams.get("filter")?.includes("publication_year:2015-2015"),
    ),
  ).toBe(true);
  expect(coverageFor("KDD")).toMatchObject({
    status: "partial",
    yearsCovered: "2015",
    totalScanned: 2,
    matchedCount: 2,
    lastError: expect.stringContaining("2015-2016"),
  });
  expect(coverageFor("KDD").lastError).toContain("2016");
  expect(legacyEvidence(venue.id)).toMatchObject({
    status: "complete",
    yearsCovered: "2015-2016",
    totalScanned: 100,
    matchedCount: 20,
  });
  expect(
    repo.db
      .select()
      .from(venueYearCoverage)
      .all()
      .filter((row) => row.venueId === venue.id)
      .map((row) => [row.year, row.status, row.totalScanned]),
  ).toEqual([[2015, "complete", 2]]);

  const second = await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [venue.id],
    yearFrom: 2016,
    yearTo: 2016,
    useLlm: false,
  });
  expect(second.inserted).toBe(3);
  expect(coverageFor("KDD")).toMatchObject({
    status: "complete",
    yearsCovered: "2015-2016",
    totalScanned: 5,
    matchedCount: 5,
    lastError: null,
  });
  expect(legacyEvidence(venue.id)).toMatchObject({
    status: "complete",
    yearsCovered: "2015-2016",
    totalScanned: 100,
  });
});

it.each(["partial", "failed"] as const)(
  "preserves old single-year %s coverage evidence while scanning another year and keeps it retryable",
  async (oldStatus) => {
    const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
    const sourceId = String(venue.connectorConfig.sourceId);
    const oldError = oldStatus === "partial" ? "旧 2026 分页未完成" : "旧 2026 检索失败";
    repo.db
      .insert(venueCoverage)
      .values({
        venueId: venue.id,
        status: oldStatus,
        yearsCovered: "2026",
        totalScanned: 50,
        matchedCount: 5,
        providerUsed: "openalex",
        lastScannedAt: "2026-12-16T00:00:00.000Z",
        lastError: oldError,
      })
      .run();
    stubOpenAlexByYear({
      2025: [
        oaWork(sourceId, "Replication study 2025 a", 2025, "legacy-2025-a"),
        oaWork(sourceId, "Replication study 2025 b", 2025, "legacy-2025-b"),
      ],
      2026: [
        oaWork(sourceId, "Replication study 2026 retry a", 2026, "retry-2026-a"),
        oaWork(sourceId, "Replication study 2026 retry b", 2026, "retry-2026-b"),
        oaWork(sourceId, "Replication study 2026 retry c", 2026, "retry-2026-c"),
      ],
    });
    await runInline(repo, {
      stream: "backfill",
      mode: "exhaustive_venue_sweep",
      venueIds: [venue.id],
      yearFrom: 2025,
      yearTo: 2025,
      useLlm: false,
    });
    const rowsAfter2025 = repo.db
      .select()
      .from(venueYearCoverage)
      .all()
      .filter((row) => row.venueId === venue.id)
      .sort((a, b) => a.year - b.year);
    expect(rowsAfter2025.map((row) => [row.year, row.status])).toEqual([
      [2025, "complete"],
      [2026, oldStatus],
    ]);
    expect(rowsAfter2025.find((row) => row.year === 2026)).toMatchObject({
      totalScanned: 50,
      matchedCount: 5,
      lastError: oldError,
    });
    expect(coverageFor("KDD")).toMatchObject({
      status: "partial",
      totalScanned: 52,
      matchedCount: 7,
      lastError: expect.stringContaining(oldError),
    });
    expect(legacyEvidence(venue.id)).toMatchObject({
      status: oldStatus,
      yearsCovered: "2026",
      totalScanned: 50,
      lastError: oldError,
    });

    const retried = await runInline(repo, {
      stream: "backfill",
      mode: "exhaustive_venue_sweep",
      venueIds: [venue.id],
      yearFrom: 2026,
      yearTo: 2026,
      useLlm: false,
    });
    expect(retried.inserted).toBe(3);
    expect(
      repo.db
        .select()
        .from(venueYearCoverage)
        .all()
        .find((row) => row.venueId === venue.id && row.year === 2026),
    ).toMatchObject({
      status: "complete",
      totalScanned: 3,
      matchedCount: 3,
      lastError: null,
    });
    expect(coverageFor("KDD")).toMatchObject({
      status: "complete",
      yearsCovered: "2025-2026",
      totalScanned: 5,
      matchedCount: 5,
      lastError: null,
    });
    expect(legacyEvidence(venue.id)).toMatchObject({
      status: oldStatus,
      totalScanned: 50,
    });
  },
);

it("keeps unknown-year legacy partial evidence without guessing a year", async () => {
  const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
  const sourceId = String(venue.connectorConfig.sourceId);
  repo.db
    .insert(venueCoverage)
    .values({
      venueId: venue.id,
      status: "partial",
      yearsCovered: "",
      totalScanned: 7,
      matchedCount: 2,
      providerUsed: "openalex",
      lastError: "旧记录无法定位年份",
    })
    .run();
  stubOpenAlexByYear({
    2025: [oaWork(sourceId, "Replication study 2025 only", 2025, "unknown-2025")],
  });
  await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [venue.id],
    yearFrom: 2025,
    yearTo: 2025,
    useLlm: false,
  });
  expect(
    repo.db
      .select()
      .from(venueYearCoverage)
      .all()
      .filter((row) => row.venueId === venue.id)
      .map((row) => [row.year, row.status]),
  ).toEqual([[2025, "complete"]]);
  expect(coverageFor("KDD")).toMatchObject({
    status: "partial",
    yearsCovered: "2025",
    totalScanned: 1,
    matchedCount: 1,
  });
  expect(coverageFor("KDD").lastError).toContain("旧台账年份未知");
  expect(coverageFor("KDD").lastError).toContain("旧记录无法定位年份");
  expect(legacyEvidence(venue.id)).toMatchObject({
    status: "partial",
    yearsCovered: "",
    totalScanned: 7,
  });
});

it("re-checks explicit current-year and single-venue refresh while reusing verified historical years", async () => {
  const venue = repo.listVenues().find((row) => row.abbr === "KDD")!;
  const sourceId = String(venue.connectorConfig.sourceId);
  const now = "2026-12-16T00:00:00.000Z";
  vi.setSystemTime(now);
  const yearRows = [
    {
      venueId: venue.id,
      year: 2025,
      status: "complete" as const,
      yearsCovered: "2025",
      totalScanned: 4,
      matchedCount: 1,
      providerUsed: "openalex",
      lastScannedAt: now,
      updatedAt: now,
    },
    {
      venueId: venue.id,
      year: 2026,
      status: "complete" as const,
      yearsCovered: "2026",
      totalScanned: 5,
      matchedCount: 2,
      providerUsed: "openalex",
      lastScannedAt: now,
      updatedAt: now,
    },
  ];
  for (const row of yearRows) repo.db.insert(venueYearCoverage).values(row).run();
  repo.db
    .insert(venueCoverage)
    .values({
      venueId: venue.id,
      status: "complete",
      yearsCovered: "2025-2026",
      totalScanned: 9,
      matchedCount: 3,
      providerUsed: "openalex",
      lastScannedAt: now,
      updatedAt: now,
    })
    .run();

  const requests = stubOpenAlexByYear({
    2025: [oaWork(sourceId, "Replication study refreshed 2025", 2025, "refresh-2025")],
    2026: [oaWork(sourceId, "Replication study refreshed 2026", 2026, "refresh-2026")],
  });
  const current = await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [venue.id],
    yearFrom: 2026,
    yearTo: 2026,
    useLlm: false,
  });
  expect(current.inserted).toBe(1);
  expect(
    requests.some((url) =>
      url.searchParams.get("filter")?.includes("publication_year:2026-2026"),
    ),
  ).toBe(true);
  expect(coverageFor("KDD")).toMatchObject({
    status: "complete",
    yearsCovered: "2025-2026",
    totalScanned: 5,
    matchedCount: 2,
  });

  const beforeHistorical = requests.length;
  const historical = await runInline(repo, {
    stream: "backfill",
    mode: "exhaustive_venue_sweep",
    venueIds: [venue.id],
    yearFrom: 2025,
    yearTo: 2025,
    useLlm: false,
  });
  expect(historical.inserted).toBe(0);
  expect(requests.length).toBe(beforeHistorical);
  expect(
    repo.db
      .select()
      .from(venueYearCoverage)
      .all()
      .find((row) => row.venueId === venue.id && row.year === 2025),
  ).toMatchObject({ status: "complete", totalScanned: 4 });

  const single = await runInline(repo, {
    stream: "backfill",
    mode: "single_venue",
    venueIds: [venue.id],
    yearFrom: 2025,
    yearTo: 2025,
    useLlm: false,
  });
  expect(single.inserted).toBe(1);
  expect(
    requests.some((url) =>
      url.searchParams.get("filter")?.includes("publication_year:2025-2025"),
    ),
  ).toBe(true);
  expect(
    repo.db
      .select()
      .from(venueYearCoverage)
      .all()
      .find((row) => row.venueId === venue.id && row.year === 2025),
  ).toMatchObject({
    status: "complete",
    totalScanned: 1,
    matchedCount: 1,
  });
});
