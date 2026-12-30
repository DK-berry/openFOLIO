import { maxYear } from "@/shared/backfill-range";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openRepository } from "@/server/db";
import {
  fakeDigest,
  fakeTransfer,
  fixtureDigest,
  fixtureTransfer,
  seedRadarPolish,
} from "../fixtures/radar-polish";

const dataDir = process.env.FOLIO_RADAR_E2E_DIR;
test.skip(
  !dataDir,
  "Run with tests/e2e/polish-radar-r1.config.ts to use a temporary seeded service.",
);

test.beforeAll(() => {
  const repo = openRepository(join(dataDir!, "radar.sqlite"));
  try {
    if (!repo.getRadar("item-00001")) seedRadarPolish(repo);
  } finally {
    repo.close();
  }
});

test("backfill keeps its first page, card window and narrow layout bounded", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const radarBodies: Array<Promise<{ bytes: number; url: string }>> = [];
  page.on("response", (response) => {
    if (/\/api\/radar(?:\?|\/counts\?)/.test(response.url())) {
      radarBodies.push(
        response
          .body()
          .then((body) => ({ bytes: body.length, url: response.url() })),
      );
    }
  });
  const initial = page.waitForResponse((response) =>
    /\/api\/radar\?stream=backfill&status=new&limit=40/.test(response.url()),
  );
  await page.goto("/backfill");
  const active = page.locator('[data-active-slide="true"]');
  await expect(
    active.getByRole("heading", { name: "Radar trial 00001" }),
  ).toBeVisible();
  const response = await initial;
  expect(await response.json()).toHaveLength(40);
  expect(JSON.parse(response.headers()["x-folio-feed-meta"]!)).toMatchObject({
    hasMore: true,
    pageSize: 40,
  });
  await expect.poll(() => radarBodies.length).toBeGreaterThanOrEqual(3);
  const firstResponses = await Promise.all(radarBodies);
  expect(
    firstResponses.filter(({ url }) => /\/api\/radar\?/.test(url)),
  ).toHaveLength(1);
  const bytes = firstResponses.reduce(
    (sum, response) => sum + response.bytes,
    0,
  );
  const swipeNodes = await page.locator("*").count();
  expect(bytes).toBeLessThan(200_000);
  expect(swipeNodes).toBeLessThan(2_500);
  expect(
    await page.locator('[data-story-card="true"]').count(),
  ).toBeLessThanOrEqual(6);
  await expect(active.getByText(fixtureTransfer)).toBeInViewport();

  await page.setViewportSize({ width: 1024, height: 768 });
  const toolbarControls = await page
    .locator("header.toolbar")
    .locator("button:visible,input:visible,summary:visible")
    .all();
  const boxes = await Promise.all(
    toolbarControls.map((control) => control.boundingBox()),
  );
  for (const [index, a] of boxes.entries()) {
    expect(a).not.toBeNull();
    for (const b of boxes.slice(index + 1)) {
      expect(
        a!.x + a!.width <= b!.x + 1 ||
          b!.x + b!.width <= a!.x + 1 ||
          a!.y + a!.height <= b!.y + 1 ||
          b!.y + b!.height <= a!.y + 1,
      ).toBe(true);
    }
  }
  const search = await page
    .getByRole("searchbox", { name: "搜索论文" })
    .boundingBox();
  expect(search!.width).toBeGreaterThanOrEqual(160);
  const year = maxYear();
  const row = page.getByRole("region", { name: `2000–${year} 补档筛选栏` });
  const years = await row.getByRole("button").all();
  const yearBoxes = await Promise.all(years.map((year) => year.boundingBox()));
  // The coverage toggle is taller than the quick filters. All controls
  // must still share one centerline in the toolbar.
  expect(yearBoxes.length).toBeGreaterThan(1);
  expect(new Set(yearBoxes.map((box) => Math.round(box!.y + box!.height / 2))).size).toBe(1);
  const management = page.locator("summary").filter({ hasText: "补档管理" });
  await management.click();
  for (const name of [
    `当年全刊补档 (${year})`,
    `2000–${year} 全量补档`,
    "重校相关性",
  ]) {
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "重校相关性" })).toBeHidden();
  await expect(active.getByText(fixtureDigest)).toBeInViewport();
  await expect(active.getByText(fixtureTransfer)).toBeInViewport();
  await expect(
    active.getByText(/Study of "remote sensing" in operators’/),
  ).toBeVisible();

  await active.getByRole("button", { name: "展开完整摘要" }).click();
  const body = active.locator('[data-card-body="true"]');
  // The digest precedes the long abstract. Scrolling to the last
  // paragraph and back must stay in this card in both directions.
  await expect(active.getByText(fixtureTransfer)).toBeInViewport();
  await body.hover();
  await page.mouse.wheel(0, 4000);
  await expect(active.getByText(/Final paragraph checkpoint/)).toBeInViewport({
    ratio: 1,
  });
  await expect(active).toHaveAttribute("data-paper-id", "item-00001");
  await expect(active.getByText(fixtureTransfer)).not.toBeInViewport();
  await page.mouse.wheel(0, -4000);
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(active.getByText(fixtureTransfer)).toBeInViewport({ ratio: 1 });
  await expect(active).toHaveAttribute("data-paper-id", "item-00001");
  const beforeKeys = await page
    .locator('[data-feed-counter="true"]')
    .innerText();
  for (const key of ["j", "k", "s", "x", "J", "K", "S", "X"])
    await page.keyboard.press(key);
  await expect(active).toHaveAttribute("data-paper-id", "item-00001");
  await expect(page.locator('[data-feed-counter="true"]')).toHaveText(
    beforeKeys,
  );
  await expect(page.locator("kbd")).toHaveCount(0);

  await page.getByRole("button", { name: "下一篇" }).click();
  await expect(
    active.getByRole("heading", { name: "Radar trial 00002" }),
  ).toBeVisible();
  await expect(active.locator('[data-ai-digest="true"]')).toHaveCount(0);
  await expect(active).not.toContainText(fakeDigest);
  await expect(active).not.toContainText(fakeTransfer);
  await expect(active.locator('[data-venue-bar="true"]')).not.toContainText("引用 0");
  await expect(active.locator("[data-radar-rank]")).toContainText("96 分");

  await page.getByRole("button", { name: "列表", exact: true }).click();
  const queue = page.locator('[data-triage-queue="true"]');
  await expect(
    queue.getByRole("button", { name: /Radar trial 00001/ }),
  ).toBeVisible();
  const listNodes = await page.locator("*").count();
  expect(listNodes).toBeLessThan(2_500);
  const paged = page.waitForResponse((r) =>
    /\/api\/radar\?.*&cursor=/.test(r.url()),
  );
  await page.getByRole("button", { name: "下一页" }).click();
  const second = (await (await paged).json()) as Array<{ id: string }>;
  await expect(page.getByRole("navigation", { name: "论文列表分页" }))
    .toContainText(/第 2 \/ \d+ 页/);
  await expect(
    queue.getByRole("button", { name: /Radar trial 00001/ }),
  ).toHaveCount(0);
  const firstIds = new Set(
    ((await response.json()) as Array<{ id: string }>).map(({ id }) => id),
  );
  expect(second).toHaveLength(40);
  expect(second.every(({ id }) => !firstIds.has(id))).toBe(true);
  expect(await page.locator("*").count()).toBeLessThan(2_500);
  await testInfo.attach("radar-metrics", {
    body: JSON.stringify({
      firstScreenRadarBytes: bytes,
      swipeNodes,
      listNodes,
      searchWidth: search!.width,
    }),
    contentType: "application/json",
  });
  console.log(
    `Radar first screen ${bytes} bytes, swipe ${swipeNodes} nodes, list ${listNodes} nodes, search ${search!.width}px`,
  );
});

test("triage shows direction counts and puts real findings before the collapsed abstract", async ({
  page,
}) => {
  await page.goto("/triage");
  const directions = page.getByRole("navigation", { name: "快速切换研究方向" });
  const direction = directions.getByRole("button", { name: "遥感观测 22" });
  await expect(direction).toBeVisible();
  expect((await directions.boundingBox())!.height).toBeLessThan(48);
  await direction.click();
  await expect(page.locator('[data-active-slide="true"]')).toHaveAttribute(
    "data-paper-id",
    "item-00002",
  );
  await directions
    .getByRole("button", { name: "清除方向筛选 遥感观测" })
    .click();
  await page.getByRole("button", { name: "列表", exact: true }).click();
  await page.getByRole("button", { name: /Radar trial 00001/ }).click();
  const digest = page.getByRole("region", { name: "论文要点" });
  const abstract = page.getByRole("region", { name: "论文摘要" });
  await expect(digest).toContainText(fixtureDigest);
  expect((await digest.boundingBox())!.y).toBeLessThan(
    (await abstract.boundingBox())!.y,
  );
  await expect(
    abstract.getByRole("button", { name: "展开完整摘要" }),
  ).toHaveAttribute("aria-expanded", "false");
  await abstract.getByRole("button", { name: "展开完整摘要" }).click();
  await expect(abstract.getByText(/Final paragraph checkpoint/)).toBeVisible();
});

test("swiping into the next page keeps a bounded card window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const nextPage = page.waitForResponse((response) =>
    /\/api\/radar\?stream=backfill.*&cursor=/.test(response.url()),
  );
  await page.goto("/backfill");
  const active = page.locator('[data-active-slide="true"]');
  const next = page.getByRole("button", { name: "下一篇" });
  const visited = new Set<string>();
  for (let index = 0; index <= 42; index++) {
    await expect(active).toHaveAttribute("data-swipe-slide", String(index));
    const id = await active.getAttribute("data-paper-id");
    expect(id).toBeTruthy();
    expect(visited.has(id!)).toBe(false);
    visited.add(id!);
    expect(
      await page.locator('[data-story-card="true"]').count(),
    ).toBeLessThanOrEqual(6);
    if (index < 42) await next.click();
  }
  expect((await nextPage).ok()).toBe(true);
});

test("a late backfill page replaces the loading slide with paper 41", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const release = Promise.withResolvers<void>();
  const cursor = /\/api\/radar\?stream=backfill.*&cursor=/;
  await page.route(cursor, async (route) => {
    const response = await route.fetch();
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  const first = page.waitForResponse(/\/api\/radar\?stream=backfill&status=new&limit=40/);
  const second = page.waitForResponse(cursor);
  const track = page.getByRole("region", { name: "沉浸式审阅流" });
  const active = track.locator('[data-active-slide="true"]');
  const next = page.getByRole("button", { name: "下一篇" });
  try {
    await page.goto("/backfill");
    for (let index = 0; index < 40; index++) {
      await expect(active).toHaveAttribute("data-swipe-slide", String(index));
      if (index < 39) await next.click();
    }
    const initial = await (await first).json();
    expect(initial).toHaveLength(40);
    await expect(active).toHaveAttribute("data-paper-id", initial[39].id);
    await next.click();
    const loading = track.locator('[data-swipe-slide="40"]');
    await expect(loading.getByRole("button", { name: "正在加载…" })).toBeInViewport();
    await expect(active).toHaveCount(0);
    await expect(loading).toHaveAttribute("aria-busy", "true");
    await loading.focus();
    await expect(loading).toBeFocused();
  } finally {
    release.resolve();
  }
  const items = await (await second).json();
  expect(items).toHaveLength(40);
  await expect(track.locator(`[data-paper-id="${items[0].id}"]`)).toBeAttached();
  // Let the browser apply scroll anchoring, snapping and the resulting scroll event.
  await track.evaluate(() => new Promise<void>((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  ));
  await expect(active).toHaveAttribute("data-paper-id", items[0].id);
  await expect(active).toBeInViewport({ ratio: 0.9 });
  await expect(active).toBeFocused();
  await next.click();
  await expect(active).toHaveAttribute("data-paper-id", items[1].id);
});
