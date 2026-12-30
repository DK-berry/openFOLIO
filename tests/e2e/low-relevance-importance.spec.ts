import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { openRepository, shanghaiDay } from "@/server/db";
import { papers, radarItems, radarEntries } from "@/server/db/schema";
import { radarInput } from "@/shared";
import { buildFixturePdf } from "../fixtures/reader-pdf";

const isolatedDbPath = process.env.FOLIO_IMPORTANCE_E2E_DIR
  ? join(process.env.FOLIO_IMPORTANCE_E2E_DIR, "importance.sqlite")
  : process.env.FOLIO_DB_PATH && process.env.FOLIO_DB_PATH !== ":memory:"
    ? process.env.FOLIO_DB_PATH
    : null;
test.skip(
  !isolatedDbPath,
  "Requires an isolated SQLite database path (root playwright.config.ts or low-relevance-importance.config.ts).",
);

test.beforeEach(() => {
  const repo = openRepository(isolatedDbPath!);
  try {
    repo.db.transaction(() => {
      repo.db.delete(papers).run();
      repo.db.delete(radarItems).run();
      const rows = [
        ...Array.from({ length: 44 }, (_, n) => ({
          title: `Archive high ${n + 1}`,
          score: 95,
        })),
        ...Array.from({ length: 43 }, (_, n) => ({
          title: `Archive low ${n + 1}`,
          score: 58,
        })),
      ];
      for (const [index, { title, score }] of rows.entries()) {
        const date = new Date(Date.UTC(2025, 11, 31 - index))
          .toISOString()
          .slice(0, 10);
        const item = repo.addRadar(
          radarInput.parse({
            title,
            uniqueKey: `title:${title.toLowerCase().replaceAll(" ", "-")}`,
            authors: [],
            abstract:
              "An isolated example with enough detail for checking the paper inspector.",
            externalUrl: "https://example.org/paper",
            aiScore: score,
            publishedAt: date,
          }),
        );
        repo.db
          .insert(radarEntries)
          .values({
            stream: "backfill",
            radarItemId: item.id,
            day: shanghaiDay(),
            publicationDate: date,
            score,
            recommendReason: "隔离测试",
          })
          .run();
      }
    });
  } finally {
    repo.close();
  }
});

test.afterAll(() => {
  if (!isolatedDbPath) return;
  const repo = openRepository(isolatedDbPath);
  try {
    repo.db.transaction(() => {
      repo.db.delete(papers).run();
      repo.db.delete(radarItems).run();
    });
  } finally {
    repo.close();
  }
});

async function choose(page: Page, trigger: Locator, rating: RegExp) {
  await trigger.click();
  const popover = page.getByRole("group", { name: "论文重要度" });
  await expect(popover).toBeInViewport({ ratio: 1 });
  await popover.getByRole("button", { name: rating }).click();
}

async function expectSingleRow(parent: Locator) {
  const boxes = await parent
    .locator(":scope > :is(button,a,select,div):visible")
    .evaluateAll((children) =>
      children.map((element) => {
        const { top, bottom, right } = element.getBoundingClientRect();
        return { top, bottom, right };
      }),
    );
  expect(boxes.length).toBeGreaterThanOrEqual(3);
  expect(Math.max(...boxes.map(({ top }) => top))).toBeLessThan(
    Math.min(...boxes.map(({ bottom }) => bottom)),
  );
  const boundary = await parent.boundingBox();
  expect(Math.max(...boxes.map(({ right }) => right))).toBeLessThanOrEqual(
    boundary!.x + boundary!.width + 1,
  );
}

for (const { width, height, theme } of [
  { width: 1440, height: 900, theme: "light" },
  { width: 1440, height: 900, theme: "dark" },
  { width: 1024, height: 768, theme: "light" },
  { width: 1024, height: 768, theme: "dark" },
] as const) {
  test(`${width}×${height} ${theme} · filter, triage, bookmark and edit`, async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.setViewportSize({ width, height });
    await page.addInitScript(
      (theme) => localStorage.setItem("folio-theme", theme),
      theme,
    );
    await page.goto("/backfill");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const slide = page.locator('[data-active-slide="true"]');
    await expect(slide.locator("[data-radar-rank]")).toHaveText("#195 分");
    await page.getByRole("button", { name: "下一篇", exact: true }).click();
    await expect(slide.locator("[data-radar-rank]")).toHaveText("#295 分");
    for (const key of ["j", "k", "s", "x", "J", "K", "S", "X"])
      await page.keyboard.press(key);
    await expect(
      slide.getByRole("heading", { name: "Archive high 2", exact: true }),
    ).toBeVisible();

    const mode = page.getByRole("group", { name: "补档视图模式" });
    await mode.getByRole("button", { name: "列表", exact: true }).click();
    const queue = page.locator("[data-triage-queue]");
    const detail = page.getByRole("article", { name: "论文详情" });
    const activeRow = queue.locator('[aria-current="true"]');
    const pagination = page.getByRole("navigation", { name: "论文列表分页" });
    await expect(activeRow).toContainText("#1");
    await expect(detail.getByRole("heading", { name: "Archive high 1", exact: true })).toBeVisible();
    await expect(
      pagination.getByRole("button", { name: "上一页" }),
    ).toBeDisabled();
    await queue.getByRole("button", { name: /Archive high 9\b/ }).click();
    await expect(
      detail.getByRole("heading", { name: "Archive high 9", exact: true }),
    ).toBeVisible();
    await pagination.getByRole("button", { name: "下一页" }).click();
    await expect(activeRow).toContainText("#41");
    await expect(
      detail.getByRole("heading", { name: "Archive high 41", exact: true }),
    ).toBeVisible();
    await expect
      .poll(() => queue.evaluate((el) => el.scrollTop))
      .toBeLessThanOrEqual(1);

    const expand = page.getByRole("button", {
      name: "已自动过滤 43 篇低相关论文 · 展开查看",
    });
    await expand.click();
    const low = page.getByRole("region", { name: "低相关已过滤" });
    await expect(
      low.getByRole("button", { name: "Archive low 1", exact: true }),
    ).toBeInViewport();
    await expect(low.getByRole("listitem")).toHaveCount(40);
    await low.getByRole("button", { name: "加载更多低相关论文" }).click();
    await expect(low.getByRole("listitem")).toHaveCount(43);
    await expect(low.locator("[data-radar-rank]").last()).toHaveText(
      "#4358 分",
    );
    await low
      .getByRole("button", { name: "Archive low 43", exact: true })
      .click();
    await expect(
      detail.getByRole("heading", { name: "Archive low 43", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "收起低相关论文" }).click();
    await expect(low).toHaveCount(0);
    await expect(activeRow).toContainText("#41");
    await expect(
      detail.getByRole("heading", { name: "Archive high 41", exact: true }),
    ).toBeVisible();

    const save = detail.getByRole("button", { name: "先收藏" });
    const footer = save.locator("..");
    await expectSingleRow(footer);
    await save.click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("group", { name: "论文重要度" })).toBeHidden();
    await choose(page, save, /★★★ 核心必读/);
    await expect(
      detail.getByRole("heading", { name: "Archive high 42", exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "已收藏 · ★★★ 核心必读，已移出待看" }),
    ).toBeVisible();
    await expect(
      queue.getByRole("button", { name: /Archive high 41\b/ }),
    ).toHaveCount(0);

    const tabs = page.getByRole("group", { name: "论文状态" });
    await expect(tabs.getByRole("button", { name: "已收藏" })).toContainText(
      "1",
    );
    const nav = page.getByRole("navigation", { name: "工作台" });
    await expect(
      nav.getByRole("link", { name: "我的文献" }),
    ).toHaveAccessibleDescription("1 篇已收藏");
    await expect(nav.getByLabel("86 篇待补档")).toBeVisible();
    await tabs.getByRole("button", { name: "已收藏" }).click();
    await expect(
      detail.getByRole("button", { name: "已收藏 ★★★" }),
    ).toBeVisible();
    await page.reload();
    // Reload restores the saved tab. Return to the pending queue explicitly.
    await expect(tabs.getByRole("button", { name: "已收藏" })).toHaveAttribute("aria-pressed", "true");
    await tabs.getByRole("button", { name: "待看" }).click();
    await mode.getByRole("button", { name: "列表", exact: true }).click();
    await pagination.getByRole("button", { name: "下一页" }).click();
    await expect(
      detail.getByRole("heading", { name: "Archive high 42", exact: true }),
    ).toBeVisible();
    await expect(
      queue.getByRole("button", { name: /Archive high 41\b/ }),
    ).toHaveCount(0);

    await page.goto("/triage");
    await expect(
      slide.getByRole("heading", { name: "Archive high 1", exact: true }),
    ).toBeVisible();
    await choose(
      page,
      slide.getByRole("button", { name: "先收藏" }),
      /★★★ 核心必读/,
    );
    await expect(
      slide.getByRole("heading", { name: "Archive high 2", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(
      slide.getByRole("heading", { name: "Archive high 1", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "列表", exact: true }).click();
    await choose(
      page,
      detail.getByRole("button", { name: "先收藏" }),
      /★★★ 核心必读/,
    );
    await expect(
      detail.getByRole("heading", { name: "Archive high 2", exact: true }),
    ).toBeVisible();
    await detail.getByRole("button", { name: "不感兴趣" }).click();
    await expect(
      detail.getByRole("heading", { name: "Archive high 3", exact: true }),
    ).toBeVisible();
    await tabs.getByRole("button", { name: "不看了" }).click();
    await expect(
      detail.getByRole("heading", { name: "Archive high 2", exact: true }),
    ).toBeVisible();
    await detail.getByRole("button", { name: "恢复待看" }).click();
    await tabs.getByRole("button", { name: "待看" }).click();
    await expect(
      queue.getByRole("button", { name: /Archive high 2\b/ }),
    ).toHaveCount(1);

    await page.goto("/library");
    const row = page
      .locator("[data-library-row]")
      .filter({ hasText: "Archive high 41" });
    await expect(
      row.getByRole("button", { name: /★★★\s*核心必读/ }),
    ).toBeVisible();
    if (width < 1200) {
      await page.getByRole("button", { name: "更多筛选" }).click();
    }
    const importanceFilter = page
      .locator(
        width < 1200 ? '[aria-label="更多筛选条件"]' : '[data-library-control-bar="true"]',
      )
      .getByRole("combobox", { name: "按星级筛选" });
    await expect(
      importanceFilter.getByRole("option", { name: "★★★ 核心必读（2）" }),
    ).toHaveCount(1);
    await importanceFilter.selectOption("3");
    if (width < 1200) {
      await page.keyboard.press("Escape");
    }
    await page
      .getByRole("combobox", { name: "排序方式", exact: true })
      .selectOption("importance");
    await choose(
      page,
      row.getByRole("button", { name: /★★★\s*核心必读/ }),
      /^★ 备查了解$/,
    );
    await expect(row).toHaveCount(0);
    await page.reload();
    const stars = page.locator('[data-active-chip="importance"]');
    await expect(stars).toContainText("★★★ 核心必读");
    await expect(row).toHaveCount(0);
    await stars.click();
    const link = row.getByRole("link", {
      name: "Archive high 41",
      exact: true,
    });
    await expect(
      row.getByRole("button", { name: /★\s*备查了解/ }),
    ).toBeVisible();
    const paperId = (await link.getAttribute("href"))!.split("/").at(-1);
    const upload = await request.post(`/api/papers/${paperId}/download`, {
      multipart: {
        file: {
          name: "archive.pdf",
          mimeType: "application/pdf",
          buffer: buildFixturePdf(["Archive high 41", "References"]),
        },
      },
    });
    expect(upload.status(), await upload.text()).toBe(200);
    await link.click();
    await expect(page).toHaveURL(/\/reader\//);
    const current = page.getByRole("button", {
      name: "★ 备查了解",
      exact: true,
    });
    await expect(current).toBeVisible();
    await expect(
      page.getByRole("group", { name: "PDF 交互方式" }),
    ).toBeVisible();
    await expectSingleRow(current.locator(".."));
    await choose(page, current, /^★★ 重点参考$/);
    await expect(
      page.getByRole("button", { name: "★★ 重点参考", exact: true }),
    ).toBeVisible();
    await page.reload();
    const updated = page.getByRole("button", { name: "★★ 重点参考", exact: true });
    await expect(updated).toBeVisible();
    // Restoring or fitting the PDF scrolls a sibling of the fixed toolbar.
    // It must not close a menu that the reader has just opened.
    await updated.click();
    const rating = page.getByRole("group", { name: "论文重要度" });
    await expect(rating).toBeVisible();
    await page.locator("[data-pdf-pane]").dispatchEvent("scroll");
    await expect(rating.getByRole("button", { name: /^★★ 重点参考$/ })).toHaveCSS("pointer-events", "auto");
    await rating.getByRole("button", { name: /^★★ 重点参考$/ }).click();
    await expect(rating).toBeHidden();
    await updated.click();
    await expect(rating).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(rating).toBeHidden();
    await updated.click();
    await expect(rating).toBeVisible();
    await page.locator("[data-pdf-pane]").click({ position: { x: 4, y: 4 } });
    await expect(rating).toBeHidden();
    const path = new URL(page.url()).pathname.replace(
      "/reader/",
      "/api/papers/",
    );
    expect(await (await request.get(path)).json()).toMatchObject({
      importance: 2,
    });
    expect(errors).toEqual([]);
  });
}

test("prefetches the next archive page and lets swipe users review low relevance", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/backfill");
  const slide = page.locator('[data-active-slide="true"]');
  await expect(
    slide.getByRole("heading", { name: "Archive high 1", exact: true }),
  ).toBeVisible();
  const nextPage = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/radar" && url.searchParams.has("cursor");
  });
  const next = page.getByRole("button", { name: "下一篇", exact: true });
  for (let ordinal = 2; ordinal <= 41; ordinal++) {
    await next.click();
    await expect(
      slide.getByRole("heading", {
        name: `Archive high ${ordinal}`,
        exact: true,
      }),
    ).toBeVisible();
  }
  expect((await nextPage).ok()).toBe(true);
  await expect(slide.locator("[data-radar-rank]")).toHaveText("#4195 分");
  await choose(
    page,
    slide.getByRole("button", { name: "先收藏" }),
    /★★★ 核心必读/,
  );
  await expect(
    slide.getByRole("heading", { name: "Archive high 42", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("已收藏 · ★★★ 核心必读，已移出待看"),
  ).toBeVisible();

  const search = page.getByRole("searchbox", { name: "搜索论文" });
  const filtered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/radar" &&
      !url.searchParams.has("q") &&
      response.request().headers()["x-folio-query"] === encodeURIComponent("Archive low")
    );
  });
  await search.fill("Archive low");
  expect((await filtered).ok()).toBe(true);
  await expect(slide).toHaveAttribute("data-completion-slide", "true");
  await page
    .getByRole("button", { name: "已自动过滤 43 篇低相关论文 · 展开查看" })
    .click();
  const low = page.getByRole("region", { name: "低相关已过滤" });
  await expect(
    low.getByText("Archive low 1", { exact: true }),
  ).toBeInViewport();
  await low.getByText("Archive low 1", { exact: true }).click();
  await expect(
    low.getByText("An isolated example", { exact: false }).first(),
  ).toBeVisible();
  await low
    .getByRole("listitem")
    .first()
    .getByRole("button", { name: "不感兴趣" })
    .click();
  await expect(low.getByText("Archive low 1", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "收起低相关论文" }).click();
  await expect(low).toBeHidden();

  const filters = page.getByRole("button", { name: "筛选", exact: true });
  await filters.click();
  await page.getByRole("button", { name: "全部论文（含低相关）" }).click();
  await expect(
    slide.getByRole("heading", { name: "Archive low 2", exact: true }),
  ).toBeVisible();
  await filters.click();
  await page.getByRole("button", { name: "仅高相关必看（80 分以上）" }).click();
  await expect(page.getByText("没有符合条件的论文")).toBeVisible();
});
