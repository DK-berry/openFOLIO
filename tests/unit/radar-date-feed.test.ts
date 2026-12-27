import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openRepository, type Repository } from "@/server/db";
import { getBackfillStatus } from "@/server/analytics/backfill-status";
import { radarFeedSource, type RadarFeedFilters } from "@/server/db/radar-feed";
import { radarEntries, radarItems, scholars } from "@/server/db/schema";

let dir: string, repo: Repository;
const scope = { stream: "backfill", status: "new" } as const;
const dates: [string | null, string | null][] = [
  [null, null], [null, " 2024-01-01 "], ["", " 2024 "], ["   ", "2024-01-02"],
  [" 2024-04-01", "2021"], ["2024-QX", "2021"], ["wrong", "2024"],
  ["2024-01-01", "2024"], ["2024-01-01", "2025"], ["2024-01-01", null],
  ["2023-12-31", null], ["2025-01-01", null], ["2024\uffff", null],
  ["2024😀", null], ["20242", null], ["\t", "2024"], [" ", "2029"],
];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "date-feed-"));
  repo = openRepository(join(dir, "feed.sqlite"), { bare: true });
  repo.client.transaction(() => {
    dates.forEach(([publicationDate, publishedAt], i) => {
      const id = "paper-" + i;
      repo.db.insert(radarItems).values({
        id, title: id, uniqueKey: id, publishedAt, abstract: "", authors: ["Ada Smith"],
        externalUrl: "https://example.org", aiScore: 75,
      }).run();
      repo.db.insert(radarEntries).values({
        id, radarItemId: id, stream: "backfill", day: "2025-01-02",
        publicationDate, score: 75, recommendReason: "",
        directionIds: i % 2 ? ["other"] : ["chosen", "other", "chosen"],
      }).run();
    });
  })();
});

afterEach(() => {
  vi.restoreAllMocks();
  if (repo.isOpen()) repo.close();
  rmSync(dir, { recursive: true, force: true });
});

it("retains original dirty date membership and stable tiebreaks across cursor boundaries", () => {
  const range = [1, 2, 3, 5, 7, 8, 9, 14];
  const cases: [Partial<RadarFeedFilters>, number[]][] = [
    [{ year: "2024" }, range],
    [{ yearFrom: 2023, yearTo: 2025 }, [...range, 10, 11, 12, 13]],
    [{ years: [2023, 2024] }, [...range, 4, 10, 12, 13]],
    [{ yearTo: 2024 }, [...range, 4, 10, 15, 16]],
  ];
  for (const [filter, expected] of cases) {
    const input = { ...scope, ...filter };
    const full = repo.radarFeed.page(input).items.map((item) => item.id);
    expect(full.toSorted(), JSON.stringify(filter)).toEqual(expected.map((i) => "paper-" + i).sort());
    expect(repo.radarFeed.count(input, true, true)).toMatchObject({
      total: full.length, statuses: { new: full.length },
    });
    const paged: string[] = [];
    let cursor;
    do {
      const page = repo.radarFeed.page(input, 2, cursor);
      paged.push(...page.items.map((item) => item.id));
      cursor = page.next;
    } while (cursor && paged.length <= dates.length);
    expect(paged).toEqual(full);
  }
});

it("uses the same year membership in the histogram and the feed after upgrading a legacy view", () => {
  repo.client.exec(`
    UPDATE radar_feed_facts SET effective_date=coalesce(nullif(publication_date,''),published_at);
    UPDATE read_model_revision SET initialized=1;
  `);
  repo.close();
  repo = openRepository(join(dir, "feed.sqlite"), { bare: true });
  for (const [args, filters] of [
    [{ year: "2024" }, { year: "2024" }],
    [{ yearFrom: "2023", yearTo: "2025" }, { yearFrom: 2023, yearTo: 2025 }],
    [{ years: "2023,2024" }, { years: [2023, 2024] }],
  ] as [Record<string, string>, Partial<RadarFeedFilters>][]) {
    const count = repo.radarFeed.count({ ...scope, ...filters }).total;
    expect(getBackfillStatus(repo, args).total).toBe(count);
  }
});

it("uses both date bounds of feed_date for single years, ranges and discrete years", () => {
  for (const filter of [{ year: "2024" }, { yearFrom: 2023, yearTo: 2025 }, { years: [2022, 2024] }]) {
    const { from, where } = radarFeedSource({ ...scope, ...filter }, "2024-01-01");
    const plan = repo.db.all<{ detail: string }>(
      sql`EXPLAIN QUERY PLAN SELECT count(*),sum(i.score) FROM ${from} ${where}`,
    );
    expect(plan.map((p) => p.detail).join("\n")).toMatch(/feed_date .*effective_date>\? AND effective_date<\?/);
  }
});

it("starts a direction-only filter with distinct postings and preserves all category counts", () => {
  const filter = { ...scope, directionId: "chosen" };
  const { from, where } = radarFeedSource(filter, "2024-01-01");
  const plan = repo.db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN SELECT i.id FROM ${from} ${where}`);
  expect(plan[0].detail).toMatch(/PRIMARY KEY .*stream=\? AND direction_id=\?/);
  expect(plan[1].detail).toContain("stream=? AND id=?");
  expect(repo.radarFeed.count(filter, true).directions).toEqual([
    { id: "chosen", count: 9 }, { id: "other", count: 9 },
  ]);
  expect(repo.radarFeed.page(filter, 20).items).toHaveLength(9);
});

it("shares history and scholar lookups across pages and isolates rolled-back and external changes", () => {
  repo.db.insert(scholars).values({ id: "s", displayName: "Ada Smith", openAlexId: "A9", affiliation: "Lab" }).run();
  const prepare = vi.spyOn(repo.client, "prepare");
  const first = repo.radarFeed.page(scope, 2);
  expect(first.items[0].authorProfiles?.[0].affiliation).toBe("Lab");
  prepare.mockClear();
  const second = repo.radarFeed.page(scope, 2, first.next);
  expect(second.items[0].authorProfiles?.[0].affiliation).toBe("Lab");
  expect(prepare.mock.calls.map(([query]) => query).join("\n")).not.toMatch(/FROM "scholars"|WITH history AS/i);
  repo.client.exec("BEGIN; UPDATE scholars SET affiliation='temporary'");
  expect(repo.radarFeed.page(scope, 2).items[0].authorProfiles?.[0].affiliation).toBe("temporary");
  repo.client.exec("ROLLBACK");
  const other = new Database(join(dir, "feed.sqlite"));
  try {
    other.exec("UPDATE scholars SET affiliation='new lab'");
    expect(repo.radarFeed.page(scope, 2).items[0].authorProfiles?.[0].affiliation).toBe("new lab");
    other.exec("UPDATE radar_items SET triage_status='saved' WHERE id='paper-1'");
    expect(repo.radarFeed.page(scope, 2).meta.savedCount).toBe(1);
  } finally {
    other.close();
  }
});
