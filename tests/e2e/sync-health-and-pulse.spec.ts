import { expect, test, type Page } from "@playwright/test";

function attachErrorGuards(page: Page) {
  const consoleErrors: string[] = [];
  const preloadWarnings: string[] = [];
  const pageErrors: string[] = [];

  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (msg) => {
    const text = msg.text();
    if (msg.type() === "error") consoleErrors.push(text);
    if (
      msg.type() === "warning" &&
      /was preloaded using link preload but not used/i.test(text)
    ) {
      preloadWarnings.push(text);
    }
  });

  return { consoleErrors, preloadWarnings, pageErrors };
}

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((mode) => {
    document.documentElement.setAttribute("data-theme", mode);
    document.documentElement.style.colorScheme = mode;
    try {
      window.localStorage.setItem("folio:theme-mode", mode);
      window.localStorage.setItem("folio-theme", mode);
    } catch {
      // ignore storage errors
    }
  }, theme);
}

async function assertZeroKbdAndShortcutsIgnored(page: Page) {
  await expect(page.locator("kbd")).toHaveCount(0);
  const urlBefore = page.url();
  await page.locator("main").click({ position: { x: 8, y: 8 } });
  for (const key of ["j", "k", "s", "x", "J", "K", "S", "X"]) {
    await page.keyboard.press(key);
  }
  expect(page.url()).toBe(urlBefore);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
}

async function assertNoOverflowAndSingleRowToolbar(page: Page) {
  const metrics = await page.evaluate(() => {
    const header = document.querySelector("header.toolbar");
    const h1 = header?.querySelector("h1");
    const sidebar = document.querySelector("aside.sidebar");
    return {
      docOverflow: document.documentElement.scrollWidth > window.innerWidth,
      sidebarOverflow: sidebar
        ? sidebar.scrollWidth > sidebar.clientWidth
        : false,
      headerHeight: header?.getBoundingClientRect().height ?? 0,
      h1Height: h1?.getBoundingClientRect().height ?? 0,
    };
  });
  expect(metrics.docOverflow).toBe(false);
  expect(metrics.sidebarOverflow).toBe(false);
  expect(metrics.headerHeight).toBeLessThanOrEqual(64);
  expect(metrics.h1Height).toBeLessThanOrEqual(32);
}

const VIEWPORTS_AND_THEMES = [
  { width: 1440, height: 900, theme: "light" as const },
  { width: 1440, height: 900, theme: "dark" as const },
  { width: 1024, height: 768, theme: "light" as const },
];

test.describe("Item 39: Sync Health Card, /pulse Auto-Sync & Freshness, /venues Error Stage & Deferred Count", () => {
  test("/settings renders 6-module SyncHealthCard with Scroll-Spy, read-only recheck, and dual-theme multi-viewport polish", async ({
    page,
  }) => {
    const { consoleErrors, preloadWarnings, pageErrors } =
      attachErrorGuards(page);

    let healthCalls = 0;
    const healthMethods: string[] = [];

    const initialHealth = {
      checkedAt: "2026-12-22T13:30:00.000Z",
      overall: "degraded",
      modules: [
        {
          id: "patrol",
          name: "日常文献巡检",
          enabled: true,
          autoScheduled: true,
          status: "healthy",
          scheduleLabel: "每日 08:00 / 20:00",
          lastAttemptAt: "2026-12-22T12:00:00.000Z",
          lastSuccessAt: "2026-12-22T12:01:00.000Z",
          nextScheduledAt: "2026-12-23T00:00:00.000Z",
          lastTrigger: "auto",
          summary: "上次新增 6 篇，0 个来源失败",
          issues: [],
        },
        {
          id: "news",
          name: "学术热点新闻",
          enabled: true,
          autoScheduled: true,
          status: "degraded",
          scheduleLabel: "每日 06:00 / 12:00 / 15:00 / 18:00 / 21:00",
          lastAttemptAt: "2026-12-22T13:00:00.000Z",
          lastSuccessAt: "2026-12-22T13:00:00.000Z",
          nextScheduledAt: "2026-12-22T22:00:00.000Z",
          lastTrigger: "auto",
          summary: "1 个来源失败，0 个来源未解析到文章",
          issues: [
            {
              target: "reddit-ml",
              stage: "fetch",
              message: "新闻源请求失败",
            },
          ],
        },
        {
          id: "serendipity",
          name: "每日破茧一文",
          enabled: true,
          autoScheduled: true,
          status: "healthy",
          scheduleLabel: "每日 06:00",
          lastAttemptAt: "2026-12-21T22:00:00.000Z",
          lastSuccessAt: "2026-12-21T22:01:00.000Z",
          nextScheduledAt: "2026-12-22T22:00:00.000Z",
          lastTrigger: "auto",
          summary: "已生成破茧一文",
          issues: [],
        },
        {
          id: "deadlines",
          name: "截稿与放榜监控",
          enabled: true,
          autoScheduled: true,
          status: "degraded",
          scheduleLabel: "每日 08:00",
          lastAttemptAt: "2026-12-22T13:26:00.000Z",
          lastSuccessAt: "2026-12-22T00:05:00.000Z",
          nextScheduledAt: "2026-12-23T00:00:00.000Z",
          lastTrigger: "manual",
          summary: "1 个放榜目标失败，3 篇待推送",
          issues: [
            {
              target: "CLIM",
              stage: "primary",
              message: "DBLP 人机校验",
            },
            {
              target: "待推送论文",
              stage: "import",
              message: "3 篇等待后续推送",
            },
          ],
        },
        {
          id: "backup",
          name: "自动备份",
          enabled: true,
          autoScheduled: true,
          status: "healthy",
          scheduleLabel: "每 24 小时",
          lastAttemptAt: "2026-12-22T04:00:00.000Z",
          lastSuccessAt: "2026-12-22T04:00:00.000Z",
          nextScheduledAt: "2026-12-23T04:00:00.000Z",
          lastTrigger: "auto",
          summary: "本地快照已生成",
          issues: [],
        },
        {
          id: "downloads",
          name: "下载目录监听",
          enabled: false,
          autoScheduled: false,
          status: "idle",
          scheduleLabel: "实时监听 + 15 分钟兜底",
          lastAttemptAt: null,
          lastSuccessAt: null,
          nextScheduledAt: null,
          lastTrigger: null,
          summary: "未监听",
          issues: [],
        },
      ],
    };

    const recoveredHealth = {
      ...initialHealth,
      checkedAt: "2026-12-22T13:32:00.000Z",
      overall: "healthy",
      modules: initialHealth.modules.map((m) =>
        m.id === "news" || m.id === "deadlines"
          ? {
              ...m,
              status: "healthy",
              summary: m.id === "news" ? "0 个来源失败，0 个来源未解析到文章" : "0 个放榜目标失败，0 篇待推送",
              issues: [],
            }
          : m,
      ),
    };

    await page.route("**/api/sync/health", async (route) => {
      healthMethods.push(route.request().method());
      healthCalls += 1;
      await route.fulfill({
        status: 200,
        json: healthCalls === 1 ? initialHealth : recoveredHealth,
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings");

    const syncCard = page.locator('[data-sync-health-card="true"]');
    await expect(syncCard).toBeVisible();
    await expect(
      syncCard.locator('[data-sync-health-overall="true"]'),
    ).toHaveText("部分降级");
    await expect(syncCard.locator("[data-sync-module]")).toHaveCount(6);

    // Healthy patrol row has zero issues sub-block; degraded rows show restrained issues
    await expect(
      syncCard.locator('[data-sync-issues="patrol"]'),
    ).toHaveCount(0);
    await expect(
      syncCard.locator('[data-sync-issues="news"]'),
    ).toContainText("reddit-ml");
    await expect(
      syncCard.locator('[data-sync-issues="deadlines"]'),
    ).toContainText("CLIM · 主源查询 · DBLP 人机校验");
    await expect(
      syncCard.locator('[data-sync-times="patrol"]'),
    ).toContainText("自动");
    await expect(
      syncCard.locator('[data-sync-times="deadlines"]'),
    ).toContainText("手动");

    // Scroll-Spy includes 同步健康 tab and jumps cleanly
    const syncTab = page.locator('[data-settings-tab="sync-health"]');
    await expect(syncTab).toHaveText("同步健康");
    await syncTab.click();
    await expect(syncTab).toHaveAttribute("aria-current", "true");

    // Multi-viewport + dual-theme checks (1440x900 light/dark + 1024x768 light)
    for (const vp of VIEWPORTS_AND_THEMES) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await setTheme(page, vp.theme);
      await assertNoOverflowAndSingleRowToolbar(page);
      await assertZeroKbdAndShortcutsIgnored(page);
      // Verify anchor bar stays cleanly inside viewport width with zero horizontal overflow
      const tabBarOverflow = await page
        .locator('[data-settings-anchor-tabs="true"]')
        .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(tabBarOverflow).toBe(false);
    }

    // Read-only recheck updates overall state without POST/PUT
    await page.locator('[data-sync-health-recheck="true"]').click();
    await expect(
      syncCard.locator('[data-sync-health-overall="true"]'),
    ).toHaveText("运行正常");
    await expect(
      syncCard.locator('[data-sync-issues="deadlines"]'),
    ).toHaveCount(0);
    expect(healthCalls).toBeGreaterThanOrEqual(2);
    expect(healthMethods.every((m) => m === "GET")).toBe(true);

    expect(consoleErrors).toEqual([]);
    expect(preloadWarnings).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("/pulse keeps Serendipity above Academic News, separates content/check timestamps, and auto-syncs read-only at scheduled slot", async ({
    page,
  }) => {
    const { consoleErrors, preloadWarnings, pageErrors } =
      attachErrorGuards(page);

    // Install fake clock 15 seconds before the 12:00 Shanghai slot (2026-12-22T11:59:45+08:00)
    const startMs = Date.parse("2026-12-22T11:59:45+08:00");
    const day = "2026-12-22";
    await page.clock.install({ time: startMs });

    const newsRequests: string[] = [];
    const refreshPostCalls: string[] = [];
    let slotArrived = false;

    const baseItem = {
      id: "news-slot-1",
      day,
      category: "学术圈热议",
      firstSeenAt: "2026-12-22T01:00:00.000Z",
      batchSlot: "06:00",
      isNew: false,
      userAction: null,
      personalizedReason: null,
      headlineZh: "ICML 公布最新开放评审流程细节",
      summaryZh: "组委会公开了可复核的评审流程与申诉机制。",
      commentaryZh: "",
      newsKind: "conference",
      conferenceTag: "ICML",
      sourceName: "顶会公告",
      sourceUrl: "https://example.org/icml-2026",
      publishedAt: "2026-12-22T00:30:00.000Z",
      rank: 1,
      createdAt: "2026-12-22T01:00:00.000Z",
    };

    const refreshedItem = {
      ...baseItem,
      id: "news-slot-2",
      batchSlot: "12:00",
      isNew: true,
      headlineZh: "ACL 2026 公开多模态评测基准数据集",
      summaryZh: "基准包含完整的评测脚本与复现说明。",
      sourceUrl: "https://example.org/acl-2026",
      createdAt: "2026-12-22T04:00:10.000Z",
    };

    await page.route("**/api/news/refresh", async (route) => {
      refreshPostCalls.push(route.request().url());
      await route.abort();
    });

    await page.route("**/api/news/schedule", async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          enabled: true,
          slots: ["06:00", "12:00", "15:00", "18:00", "21:00"],
          timezone: "Asia/Shanghai",
          lastSlotRunAt: "2026-12-22T01:00:00.000Z",
          nextSlotAt: "2026-12-22T04:00:00.000Z",
        },
      });
    });

    await page.route("**/api/news/dates", async (route) => {
      await route.fulfill({
        status: 200,
        json: [{ day, count: slotArrived ? 2 : 1 }],
      });
    });

    await page.route("**/api/news/preferences", async (route) => {
      await route.fulfill({
        status: 200,
        json: { topCategories: [], topKeywords: [], totalInteractions: 0 },
      });
    });

    await page.route("**/api/news/serendipity*", async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          paper: {
            day,
            title: "Sparse Retrieval Graphs for Adaptive Indexing",
            authors: ["Lin Wei", "Sarah Chen"],
            venue: "CLIM",
            year: 2026,
            discipline: "信息检索",
            externalUrl: "https://example.org/serendipity-1",
            doi: "10.1000/serendipity-1",
            abstract: "Sparse graph indexing.",
            whyReadZh: "提出可检验的稀疏索引图机制。",
            crossDomainInsightZh: "可迁移至在线检索策略。",
            sharpTakeZh: "实证清晰。",
            savedPaperId: null,
            createdAt: "2026-12-21T22:00:00.000Z",
          },
          reading: {
            originalityType: "原创机制",
            breakthroughMechanism: "提出可检验的稀疏索引图机制。",
            transferIdea: "可迁移至在线检索策略。",
            whyNotSurvey: "包含公开语料对照实验。",
          },
        },
      });
    });

    await page.route(/\/api\/news\?/, async (route) => {
      const reqUrl = route.request().url();
      newsRequests.push(reqUrl);
      if (slotArrived && reqUrl.includes("cachedOnly=1")) {
        await route.fulfill({
          status: 200,
          json: {
            day,
            items: [refreshedItem, baseItem],
            sourcesChecked: ["顶会公告"],
            failedSources: [],
            contentUpdatedAt: "2026-12-22T04:00:10.000Z",
            lastCheckedAt: "2026-12-22T04:00:10.000Z",
            staleReason: null,
            generatedAt: "2026-12-22T04:00:10.000Z",
          },
        });
        return;
      }

      // Initial payload: content updated at 09:00+08:00, last checked just now at 11:59:30+08:00
      await route.fulfill({
        status: 200,
        json: {
          day,
          items: [baseItem],
          sourcesChecked: ["顶会公告"],
          failedSources: [],
          contentUpdatedAt: "2026-12-22T01:00:00.000Z",
          lastCheckedAt: "2026-12-22T03:59:30.000Z",
          staleReason: "暂无新入选文章",
          generatedAt: "2026-12-22T01:00:00.000Z",
        },
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/pulse");

    const serendipity = page.locator('[data-serendipity-card="true"]');
    const masthead = page.locator('[data-news-masthead="true"]');
    await expect(serendipity).toBeVisible();
    await expect(masthead).toBeVisible();

    // Red line: Serendipity strictly above Academic News
    const serBox = await serendipity.boundingBox();
    const headBox = await masthead.boundingBox();
    expect(serBox).not.toBeNull();
    expect(headBox).not.toBeNull();
    expect(serBox!.y + serBox!.height).toBeLessThanOrEqual(headBox!.y);

    // Check vs content time separation + restrained staleReason
    const freshness = page.locator('[data-news-freshness="true"]');
    await expect(freshness).toHaveAttribute("data-freshness-separated", "true");
    await expect(freshness).toContainText("内容更新 09:00 · 刚刚检查");
    await expect(page.locator('[data-news-stale-reason="true"]')).toHaveText(
      "暂无新入选文章",
    );

    // Fast-forward 61s from 11:59:45 -> 12:00:46+08:00 (past 12:00 + 45s grace)
    slotArrived = true;
    await page.clock.fastForward(61_000);

    await expect(
      page.getByText("ACL 2026 公开多模态评测基准数据集"),
    ).toBeVisible();
    expect(
      newsRequests.some((u) => u.includes(`day=${day}`) && u.includes("cachedOnly=1")),
    ).toBe(true);
    expect(refreshPostCalls).toEqual([]);

    // Freshness collapses back to single concise time once contentUpdatedAt matches lastCheckedAt
    await expect(freshness).toHaveAttribute(
      "data-freshness-separated",
      "false",
    );
    await expect(freshness).toContainText("更新于 12:00");
    await expect(page.locator('[data-news-stale-reason="true"]')).toHaveCount(0);

    for (const vp of VIEWPORTS_AND_THEMES) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await setTheme(page, vp.theme);
      await assertNoOverflowAndSingleRowToolbar(page);
      await assertZeroKbdAndShortcutsIgnored(page);
    }

    expect(consoleErrors).toEqual([]);
    expect(preloadWarnings).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("/venues?tab=deadlines displays translated errorStage and deferredCount cleanly across themes and viewports", async ({
    page,
  }) => {
    const { consoleErrors, preloadWarnings, pageErrors } =
      attachErrorGuards(page);

    await page.route("**/api/deadlines?*", async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as {
        items: Array<{
          id: string;
          isTracked: boolean;
          releaseWatch: Record<string, unknown>;
        }>;
        stats: {
          total: number;
          tracked: number;
          upcoming: number;
          awaitingPublicList: number;
        };
      };

      const items = json.items.map((item) => {
        if (item.id === "iclr-2027") {
          return {
            ...item,
            isTracked: true,
            releaseWatch: {
              ...item.releaseWatch,
              status: "error",
              errorStage: "fallback",
              deferredCount: 0,
              note: "DBLP 返回 202，备源 Crossref 查询超时，可点击检查放榜重试",
              enabled: true,
            },
          };
        }
        if (item.id === "clim-2027") {
          return {
            ...item,
            isTracked: true,
            releaseWatch: {
              ...item.releaseWatch,
              status: "awaiting_public_list",
              deferredCount: 4,
              note: "本轮已导入当日配额上限，剩余高相关论文将自动分批推送",
              enabled: true,
            },
          };
        }
        return item;
      });

      await route.fulfill({
        response,
        json: {
          items,
          stats: {
            total: items.length,
            tracked: items.filter((i) => i.isTracked).length,
            upcoming: json.stats.upcoming,
            awaitingPublicList: items.filter(
              (i) => i.releaseWatch.status === "awaiting_public_list",
            ).length,
          },
        },
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/venues?tab=deadlines");

    const iclrCard = page.locator('[data-deadline-card="iclr-2027"]');
    await expect(iclrCard).toBeVisible();
    await expect(
      iclrCard.locator('[data-release-status="error"]'),
    ).toHaveText("探测异常（可重试）");
    await expect(
      iclrCard.locator('[data-release-error-stage="fallback"]'),
    ).toHaveText("备源查询");
    await expect(
      iclrCard.locator('[data-release-note="iclr-2027"]'),
    ).toContainText("备源 Crossref 查询超时");

    const climCard = page.locator('[data-deadline-card="clim-2027"]');
    await expect(climCard).toBeVisible();
    await expect(
      climCard.locator('[data-release-deferred="clim-2027"]'),
    ).toHaveText("另有 4 篇高相关待下轮自动推送");

    for (const vp of VIEWPORTS_AND_THEMES) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await setTheme(page, vp.theme);
      await assertNoOverflowAndSingleRowToolbar(page);
      await assertZeroKbdAndShortcutsIgnored(page);
    }

    expect(consoleErrors).toEqual([]);
    expect(preloadWarnings).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
