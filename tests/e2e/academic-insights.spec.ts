import { join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { openRepository } from "@/server/db";
import {
  directions,
  radarEntries,
  radarItems,
  scholars,
  venues,
} from "@/server/db/schema";

const dataDir = process.env.FOLIO_INSIGHTS_E2E_DIR;
test.skip(
  !dataDir,
  "Use academic-insights.config.ts for the isolated database.",
);

test.beforeAll(() => {
  const repo = openRepository(join(dataDir!, "insights.sqlite"));
  try {
    repo.db.transaction((tx) => {
      tx.insert(directions)
        .values([
          {
            id: "feedback",
            slug: "feedback",
            name: "学习反馈",
            color: "#0066cc",
            weight: 1,
            rubricPrompt: "",
          },
          {
            id: "design",
            slug: "design",
            name: "实验设计",
            color: "#0066cc",
            weight: 1,
            rubricPrompt: "",
          },
        ])
        .onConflictDoNothing()
        .run();
      tx.insert(venues)
        .values([
          {
            id: "archive-fixture",
            abbr: "ARCH",
            fullName: "Open Archive",
            kind: "conference",
            rankSystem: "ccf",
            rankValue: "A",
            connectorType: "dblp",
            connectorConfig: {},
          },
          {
            id: "j-fixture",
            abbr: "JDS",
            fullName: "Open Research Series 13",
            kind: "journal",
            rankSystem: "jcr",
            rankValue: "Q1",
            connectorType: "openalex",
            connectorConfig: {},
          },
        ])
        .onConflictDoNothing()
        .run();
      tx.insert(scholars)
        .values([
          {
            openAlexId: "A73501",
            displayName: "José Rivera",
            affiliation: "Folio University",
            followedAt: "2026-01-01T00:00:00Z",
          },
          {
            openAlexId: "A73502",
            displayName: "Lina Park",
            affiliation: "Folio University",
          },
          {
            openAlexId: "A73503",
            displayName: "Ming Hao",
            affiliation: "Other University",
          },
        ])
        .onConflictDoNothing()
        .run();
      for (const item of [
        {
          id: "e1",
          year: 2026,
          venueId: "archive-fixture",
          direction: "feedback",
          authors: ["José Rivera", "Lina Park"],
        },
        {
          id: "e2",
          year: 2025,
          venueId: "archive-fixture",
          direction: "design",
          authors: ["Lina Park", "Jose Rivera"],
        },
        {
          id: "e3",
          year: 2026,
          venueId: "j-fixture",
          direction: "feedback",
          authors: ["Ming Hao", "José Rivera"],
        },
        {
          id: "e4",
          year: 2024,
          venueId: "j-fixture",
          direction: "feedback",
          authors: ["José Rivera"],
        },
        {
          id: "bad",
          year: 2026,
          venueId: "archive-fixture",
          direction: "feedback",
          authors: ["Wrong Source"],
        },
      ]) {
        tx.insert(radarItems)
          .values({
            id: item.id,
            uniqueKey: `title:${item.id}`,
            title: `Learning publication ${item.id}`,
            authors: item.authors,
            venueId: item.venueId,
            externalUrl: "https://example.org",
            publishedAt: `${item.year}-01-02`,
            triageStatus: item.id === "bad" ? "dismissed" : "new",
          })
          .onConflictDoNothing()
          .run();
        tx.insert(radarEntries)
          .values({
            radarItemId: item.id,
            stream: "backfill",
            publicationDate: `${item.year}-01-02`,
            day: "2026-01-01",
            score: 88,
            recommendReason: "Fixture",
            directionIds: [item.direction],
          })
          .onConflictDoNothing()
          .run();
      }
    });
  } finally {
    repo.close();
  }
});

async function expectColumnsAligned(table: Locator) {
  const rows = table.getByRole("row");
  const header = rows.first().locator(":scope > *");
  const cells = rows.nth(1).locator(":scope > *");
  expect(await cells.count()).toBe(await header.count());
  for (let index = 0; index < (await header.count()); index++) {
    const heading = (await header.nth(index).boundingBox())!;
    const cell = (await cells.nth(index).boundingBox())!;
    expect(Math.abs(cell.x - heading.x)).toBeLessThan(1);
    expect(Math.abs(cell.width - heading.width)).toBeLessThan(1);
  }
}

for (const { width, height, colorScheme } of [
  { width: 1440, height: 900, colorScheme: "light" },
  { width: 1440, height: 900, colorScheme: "dark" },
  { width: 1024, height: 768, colorScheme: "light" },
] as const) {
  test(`academic insights at ${width}×${height} in ${colorScheme}`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height });
    await page.goto("/backfill");
    await page
      .getByRole("group", { name: "外观主题切换" })
      .getByRole("button", { name: colorScheme === "dark" ? "深色" : "浅色" })
      .click();
    await page
      .getByRole("navigation", { name: "工作台" })
      .getByRole("link", { name: /学术洞察/ })
      .click();
    await expect(page).toHaveURL(/\/scholars$/);
    await expect(
      page.getByRole("heading", { name: "学术洞察", exact: true }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      colorScheme,
    );

    const ranking = page.getByRole("table", { name: "刊会发文排行" });
    await expect(ranking.getByRole("row")).toHaveCount(3);
    await expectColumnsAligned(ranking);
    // Primary view tabs live inside the top toolbar (no nested double tab bar)
    await expect(
      page.locator("header.toolbar").getByRole("group", { name: "学术洞察视图" }),
    ).toBeVisible();
    // Sort heading button stays strictly single-line with arrow inline
    const totalSortBox = await ranking
      .getByRole("button", { name: "发文总量" })
      .boundingBox();
    expect(totalSortBox?.height ?? 99).toBeLessThanOrEqual(34);
    await ranking.getByRole("button", { name: "刊会", exact: true }).click();
    await expect(
      ranking.getByRole("columnheader", { name: "刊会", exact: true }),
    ).toHaveAttribute("aria-sort", "ascending");
    const venueMatrix = page.getByRole("table", { name: "刊会 × 年份" });
    await expectColumnsAligned(venueMatrix);
    const archiveCell = venueMatrix.getByRole("link", {
      name: "ARCH · 2026：1 篇",
    });
    await expect(archiveCell).toHaveAttribute(
      "href",
      "/backfill?year=2026&venue=archive-fixture",
    );
    // Zero-value heat cells are not clickable links
    await expect(
      venueMatrix.getByRole("link", { name: /：0 篇$/ }),
    ).toHaveCount(0);
    await ranking.getByRole("button", { name: "ARCH", exact: true }).click();
    const venueDetail = page.getByRole("dialog", { name: "ARCH", exact: true });
    await expect(venueDetail).toContainText("Learning publication e1");
    await expect(
      venueDetail.getByRole("link", { name: "在历史补档中查看该刊会" }),
    ).toHaveAttribute("href", "/backfill?venue=archive-fixture");
    await venueDetail.getByRole("button", { name: "关闭详情" }).click();

    const paperCount = page
      .locator("dl[aria-label='统计概览'] > div")
      .filter({ hasText: "统计文献数" })
      .locator("dd");
    await expect(paperCount).toHaveText("4");
    await page.getByRole("combobox", { name: "年份范围" }).selectOption("2026");
    await expect(paperCount).toHaveText("2");
    await page
      .getByRole("combobox", { name: "研究方向" })
      .selectOption("design");
    await expect(paperCount).toHaveText("0");
    await page
      .getByRole("combobox", { name: "研究方向" })
      .selectOption("feedback");
    await expect(paperCount).toHaveText("2");
    const venueFilter = page.getByRole("group", { name: "刊会类型" });
    await venueFilter.getByRole("button", { name: "期刊" }).click();
    await expect(paperCount).toHaveText("1");
    await expect(
      ranking.getByRole("button", { name: "JDS", exact: true }),
    ).toBeVisible();
    await expect(
      ranking.getByRole("button", { name: "ARCH", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("combobox", { name: "年份范围" }).selectOption("all");
    await page.getByRole("combobox", { name: "研究方向" }).selectOption("");
    await venueFilter
      .getByRole("button", { name: "全部", exact: true })
      .click();
    // Resetting filters can revalidate a cached overview. Finish that request
    // before counting requests caused by switching views.
    await expect(paperCount).toHaveText("4");
    await expect(
      page.getByRole("status").filter({ hasText: "正在更新…" }),
    ).toHaveCount(0);

    let insightsRequestsDuringTabSwitch = 0;
    const onInsightsRequest = (req: { url: () => string }) => {
      if (new URL(req.url()).pathname === "/api/insights") {
        insightsRequestsDuringTabSwitch += 1;
      }
    };
    page.on("request", onInsightsRequest);
    await page.getByRole("button", { name: "学者分布", exact: true }).click();
    await expect(page).toHaveURL(/\/scholars\?view=scholars$/);
    const matrix = page.getByRole("table", { name: "学者 × 刊会" });
    await expect(matrix.getByRole("row")).toHaveCount(4);
    await expect(page.getByText("仅展示前 12 刊会 · 前 15 学者")).toBeVisible();
    page.off("request", onInsightsRequest);
    expect(insightsRequestsDuringTabSwitch).toBe(0);
    await expectColumnsAligned(matrix);
    await expectColumnsAligned(
      page.getByRole("table", { name: "学者发文排行" }),
    );
    const header = matrix.getByRole("rowheader").first();
    expect(
      await header.evaluate((element) => getComputedStyle(element).position),
    ).toBe("sticky");
    await expect(
      matrix.getByRole("cell", { name: "José Rivera · ARCH：2 篇" }),
    ).toHaveText("2");
    await expect(
      matrix.getByRole("cell", { name: "Ming Hao · ARCH：0 篇" }),
    ).toHaveText("·");
    await matrix
      .getByRole("button", { name: "José Rivera", exact: true })
      .click();
    const scholarDetail = page.getByRole("dialog", { name: "José Rivera" });
    await expect(scholarDetail.getByText("刊会发文分布")).toBeVisible();
    await expect(
      scholarDetail.getByText("已关注", { exact: true }),
    ).toBeVisible();
    await scholarDetail.getByRole("button", { name: "关闭详情" }).click();
    await page.getByRole("button", { name: "仅已关注学者" }).click();
    await expect(
      matrix.getByRole("button", { name: "José Rivera", exact: true }),
    ).toBeVisible();
    await expect(
      matrix.getByRole("button", { name: "Lina Park", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "全部高产学者" }).click();
    const search = page.getByRole("searchbox", { name: "搜索学者或刊会" });
    await search.fill("Folio University");
    await expect(matrix.getByRole("row")).toHaveCount(3);
    await search.clear();
    await expect(matrix.getByRole("row")).toHaveCount(4);
    if (width === 1024) {
      await matrix
        .getByRole("button", { name: "Lina Park", exact: true })
        .click();
      const follow = page.getByRole("dialog", { name: "Lina Park" });
      await follow.getByRole("button", { name: "加入关注学者" }).click();
      await expect(follow.getByText("已关注", { exact: true })).toBeVisible();
      await follow.getByRole("button", { name: "关闭详情" }).click();
      await page.getByRole("button", { name: "仅已关注学者" }).click();
      await expect(
        matrix.getByRole("button", { name: "Lina Park", exact: true }),
      ).toBeVisible();
    }

    await page.getByRole("button", { name: "合作图谱", exact: true }).click();
    await expect(page).toHaveURL(/\/scholars\?view=graph$/);
    await expect(
      page.getByRole("img", { name: "学者合著关系图谱" }),
    ).toBeVisible();
    await expect(page.locator("[data-add-scholar-btn]")).toBeVisible();
    // Sub-mode switcher sits in the filter bar, not stacked in the topbar
    await expect(
      page
        .locator("header.toolbar")
        .getByRole("group", { name: "学者图谱视图模式" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("group", { name: "学者图谱视图模式" }),
    ).toBeVisible();
    for (const key of ["j", "k", "s", "x"]) await page.keyboard.press(key);
    await expect(
      page.getByRole("button", { name: "合作图谱", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("kbd")).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    await page.getByRole("button", { name: "刊会统计", exact: true }).click();
    await archiveCell.click();
    await expect(page).toHaveURL(/\/backfill\?year=2026&venue=archive-fixture$/);
    expect(errors).toEqual([]);
  });
}
