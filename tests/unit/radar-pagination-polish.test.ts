import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/radar/route";
import { GET as getCounts } from "@/app/api/radar/counts/route";
import { parseEditorialAbstract } from "@/components/triage/editorial-abstract";
import { parsePaperStory } from "@/components/triage/story-parser";
import {
  resolveSwipeIndex,
  swipeWindow,
} from "@/components/triage/swipe-window";
import { repository, shanghaiDay } from "@/server/db";
import { radarFeedSource } from "@/server/db/radar-feed";
import { radarList } from "@/shared";
import { decodeHtmlEntities } from "@/shared/html-entities";
import { hasHighRadarMatch, isDegenerateRadarCopy } from "@/shared/radar-copy";
import { radarPageMeta } from "@/shared/radar-feed-contract";
import {
  fakeDigest,
  fakeTransfer,
  fixtureDigest,
  radarFixtureSize,
  seedRadarPolish,
} from "../fixtures/radar-polish";

const dir = mkdtempSync(join(tmpdir(), "folio-radar-unit-"));
let fixture: ReturnType<typeof seedRadarPolish>;

beforeAll(() => {
  vi.stubEnv("FOLIO_DB_PATH", join(dir, "radar.sqlite"));
  vi.stubEnv("FOLIO_DATA_DIR", dir);
  fixture = seedRadarPolish(repository());
});

afterAll(() => {
  repository().close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function page(query: string) {
  const response = await GET(
    new Request(`http://localhost/api/radar?${query}`),
  );
  const body = await response.text();
  expect(response.status, body.slice(0, 500)).toBe(200);
  return {
    rows: radarList.parse(JSON.parse(body)),
    bytes: Buffer.byteLength(body),
    meta: radarPageMeta.parse(
      JSON.parse(response.headers.get("X-Folio-Feed-Meta")!),
    ),
  };
}

it("pages the 12,918-row library in personalized order with no duplicates or gaps", async () => {
  const scope = "stream=all&status=new";
  const initial = await page(`${scope}&limit=40`);
  expect(initial.rows).toHaveLength(40);
  expect(initial.bytes).toBeLessThan(200_000);
  expect(initial.meta).toMatchObject({ pageSize: 40, hasMore: true });
  const legacy = await page(scope);
  expect(legacy.meta.total).toBeGreaterThan(12_700);
  expect(initial.meta.total).toBe(legacy.rows.length);
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const result = await page(
      `${scope}&limit=240${cursor ? `&cursor=${cursor}` : ""}`,
    );
    ids.push(...result.rows.map((row) => row.id));
    cursor = result.meta.nextCursor;
  } while (cursor);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toEqual(legacy.rows.map((row) => row.id));
  expect((await page("stream=all&limit=1")).meta.total).toBe(radarFixtureSize);
}, 60_000);

it("uses range, direction, venue, status, score and search filters before slicing", async () => {
  const { direction, venue } = fixture;
  const filters = `stream=backfill&yearFrom=2024&yearTo=2024&directionId=${direction.id}&venueId=${venue.id}&status=new&minScore=76`;
  const first = await page(
    `${filters}&fields=1&q=Pagination%20Institute&limit=40`,
  );
  expect(first.rows).toHaveLength(40);
  expect(first.meta.total).toBeGreaterThan(40);
  expect(
    first.rows.every(
      (item) =>
        item.venueId === venue.id &&
        item.publicationDate === "2024-12-01" &&
        item.matchedDirectionIds.includes(direction.id) &&
        item.triageStatus === "new" &&
        item.entryScore! >= 76,
    ),
  ).toBe(true);
  const { from, where } = radarFeedSource(
    { stream: "backfill", venueId: venue.id, status: "new", q: "practice" },
    shanghaiDay(),
  );
  const plan = repository().db.all<{ detail: string }>(
    sql`EXPLAIN QUERY PLAN SELECT i.id FROM ${from} ${where}`,
  );
  expect(plan.map((step) => step.detail).join("\n")).toMatch(
    /radar_venue_status/,
  );
  expect(plan.map((step) => step.detail).join("\n")).toMatch(
    /VIRTUAL TABLE INDEX/,
  );
  expect(
    (await page("stream=all&year=classic&limit=40")).rows.map((row) => row.id),
  ).toEqual(["item-00006"]);
  expect(
    (await page("stream=all&year=2024&limit=1&q=12918")).rows.map(
      (row) => row.id,
    ),
  ).toEqual(["item-12918"]);
  expect((await page("stream=all&limit=40&q=!!!")).rows).toEqual([]);
  expect(
    (
      await GET(
        new Request(
          `http://localhost/api/radar?stream=latest&limit=40&cursor=${first.meta.nextCursor}`,
        ),
      )
    ).status,
  ).toBe(400);
  const counts = await getCounts(
    new Request(
      "http://localhost/api/radar/counts?stream=latest&status=new&groupDirections=1",
    ),
  );
  expect(await counts.json()).toEqual({
    total: 45,
    directions: [{ id: direction.id, count: 22 }],
  });
});

it("holds preference weights constant across a dismissal between pages", async () => {
  const scope = "stream=backfill&status=new&limit=40";
  const first = await page(scope);
  const second = await page(`${scope}&cursor=${first.meta.nextCursor}`);
  const id = first.rows[0]!.id;
  try {
    repository().triage(id, "dismissed");
    const after = await page(`${scope}&cursor=${first.meta.nextCursor}`);
    expect(after.rows.map((row) => row.id)).toEqual(
      second.rows.map((row) => row.id),
    );
  } finally {
    repository().triage(id, "new");
  }
});

it("pages only low relevance within the current archive filters", async () => {
  const { direction, venue } = fixture;
  repository().db.run(sql`UPDATE radar_entries SET score = 64
    WHERE stream = 'backfill' AND radar_item_id BETWEEN 'item-00100' AND 'item-00200'`);
  const scope = `stream=backfill&year=2024&status=new&directionId=${direction.id}&venueId=${venue.id}&q=practice`;
  const all = await page(scope);
  const curated = await page(`${scope}&curated=1`);
  const expected = all.rows.filter((row) => row.entryScore! < 65);
  expect(expected.length).toBeGreaterThan(20);
  expect(curated.meta.lowCount).toBe(expected.length);

  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const result = await page(
      `${scope}&relevance=low&limit=20${cursor ? `&cursor=${cursor}` : ""}`,
    );
    expect(result.rows.length).toBeLessThanOrEqual(20);
    ids.push(...result.rows.map((row) => row.id));
    cursor = result.meta.nextCursor;
  } while (cursor);
  expect(ids).toEqual(expected.map((row) => row.id));
  expect(curated.rows.some((row) => ids.includes(row.id))).toBe(false);
});

it("interleaves directions at the same score and keeps cursor pages stable after triage", async () => {
  const directions = ["cd", "kt", "la", "model"];
  const repo = repository();
  repo.db.transaction(() => {
    for (const [index, direction] of directions.entries()) {
      for (let n = 1; n <= 24; n++) {
        const id = `interleave-${direction}-${n}`;
        const date = `${2025 - index}-12-${String(n).padStart(2, "0")}`;
        const score = n <= 2 ? 85 : n <= 4 ? 90 : 95;
        repo.db.run(sql`
          INSERT INTO radar_items (id, unique_key, title, ai_score, triage_status, fetched_at, external_url)
          VALUES (${id}, ${`title:${id}`}, ${`Interleave ${direction} ${n}`}, ${score}, 'new', '2026-12-01T00:00:00.000Z', 'https://example.org/paper')
        `);
        repo.db.run(sql`
          INSERT INTO radar_entries (id, radar_item_id, stream, day, publication_date, score, recommend_reason,
            direction_ids_json, scholar_ids_json, classic, created_at, updated_at)
          VALUES (${id}, ${id}, 'backfill', '2026-12-01', ${date}, ${score}, '测试补档',
            json_array(${direction}), '[]', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
        `);
      }
    }
  });

  const scope = "stream=backfill&status=new&curated=1&q=interleave";
  const first = await page(`${scope}&limit=20`);
  expect(first.rows.map((row) => row.matchedDirectionIds[0])).toEqual(
    Array.from({ length: 5 }, () => directions).flat(),
  );
  expect(first.rows.slice(0, 4).map((row) => row.id)).toEqual(
    directions.map((direction) => `interleave-${direction}-24`),
  );
  repo.triage(first.rows[0]!.id, "dismissed");
  const seen = first.rows.map((row) => row.id);
  const scores = first.rows.map((row) => row.entryScore);
  let cursor = first.meta.nextCursor;
  while (cursor) {
    const result = await page(`${scope}&limit=20&cursor=${cursor}`);
    seen.push(...result.rows.map((row) => row.id));
    scores.push(...result.rows.map((row) => row.entryScore));
    cursor = result.meta.nextCursor;
  }
  expect(seen).toHaveLength(96);
  expect(new Set(seen).size).toBe(96);
  expect(scores).toEqual([
    ...Array<number>(80).fill(95),
    ...Array<number>(8).fill(90),
    ...Array<number>(8).fill(85),
  ]);
  expect(
    (await page(`${scope}&year=2024&limit=2`)).rows.map((row) => row.id),
  ).toEqual(["interleave-kt-24", "interleave-kt-23"]);
  expect(
    (await page(`${scope}&directionId=cd&limit=2`)).rows.map((row) => row.id),
  ).toEqual(["interleave-cd-23", "interleave-cd-22"]);
});

describe("paper content", () => {
  it.each([
    null,
    "  ",
    fakeDigest,
    fakeTransfer,
    "生成模型评价新进展：large language",
    "数据分析新进展: data analysis",
    "模型评估比较不同算法的表现",
    "图分析定位网络中的关键节点",
    "标题：相关新进展\n发现：题摘报告了与时序有关的模型",
    "摘要缺失，请查阅原文",
    "暂无摘要",
    "无摘要",
    "围绕“学习”给出方法设计与评估流程",
  ])("rejects fallback copy %s", (text) =>
    expect(isDegenerateRadarCopy(text)).toBe(true),
  );

  it("keeps evidence-backed copy and filters fields independently", () => {
    const item = repository().getRadar("item-00001")!;
    expect(isDegenerateRadarCopy(fixtureDigest)).toBe(false);
    expect(
      parsePaperStory({
        ...item,
        aiTldr: fixtureDigest,
        aiTransferNote: fakeTransfer,
      }),
    ).toMatchObject({ oneLineZh: fixtureDigest, transfer: null });
    expect(parsePaperStory({ ...item, aiTldr: fakeDigest })).toMatchObject({
      oneLineZh: null,
    });
    expect(hasHighRadarMatch({ ...item, aiTldr: fakeDigest })).toBe(false);
    expect(hasHighRadarMatch({ ...item, matchedScholarIds: ["scholar"] })).toBe(
      true,
    );
  });

  it("decodes named, numeric and double-escaped references, retaining JATS paragraphs", () => {
    expect(
      decodeHtmlEntities(
        "&quot;&apos;&amp;&lt;&gt;&nbsp;&rsquo;&NotEqualTilde;&#39;&#x1F680;&#X2019;&#128;",
      ),
    ).toBe("\"'&<>\u00a0’≂̸'🚀’€");
    expect(
      decodeHtmlEntities(
        "&amp;quot; &amp;#x2019; &amp;#39; &#0; &#xD800; &#x110000; &unknown;",
      ),
    ).toBe("\" ’ ' � � � &unknown;");
    expect(
      parseEditorialAbstract(
        "<jats:sec><jats:p>First &amp;quot;paper&amp;quot;.</jats:p>&lt;jats:p&gt;Second &#x2019; &lt; limit.&lt;/jats:p&gt;</jats:sec>",
      ),
    ).toMatchObject({
      kind: "prose",
      paragraphs: ['First "paper".', "Second ’ < limit."],
    });
  });
});

it("limits the mounted window and keeps the active ID through inserts, removals and Undo", () => {
  expect(swipeWindow(0, 10_000)).toEqual({ start: 0, end: 4 });
  expect(swipeWindow(7_000, 10_000)).toEqual({ start: 6_998, end: 7_004 });
  expect(swipeWindow(9_999, 10_000)).toEqual({ start: 9_997, end: 10_000 });
  expect(resolveSwipeIndex({ id: "b", index: 1 }, ["b", "c"], true)).toBe(0);
  expect(resolveSwipeIndex({ id: "b", index: 0 }, ["a", "b", "c"], true)).toBe(
    1,
  );
  expect(resolveSwipeIndex({ id: "a", index: 0 }, ["b", "c"], true)).toBe(0);
  expect(resolveSwipeIndex({ id: "c", index: 2 }, ["a", "b"], true)).toBe(2);
  expect(resolveSwipeIndex({ id: "c", index: 2 }, ["a", "b"], false)).toBe(1);
});
