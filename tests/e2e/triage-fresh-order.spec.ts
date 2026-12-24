import { sql } from "drizzle-orm";
import { expect, test } from "@playwright/test";
import { openRepository } from "@/server/db";
import { directionInput } from "@/shared";

test("Item 40: /triage surfaces newly ingested papers first, displays ingestion freshness, paginates stably, with zero kbd and zero console/page errors", async ({
  page,
}) => {
  const dbPath = process.env.FOLIO_DB_PATH;
  test.skip(!dbPath, "Requires isolated FOLIO_DB_PATH from Playwright config");

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  // Seed directly into the isolated E2E SQLite database with deterministic fetched_at dates.
  const repo = openRepository(dbPath!);
  try {
    const dir = repo.addDirection(
      directionInput.parse({
        name: "Learning Analytics",
        slug: `la-e2e-${Date.now()}`,
        keywords: ["data analysis"],
      }),
    );
    const now = Date.now();
    const todayIso = new Date(now - 5 * 60_000).toISOString();
    const yesterdayIso = new Date(now - 24 * 3600_000).toISOString();
    const fourDaysAgoIso = new Date(now - 4 * 24 * 3600_000).toISOString();
    const todayDay = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
    const yesterdayDay = new Date(now - 24 * 3600_000 + 8 * 3600_000)
      .toISOString()
      .slice(0, 10);
    const oldDay = new Date(now - 4 * 24 * 3600_000 + 8 * 3600_000)
      .toISOString()
      .slice(0, 10);

    const rows = [
      {
        id: "e2e-old-high-newer-pub",
        title: "Old Ingested Paper With Newer Publication Date",
        fetchedAt: fourDaysAgoIso,
        day: oldDay,
        publishedAt: "2026-12-18",
        score: 96,
        arrivalTag: null,
      },
      {
        id: "e2e-yesterday-older-pub",
        title: "Yesterday Ingested Paper With Older Publication Date",
        fetchedAt: yesterdayIso,
        day: yesterdayDay,
        publishedAt: "2026-12-16",
        score: 82,
        arrivalTag: null,
      },
      {
        id: "e2e-today-arrival-jcal",
        title: "Today Arrival Issue Paper From JCAL",
        fetchedAt: todayIso,
        day: todayDay,
        publishedAt: "2026-12-15",
        score: 80,
        arrivalTag: "新期 · JCAL 2026",
      },
    ];

    // Add 42 extra older items so list-mode pagination (40/page) exercises next/prev cleanly
    for (let i = 1; i <= 42; i++) {
      rows.push({
        id: `e2e-page-filler-${String(i).padStart(2, "0")}`,
        title: `Older Queued Filler Paper ${String(i).padStart(2, "0")}`,
        fetchedAt: fourDaysAgoIso,
        day: oldDay,
        publishedAt: "2026-12-10",
        score: 75,
        arrivalTag: null,
      });
    }

    repo.db.transaction(() => {
      for (const row of rows) {
        repo.db.run(sql`
          INSERT OR REPLACE INTO radar_items (
            id, unique_key, title, ai_score, triage_status,
            published_at, fetched_at, external_url, matched_direction_ids_json, arrival_tag
          ) VALUES (
            ${row.id},
            ${`title:${row.id}`},
            ${row.title},
            ${row.score},
            'new',
            ${row.publishedAt},
            ${row.fetchedAt},
            ${`https://example.org/${row.id}`},
            ${JSON.stringify([dir.id])},
            ${row.arrivalTag}
          )
        `);
        repo.db.run(sql`
          INSERT OR REPLACE INTO radar_entries (
            id, radar_item_id, stream, day, publication_date, score, recommend_reason,
            direction_ids_json, scholar_ids_json, classic, created_at, updated_at
          ) VALUES (
            ${`latest-${row.id}`},
            ${row.id},
            'latest',
            ${row.day},
            ${row.publishedAt},
            ${row.score},
            '巡检入库',
            ${JSON.stringify([dir.id])},
            '[]',
            0,
            ${row.fetchedAt},
            ${row.fetchedAt}
          )
        `);
      }
    });
  } finally {
    repo.close();
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/triage");

  // 1. Swipe mode: #1 card MUST be today's arrival paper, showing 今日入库 and arrivalTag
  const activeSlide = page.locator('[data-active-slide="true"]');
  await expect(
    activeSlide.getByRole("heading", {
      name: "Today Arrival Issue Paper From JCAL",
    }),
  ).toBeVisible();
  await expect(activeSlide.locator('[data-arrival-tag="true"]')).toHaveText(
    "新期 · JCAL 2026",
  );
  await expect(
    activeSlide.locator('[data-ingested-freshness="true"]'),
  ).toHaveText("今日入库");
  await expect(page.locator("kbd")).toHaveCount(0);

  // Advance to #2: yesterday's paper (pub=12-16) MUST come before 4-day-old paper (pub=12-18, score 96)
  await page.getByRole("button", { name: "下一篇" }).click();
  await expect(
    activeSlide.getByRole("heading", {
      name: "Yesterday Ingested Paper With Older Publication Date",
    }),
  ).toBeVisible();
  await expect(
    activeSlide.locator('[data-ingested-freshness="true"]'),
  ).toHaveText("昨日入库");

  // Advance to #3: 4-day-old paper comes after yesterday's paper
  await page.getByRole("button", { name: "下一篇" }).click();
  await expect(
    activeSlide.getByRole("heading", {
      name: "Old Ingested Paper With Newer Publication Date",
    }),
  ).toBeVisible();

  // 2. Switch to List mode and verify pagination works with zero duplicate items
  await page.getByRole("button", { name: "列表", exact: true }).click();
  await expect(page.locator('[data-triage-queue="true"]')).toBeVisible();
  await expect(page.locator("kbd")).toHaveCount(0);

  const page1Headings = await page
    .locator('[data-triage-queue="true"] strong')
    .allTextContents();
  expect(page1Headings[0]).toBe("Today Arrival Issue Paper From JCAL");
  expect(page1Headings[1]).toBe(
    "Yesterday Ingested Paper With Older Publication Date",
  );
  expect(page1Headings[2]).toBe(
    "Old Ingested Paper With Newer Publication Date",
  );

  // Navigate to Page 2 and confirm zero overlap with Page 1
  const nextPageBtn = page.getByRole("button", { name: "下一页" });
  await expect(nextPageBtn).toBeEnabled();
  await nextPageBtn.click();
  await expect(page.getByText("第 2 页")).toBeVisible();
  const page2Headings = await page
    .locator('[data-triage-queue="true"] strong')
    .allTextContents();
  expect(page2Headings.length).toBeGreaterThan(0);
  for (const title of page2Headings) {
    expect(page1Headings).not.toContain(title);
  }

  // Zero kbd, zero console/page errors
  await expect(page.locator("kbd")).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
