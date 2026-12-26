import { test, expect, type Page } from "@playwright/test";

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
    try {
      window.localStorage.setItem("folio:theme-mode", mode);
    } catch {
      // ignore storage errors
    }
  }, theme);
}

async function assertZeroKbdAndShortcutsIgnored(page: Page) {
  await expect(page.locator("kbd")).toHaveCount(0);
  const urlBefore = page.url();
  await page.locator("main").click({ position: { x: 8, y: 8 } });
  for (const key of ["j", "k", "s", "x"]) {
    await page.keyboard.press(key);
  }
  expect(page.url()).toBe(urlBefore);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
}

async function assertNoOverflowAndSingleRowToolbar(page: Page) {
  const metrics = await page.evaluate(() => {
    const header = document.querySelector("header.toolbar");
    const h1 = header?.querySelector("h1");
    const tabs = header?.querySelector('[data-venues-view-tabs="true"]');
    const actions = header?.querySelector('[data-deadlines-actions="true"]');
    const sidebar = document.querySelector("aside.sidebar");
    return {
      docOverflow: document.documentElement.scrollWidth > window.innerWidth,
      sidebarOverflow: sidebar
        ? sidebar.scrollWidth > sidebar.clientWidth
        : false,
      headerHeight: header?.getBoundingClientRect().height ?? 0,
      h1Top: h1?.getBoundingClientRect().top ?? 0,
      tabsTop: tabs?.getBoundingClientRect().top ?? 0,
      actionsTop: actions?.getBoundingClientRect().top ?? 0,
    };
  });
  expect(metrics.docOverflow).toBe(false);
  expect(metrics.sidebarOverflow).toBe(false);
  expect(metrics.headerHeight).toBeLessThanOrEqual(64);
  expect(Math.abs(metrics.tabsTop - metrics.h1Top)).toBeLessThanOrEqual(14);
  if (metrics.actionsTop > 0) {
    expect(Math.abs(metrics.actionsTop - metrics.h1Top)).toBeLessThanOrEqual(
      14,
    );
  }
}

test.describe("Item 36: Deadlines & Release Radar Apple HIG UI + /triage arrivalTag", () => {
  test("supports segmented switching, filtering, Beijing timelines, release watch actions, .ics export, and multi-viewport dual-theme polish", async ({
    page,
    request,
  }, testInfo) => {
    const { consoleErrors, preloadWarnings, pageErrors } =
      attachErrorGuards(page);

    // Ensure the live .ics API returns valid RFC 5545 calendar data.
    const icsResp = await request.get("/api/deadlines/ics?id=iclr-2027");
    expect(icsResp.status()).toBe(200);
    expect(icsResp.headers()["content-type"]).toContain("text/calendar");
    expect(await icsResp.text()).toContain("BEGIN:VCALENDAR");

    // Fetch real server-built /api/deadlines payload and augment ICLR 2027 with awaiting_public_list state for deterministic UI verification.
    let iclrState: {
      status: "awaiting_public_list" | "synced";
      enabled: boolean;
      importedCount: number;
      matchedCount: number;
      acceptedTotal: number;
      note: string;
    } = {
      status: "awaiting_public_list",
      enabled: true,
      importedCount: 0,
      matchedCount: 0,
      acceptedTotal: 0,
      note: "放榜日已过，PaperCopilot 公开录用名单尚未更新（当前快照 42,762 篇投稿，Active 等状态不计为录用，抽样未见录用标记），系统将每日自动复查 · openreview_challenge_fallback_papercopilot",
    };

    const recordedSyncCalls: number[] = [];
    const recordedCheckPayloads: Array<Record<string, unknown>> = [];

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
              ...iclrState,
            },
          };
        }
        if (item.id === "icml-2027") {
          // Priority is a user preference, never seeded by the public catalog.
          return { ...item, isTracked: true, domainCore: true };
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

    await page.route("**/api/deadlines/sync", async (route) => {
      recordedSyncCalls.push(Date.now());
      await route.fulfill({
        status: 200,
        json: { updated: 2, failed: [] },
      });
    });

    await page.route("**/api/releases/check", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      const rawBody = route.request().postData();
      const payload = rawBody
        ? (JSON.parse(rawBody) as Record<string, unknown>)
        : {};
      recordedCheckPayloads.push(payload);

      if (payload.id === "iclr-2027" && typeof payload.enabled === "boolean") {
        iclrState = { ...iclrState, enabled: payload.enabled };
      } else if (payload.id === "iclr-2027") {
        iclrState = {
          status: "synced",
          enabled: iclrState.enabled,
          acceptedTotal: 5355,
          matchedCount: 4,
          importedCount: 3,
          note: "已通过 PaperCopilot 镜像完成放榜同步",
        };
      }

      await route.fulfill({
        status: 200,
        json: {
          items: [
            {
              id: "iclr-2027",
              title: "ICLR",
              venueId: null,
              year: 2027,
              status: iclrState.status,
              lastCheckedAt: "2026-12-22T00:00:00.000Z",
              lastSyncedAt:
                iclrState.status === "synced"
                  ? "2026-12-22T00:00:00.000Z"
                  : null,
              acceptedTotal: iclrState.acceptedTotal,
              matchedCount: iclrState.matchedCount,
              importedCount: iclrState.importedCount,
              sourceUsed: "papercopilot",
              note: iclrState.note,
              enabled: iclrState.enabled,
            },
          ],
        },
      });
    });

    // 1. Segmented control on /venues (default coverage -> switch to deadlines -> reload persists)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/venues");
    const viewTabs = page.locator('[data-venues-view-tabs="true"]');
    await expect(viewTabs).toBeVisible();
    await expect(
      viewTabs.locator('[data-venues-tab="coverage"]'),
    ).toHaveAttribute("aria-pressed", "true");

    await viewTabs.locator('[data-venues-tab="deadlines"]').click();
    await expect(page).toHaveURL(/\/venues\?tab=deadlines$/);
    await expect(page.locator('[data-deadlines-view="true"]')).toBeVisible();

    await page.reload();
    await expect(page).toHaveURL(/\/venues\?tab=deadlines$/);
    await expect(
      viewTabs.locator('[data-venues-tab="deadlines"]'),
    ).toHaveAttribute("aria-pressed", "true");

    // 2. Verify ICLR 2027 awaiting_public_list card, Beijing timeline, countdown & links
    const iclrCard = page.locator('[data-deadline-card="iclr-2027"]');
    await expect(iclrCard).toBeVisible();
    await expect(iclrCard).toContainText("ICLR 2027");
    await expect(iclrCard.locator('[data-rank-badge="iclr-2027"]')).toHaveText(
      "CCF A",
    );
    await expect(
      iclrCard.locator('[data-release-status="awaiting_public_list"]'),
    ).toHaveText("等待公开录用名单");
    await expect(iclrCard.locator('[data-release-note="iclr-2027"]')).toContainText(
      "42,762",
    );
    await expect(
      iclrCard.locator('[data-deadline-timeline="iclr-2027"]'),
    ).toContainText("2026-12-17");
    await expect(iclrCard.locator('[data-countdown="iclr-2027"]')).toBeVisible();
    await expect(
      iclrCard.locator('[data-single-ics="iclr-2027"]'),
    ).toHaveAttribute("href", "/api/deadlines/ics?id=iclr-2027");
    await expect(
      page.locator('[data-deadlines-ics-link="true"]'),
    ).toHaveAttribute("href", "/api/deadlines/ics?scope=tracked");

    // 3. Multi-viewport & Dual-theme checks (1440x900 light, 1440x900 dark, 1024x768 light)
    for (const checkCase of [
      { width: 1440, height: 900, theme: "light" as const },
      { width: 1440, height: 900, theme: "dark" as const },
      { width: 1024, height: 768, theme: "light" as const },
    ]) {
      await page.setViewportSize({
        width: checkCase.width,
        height: checkCase.height,
      });
      await setTheme(page, checkCase.theme);
      await assertNoOverflowAndSingleRowToolbar(page);
      await assertZeroKbdAndShortcutsIgnored(page);
      await page.screenshot({
        path: testInfo.outputPath(
          `deadlines-${checkCase.width}x${checkCase.height}-${checkCase.theme}.png`,
        ),
        animations: "disabled",
      });
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await setTheme(page, "light");

    // 4. Filtering & Search interactions
    await page.locator('[data-summary-awaiting="true"]').click();
    await expect(page.locator('[data-deadline-card]')).toHaveCount(1);
    await expect(iclrCard).toBeVisible();

    // Switch to all conferences & filter Other
    await page
      .locator('[data-deadlines-scope-tabs="true"] [data-scope="all"]')
      .click();
    await expect(
      page.locator('[data-deadlines-ics-link="true"]'),
    ).toHaveAttribute("href", "/api/deadlines/ics?scope=all");
    await page
      .locator('[data-deadlines-stage-tabs="true"] [data-stage-filter="all"]')
      .click();
    await page.locator('[data-deadlines-rank-select="true"]').selectOption("priority");
    await expect(page.locator('[data-deadline-card="icml-2027"]')).toBeVisible();
    await expect(
      page.locator('[data-rank-badge="icml-2027"]'),
    ).toHaveText("优先来源");

    // Search with zero matches shows clean empty state with reset
    await page.locator('[data-deadlines-search="true"]').fill("no-such-conf-xyz");
    await expect(page.getByText("没有匹配的会议截稿")).toBeVisible();
    await page.getByRole("button", { name: "重置筛选" }).click();
    await expect(iclrCard).toBeVisible();

    // 5. Calendar sync, global release check, watch switch, and single-conference release check
    await page.locator('[data-deadlines-sync-btn="true"]').click();
    await expect(page.getByText("截稿日历已同步：更新 2 届会议")).toBeVisible();
    expect(recordedSyncCalls.length).toBe(1);

    await page.locator('[data-deadlines-check-btn="true"]').click();
    await expect(page.getByText(/仍在等待公开录用名单/)).toBeVisible();
    expect(recordedCheckPayloads[0]).toEqual({});

    const watchSwitch = page.locator('[data-watch-switch="iclr-2027"]');
    await expect(watchSwitch).toBeChecked();
    await watchSwitch.click();
    await expect(watchSwitch).not.toBeChecked();
    expect(recordedCheckPayloads[1]).toEqual({ id: "iclr-2027", enabled: false });

    await page.locator('[data-check-release="iclr-2027"]').click();
    await expect(
      iclrCard.locator('[data-release-status="synced"]'),
    ).toContainText("已严筛同步 3 篇进待审阅");
    await expect(
      iclrCard.locator('[data-release-status="synced"]'),
    ).toHaveAttribute("href", "/triage");

    // Switch back to 刊会覆盖 verifies zero regression
    await viewTabs.locator('[data-venues-tab="coverage"]').click();
    await expect(page).toHaveURL(/\/venues\?tab=coverage$/);
    await expect(page.locator('[data-patrol-card="true"]')).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(preloadWarnings).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("/triage requests arrivalTag=1 and displays a restrained arrival badge in both swipe and list modes", async ({
    page,
  }) => {
    const { consoleErrors, preloadWarnings, pageErrors } =
      attachErrorGuards(page);

    const radarRequestUrls: string[] = [];
    const mockTaggedItems = [
      {
        id: "rad-arrival-1",
        uniqueKey: "doi:10.1000/iclr-2027-arrival",
        venueId: null,
        editionId: null,
        venueFullName: "International Conference on Learning Representations",
        venueAbbr: "ICLR",
        venueTier: "CCF-A",
        title:
          "Sparse Index Graphs for Longitudinal Document Retrieval",
        authors: ["Lin Wei", "Sarah Chen"],
        authorProfiles: [
          {
            name: "Lin Wei",
            openAlexId: null,
            orcid: null,
            affiliation: "Tsinghua University",
            position: "first",
            isCorresponding: false,
          },
          {
            name: "Sarah Chen",
            openAlexId: null,
            orcid: null,
            affiliation: "Stanford University",
            position: "last",
            isCorresponding: true,
          },
        ],
        abstract:
          "We present sparse index graphs for longitudinal document retrieval across large-scale multilingual search benchmarks.",
        doi: "10.1000/iclr-2027-arrival",
        arxivId: null,
        externalUrl: "https://openreview.net/forum?id=iclr2027demo",
        oaPdfUrl: null,
        citationCount: 12,
        publishedAt: "2027-04-26",
        publicationDate: "2027-04-26",
        fetchedAt: "2026-12-22T00:00:00.000Z",
        aiScore: 91,
        entryScore: 91,
        aiTldr: "用稀疏索引图建模长期文档分布变化。",
        aiTransferNote: "可直接迁移至图分析实验。",
        matchedDirectionIds: [],
        triageStatus: "new",
        arrivalTag: "新放榜 · ICLR 2027",
      },
    ];

    await page.route("**/api/radar/counts*", (route) =>
      route.fulfill({
        json: {
          total: 1,
          directions: [],
          statuses: { new: 1, saved: 0, dismissed: 0 },
        },
      }),
    );

    await page.route("**/api/radar?*", (route) => {
      radarRequestUrls.push(route.request().url());
      return route.fulfill({
        headers: {
          "X-Folio-Feed-Meta": JSON.stringify({
            total: 1,
            lowCount: 0,
            pageSize: 40,
            hasMore: false,
            nextCursor: null,
          }),
        },
        json: mockTaggedItems,
      });
    });

    await page.route("**/api/directions*", (route) =>
      route.fulfill({ json: [] }),
    );
    await page.route("**/api/venues*", (route) =>
      route.fulfill({ json: [] }),
    );
    await page.route("**/api/papers*", (route) =>
      route.fulfill({ json: [] }),
    );

    for (const checkCase of [
      { width: 1440, height: 900, theme: "light" as const },
      { width: 1440, height: 900, theme: "dark" as const },
      { width: 1024, height: 768, theme: "light" as const },
    ]) {
      await page.setViewportSize({
        width: checkCase.width,
        height: checkCase.height,
      });
      await page.goto("/triage");
      await setTheme(page, checkCase.theme);

      // Verify swipe card displays the restrained arrival badge cleanly on a single line
      const swipeBadge = page
        .locator('[data-story-card="true"] [data-arrival-tag="true"]')
        .first();
      await expect(swipeBadge).toBeVisible();
      await expect(swipeBadge).toHaveText("新放榜 · ICLR 2027");
      const swipeBox = await swipeBadge.boundingBox();
      expect(swipeBox).not.toBeNull();
      expect(swipeBox!.height).toBeLessThanOrEqual(28);

      // Switch to list mode and verify arrival badge in both queue card and inspector eyebrow
      await page.getByRole("button", { name: "列表", exact: true }).click();
      const queueBadge = page
        .locator('[data-triage-queue="true"] [data-arrival-tag="true"]')
        .first();
      await expect(queueBadge).toBeVisible();
      await expect(queueBadge).toHaveText("新放榜 · ICLR 2027");
      const queueBox = await queueBadge.boundingBox();
      expect(queueBox).not.toBeNull();
      expect(queueBox!.height).toBeLessThanOrEqual(26);

      const detailBadge = page
        .locator('article[aria-label="论文详情"] [data-arrival-tag="true"]')
        .first();
      await expect(detailBadge).toBeVisible();
      await expect(detailBadge).toHaveText("新放榜 · ICLR 2027");

      // Switch back to swipe for next iteration
      await page.getByRole("button", { name: "刷流", exact: true }).click();

      await assertZeroKbdAndShortcutsIgnored(page);
    }

    expect(
      radarRequestUrls.some((url) => url.includes("arrivalTag=1")),
    ).toBe(true);
    expect(consoleErrors).toEqual([]);
    expect(preloadWarnings).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
