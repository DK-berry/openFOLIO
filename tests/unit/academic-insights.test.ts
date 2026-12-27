import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AuthorProfile } from "@/shared";
import { openRepository, type Repository } from "@/server/db";
import {
  directions,
  papers,
  radarEntries,
  radarItems,
  scholars,
  venues,
} from "@/server/db/schema";
import { getInsights } from "@/server/analytics/insights";

let repo: Repository;
beforeEach(() => {
  // The fixtures cover the 2024–2026 three-year window.
  vi.setSystemTime("2026-12-22T12:00:00+08:00");
  repo = openRepository(":memory:");
});
afterEach(() => {
  repo.close();
  vi.useRealTimers();
});

function venue(id: string, type: "conference" | "journal" = "conference") {
  repo.db
    .insert(venues)
    .values({
      id,
      abbr: id==="archive"?"ARCH":id==="jds"?"JDS":id.toUpperCase(),
      fullName:
        id === "archive"
          ? "Open Archive"
          : "Open Research Series 13",
      kind: type,
      rankSystem: "ccf",
      rankValue: "A",
      connectorType: "dblp",
      connectorConfig: {},
    })
    .run();
}

function item(id: string, data: Partial<typeof radarItems.$inferInsert> = {}) {
  repo.db
    .insert(radarItems)
    .values({
      id,
      title: id,
      uniqueKey: `title:${id}`,
      venueId: "archive",
      externalUrl: "https://example.org",
      publishedAt: "2024-06-01",
      ...data,
    })
    .run();
}

function entry(
  id: string,
  data: Partial<typeof radarEntries.$inferInsert> = {},
) {
  repo.db
    .insert(radarEntries)
    .values({
      radarItemId: id,
      stream: "latest",
      day: "2026-01-01",
      publicationDate: "2025-06-12",
      score: 70,
      recommendReason: "",
      ...data,
    })
    .run();
}

it("counts a work once across streams and excludes dismissed records", () => {
  venue("archive");
  for (const id of ["valid", "wrong-source"]) {
    item(id, {
      triageStatus: id === "valid" ? "new" : "dismissed",
    });
    entry(id);
    entry(id, { stream: "backfill", publicationDate: "2025" });
  }

  const result = getInsights(repo);
  expect(result.summary.paperCount).toBe(1);
  expect(result.venues[0]).toMatchObject({
    abbr: "ARCH",
    totalCount: 1,
    recent3Count: 1,
    byYear: { "2025": 1 },
    papers: [{ id: "valid", year: 2025 }],
  });
  expect(result.venueYearMatrix.rows[0]?.counts[25]).toBe(1);
});

it("uses entry years and direction assignments, including older radar and standalone saved works", () => {
  venue("archive");
  venue("jds", "journal");
  repo.db
    .insert(directions)
    .values({
      id: "learning",
      slug: "learning",
      name: "Learning",
      color: "#0066cc",
      weight: 1,
      rubricPrompt: "",
    })
    .run();
  item("old", { publishedAt: "2023-05-17", matchedDirectionIds: ["learning"] });
  item("current", { publishedAt: "2024", venueId: "jds" });
  entry("current", { publicationDate: "2026", directionIds: ["learning"] });
  entry("current", {
    stream: "backfill",
    publicationDate: null,
    directionIds: ["writing"],
  });
  item("dismissed", { triageStatus: "dismissed" });
  item("out-of-range", { publishedAt: "1999-01-01" });
  item("unclassified", { venueId: null });
  for (const id of ["old", "dismissed", "standalone"]) {
    repo.db
      .insert(papers)
      .values({
        id: `saved-${id}`,
        title: `saved ${id}`,
        uniqueKey: `title:${id}`,
        externalUrl: "https://example.org",
        publishedAt: "2024-07-06",
        metadata: { venueId: "jds" },
        directionIds: ["saved"],
      })
      .run();
  }

  expect(getInsights(repo).summary).toMatchObject({
    paperCount: 4,
    venueCount: 2,
    recent3Share: 0.75,
  });
  expect(getInsights(repo, { yearRange: "recent3" }).summary.paperCount).toBe(
    3,
  );
  expect(
    getInsights(repo, { yearRange: "pre2024", venueType: "conference" })
      .venues[0],
  ).toMatchObject({
    abbr: "ARCH",
    totalCount: 1,
    byYear: { "2023": 1 },
    recent3Count: 0,
  });
  expect(
    getInsights(repo, { directionId: "learning", venueType: "conference" })
      .summary.paperCount,
  ).toBe(1);
  expect(
    getInsights(repo, {
      directionId: "learning",
      venueType: "journal",
      yearRange: "2026",
    }).venues[0],
  ).toMatchObject({
    abbr: "JDS",
    totalCount: 1,
    byYear: { "2026": 1 },
    byDirection: [
      { directionId: "learning", name: "Learning", count: 1 },
      { directionId: "writing", count: 1 },
    ],
  });
  expect(
    getInsights(repo, { directionId: "writing", q: "unrelated" }).summary
      .paperCount,
  ).toBe(0);
  expect(
    getInsights(repo, { q: "Open Research Series 13" }).summary.paperCount,
  ).toBe(2);
});

function author(
  name: string,
  openAlexId: string | null = null,
  affiliation: string | null = null,
): AuthorProfile {
  return {
    name,
    openAlexId,
    affiliation,
    position: "middle",
    isCorresponding: false,
    orcid: null,
  };
}

it("reconciles case, accents and OpenAlex aliases and returns exact author-by-venue counts", () => {
  venue("archive");
  venue("jds", "journal");
  repo.db
    .insert(scholars)
    .values([
      {
        openAlexId: "A101",
        displayName: "José Rivera",
        displayNameZh: "何塞",
        affiliation: "Folio University",
        followedAt: "2026-01-01T00:00:00Z",
      },
      {
        openAlexId: "A202",
        displayName: "No Publications",
        followedAt: "2026-01-01T00:00:00Z",
      },
    ])
    .run();
  item("2019-archive", {
    publishedAt: "2019-07-12",
    authors: ["  JOSE  RIVERA ", "Lina Park"],
  });
  item("2024-archive", {
    authors: ["Lina Park", "Pepe Rivera", "José Rivera"],
    authorProfiles: [
      author("Lina Park", "A303", "Design Institute"),
      author("Pepe Rivera", "https://openalex.org/a101"),
      author("José Rivera", "A101"),
    ],
  });
  item("2026-jds", { publishedAt: "2026", venueId: "jds", authors: ["何塞"] });

  const result = getInsights(repo);
  expect(result.scholars[0]).toMatchObject({
    openAlexId: "A101",
    name: "José Rivera",
    affiliation: "Folio University",
    isFollowed: true,
    totalCount: 3,
    firstAuthorCount: 2,
    lastAuthorCount: 2,
    venueCount: 2,
    activeFrom: 2019,
    activeTo: 2026,
    byYear: { "2019": 1, "2024": 1, "2026": 1 },
    byVenue: [
      {
        venueId: "archive",
        venueAbbr: "ARCH",
        venueName: "Open Archive",
        venueType: "conference",
        count: 2,
      },
      {
        venueId: "jds",
        venueAbbr: "JDS",
        venueName: "Open Research Series 13",
        venueType: "journal",
        count: 1,
      },
    ],
  });
  expect(result.scholars[1]).toMatchObject({
    openAlexId: "A303",
    totalCount: 2,
    firstAuthorCount: 1,
    lastAuthorCount: 1,
  });
  expect(result.scholarVenueMatrix.rows).toEqual([
    { scholarId: "A101", counts: [2, 1] },
    { scholarId: "A303", counts: [2, 0] },
  ]);
  expect(
    getInsights(repo, { scholarScope: "followed" }).scholarVenueMatrix.rows,
  ).toEqual([
    { scholarId: "A101", counts: [2, 1] },
    { scholarId: "A202", counts: [0, 0] },
  ]);
  expect(
    getInsights(repo, { q: " PEPE " }).scholars.map(({ id }) => id),
  ).toEqual(["A101"]);
  expect(
    getInsights(repo, { q: "folio university", yearRange: "2026" }).summary
      .paperCount,
  ).toBe(1);
});

it("keeps explicitly identified namesakes distinct", () => {
  venue("archive");
  item("coauthors", {
    authors: ["Lee Kim", "Lee Kim"],
    authorProfiles: [author("Lee Kim", "A501"), author("Lee Kim", "A502")],
  });
  expect(getInsights(repo).scholars).toMatchObject([
    {
      openAlexId: "A501",
      totalCount: 1,
      firstAuthorCount: 1,
      lastAuthorCount: 0,
    },
    {
      openAlexId: "A502",
      totalCount: 1,
      firstAuthorCount: 0,
      lastAuthorCount: 1,
    },
  ]);
});

it("serves a 12,922-work warm snapshot under 20 ms and invalidates in-place edits", () => {
  venue("archive");
  repo.db.transaction(() => {
    for (let i = 0; i < 12_922; i++) {
      item(`work-${i}`, {
        authors: [`Author ${i % 400}`, "Coauthor"],
        publishedAt: "2026-07-06",
      });
      entry(`work-${i}`, { publicationDate: null });
    }
  });
  const cold = getInsights(repo);
  expect(cold.summary.paperCount).toBe(12_922);
  const samples: number[] = [];
  for (let i = 0; i < 40; i++) {
    const start = performance.now();
    const warm = getInsights(repo);
    samples.push(performance.now() - start);
    expect(warm).toBe(cold);
  }
  const p95 = samples.toSorted((a, b) => a - b)[37]!;
  console.info(`12,922-work snapshot warm p95: ${p95.toFixed(3)} ms`);
  expect(p95).toBeLessThan(20);
  repo.db
    .update(radarItems)
    .set({ triageStatus: "dismissed" })
    .where(eq(radarItems.id, "work-0"))
    .run();
  expect(getInsights(repo).summary.paperCount).toBe(12_921);
  repo.db
    .update(radarEntries)
    .set({ publicationDate: "2023" })
    .where(eq(radarEntries.radarItemId, "work-1"))
    .run();
  expect(getInsights(repo, { yearRange: "pre2024" }).summary.paperCount).toBe(
    1,
  );
  repo.db
    .insert(scholars)
    .values({
      openAlexId: "A904",
      displayName: "Coauthor",
      followedAt: "2026-01-01T00:00:00Z",
    })
    .run();
  expect(getInsights(repo).scholars[0]).toMatchObject({
    openAlexId: "A904",
    isFollowed: true,
  });
  repo.db
    .update(scholars)
    .set({ followedAt: null })
    .where(eq(scholars.openAlexId, "A904"))
    .run();
  expect(getInsights(repo, { scholarScope: "followed" }).scholars).toEqual([]);
}, 20_000);

it("invalidates a snapshot after a separate SQLite connection commits", () => {
  const dir = mkdtempSync(join(tmpdir(), "folio-insights-unit-"));
  const filename = join(dir, "fixture.sqlite");
  const reader = openRepository(filename);
  const writer = openRepository(filename);
  try {
    expect(getInsights(reader).summary.paperCount).toBe(0);
    writer.db
      .insert(radarItems)
      .values({
        id: "new",
        uniqueKey: "title:new",
        title: "New",
        publishedAt: "2026-02-05",
        externalUrl: "https://example.org",
      })
      .run();
    expect(getInsights(reader).summary.paperCount).toBe(1);
  } finally {
    writer.close();
    reader.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
