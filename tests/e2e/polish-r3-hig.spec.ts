import { expect, test, type Page } from "@playwright/test";

function attachErrorGuards(
  page: Page,
  options?: { allow404ResourceError?: boolean },
) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (
      options?.allow404ResourceError &&
      text.includes("status of 404") &&
      text.includes("Failed to load resource")
    ) {
      return;
    }
    consoleErrors.push(text);
  });
  page.on("pageerror", (err) => {
    pageErrors.push(String(err));
  });
  return { consoleErrors, pageErrors };
}

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((t) => {
    window.localStorage.setItem("folio-theme", t);
    document.documentElement.dataset.theme = t;
    document.documentElement.dataset.themePref = t;
    document.documentElement.style.colorScheme = t;
  }, theme);
}

async function pressForbiddenShortcuts(page: Page) {
  for (const key of ["j", "k", "s", "x", "J", "K", "S", "X"]) {
    await page.keyboard.press(key);
  }
}

function parseRgb(cssColor: string): [number, number, number] {
  const match = cssColor.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
  if (!match) {
    throw new Error(`Unexpected RGB color format: ${cssColor}`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
  );
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const l1 = relativeLuminance(parseRgb(fgCss));
  const l2 = relativeLuminance(parseRgb(bgCss));
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

const VIEWPORTS: Array<{ width: number; height: number }> = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
];

const SEMANTIC_TOKENS = [
  "--danger",
  "--danger-solid",
  "--danger-on-solid",
  "--danger-tint",
  "--danger-border",
  "--sky",
  "--sky-tint",
  "--orange",
  "--orange-tint",
  "--status-idle",
  "--status-success",
  "--status-progress",
  "--status-warning",
  "--status-danger",
] as const;

test.describe("Folio Round 3 Apple HIG Boundaries, Theme Tokens & Swipe Progress (PR-3C)", () => {
  test("Unknown route renders refined dual-theme Chinese 404 page and links cleanly back to /triage", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorGuards(page, {
      allow404ResourceError: true,
    });

    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      const response = await page.goto("/nonexistent-folio-page");
      expect(response?.status()).toBe(404);

      const notFoundRoot = page.locator('[data-not-found-page="true"]');
      await expect(notFoundRoot).toBeVisible();
      await expect(notFoundRoot).toContainText("openFOLIO · 404");
      await expect(notFoundRoot).toContainText("你的本地开源科研雷达。");
      expect(
        await notFoundRoot
          .locator('img[src="/icon.svg"]')
          .first()
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      ).toBeGreaterThan(0);
      await expect(
        page.getByRole("heading", { name: "找不到这个页面" }),
      ).toBeVisible();

      const backLink = page.getByRole("link", { name: "返回待审阅" });
      await expect(backLink).toBeVisible();
      await expect(backLink).toHaveAttribute("href", "/triage");

      // Verify both light (Paper White) and dark (Obsidian Studio) themes resolve cleanly
      await setTheme(page, "light");
      const lightBg = await notFoundRoot.evaluate(
        (el) => getComputedStyle(el).backgroundColor,
      );
      await setTheme(page, "dark");
      const darkBg = await notFoundRoot.evaluate(
        (el) => getComputedStyle(el).backgroundColor,
      );
      expect(lightBg).toBe("rgb(247, 247, 245)");
      expect(darkBg).toBe("rgb(11, 13, 17)");
      expect(lightBg).not.toBe(darkBg);

      // No keyboard shortcuts
      expect(await page.locator("kbd").count()).toBe(0);
      const urlBefore = page.url();
      await pressForbiddenShortcuts(page);
      expect(page.url()).toBe(urlBefore);
    }

    // Clicking "返回待审阅" navigates to /triage
    await setTheme(page, "light");
    await page.getByRole("link", { name: "返回待审阅" }).click();
    await expect(page).toHaveURL(/\/triage$/);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("Pulse semantic theme tokens resolve in light/dark with Apple-blue unread dot and single calm meta tag", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorGuards(page);
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const nowIso = new Date().toISOString();

    await page.route("**/api/news/dates", (route) =>
      route.fulfill({ json: [{ day: today, count: 2 }] }),
    );
    await page.route("**/api/news/schedule", (route) =>
      route.fulfill({
        json: {
          enabled: true,
          slots: ["08:00", "18:00"],
          timezone: "Asia/Shanghai",
          lastSlotRunAt: nowIso,
          nextSlotAt: null,
        },
      }),
    );
    await page.route("**/api/news/preferences", (route) =>
      route.fulfill({
        json: {
          topCategories: [
            { category: "开源社区", score: 4 },
            { category: "算力与芯片", score: -2 },
          ],
          topKeywords: [{ keyword: "Information Retrieval", score: 3 }],
          totalInteractions: 6,
        },
      }),
    );
    await page.route("**/api/news/serendipity*", (route) =>
      route.fulfill({ json: { day: today, paper: null, cached: true } }),
    );
    await page.route("**/api/news?*", (route) =>
      route.fulfill({
        json: {
          day: today,
          sourcesChecked: ["量子位", "OpenReview"],
          failedSources: [],
          generatedAt: nowIso,
          items: [
            {
              id: "r3-news-1",
              day: today,
              category: "开源社区",
              firstSeenAt: nowIso,
              batchSlot: "08:00",
              isNew: true,
              userAction: null,
              personalizedReason: "匹配你的研究方向",
              headlineZh: "开源数据分析评测基准发布新版评测脚本",
              summaryZh:
                "项目公开了完整的跨语种评测数据集与基线复现脚本，便于研究者对比检索建模效果。",
              commentaryZh: null,
              newsKind: "community",
              conferenceTag: null,
              sourceName: "社区测试源",
              sourceUrl: "https://example.org/r3-news-1",
              publishedAt: nowIso,
              rank: 1,
              createdAt: nowIso,
            },
          ],
        },
      }),
    );

    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.goto("/pulse");
      const newDot = page.locator('[data-news-new-badge="true"]').first();
      await expect(newDot).toBeVisible();
      await expect(page.getByText("NEW", { exact: true })).toHaveCount(0);

      for (const theme of ["light", "dark"] as const) {
        await setTheme(page, theme);

        // Verify all new dual-theme semantic tokens resolve cleanly
        const resolvedTokens = await page.evaluate((names) => {
          const style = getComputedStyle(document.documentElement);
          return Object.fromEntries(
            names.map((name) => [name, style.getPropertyValue(name).trim()]),
          );
        }, SEMANTIC_TOKENS);

        for (const name of SEMANTIC_TOKENS) {
          expect(resolvedTokens[name]).toBeTruthy();
        }

        // Verify Apple-blue unread dot resolves to themed --accent
        await expect(newDot).toHaveCSS(
          "background-color",
          theme === "light" ? "rgb(0, 102, 204)" : "rgb(88, 166, 255)",
        );

        // Verify at most 1 low-saturation meta tag per card & Apple-blue active kind pill
        const metaTags = page
          .locator('[data-news-card="true"]')
          .first()
          .locator('[data-news-meta-tag="true"]');
        await expect(metaTags).toHaveCount(1);

        const activeKindPill = page
          .locator('[data-news-kind-strip="true"] button[aria-pressed="true"]')
          .first();
        await expect(activeKindPill).toBeVisible();
        await expect(activeKindPill).toHaveCSS(
          "color",
          theme === "light" ? "rgb(0, 102, 204)" : "rgb(88, 166, 255)",
        );

        // Verify news headline maintains >= 4.5 WCAG AA contrast against card surface
        const headlineContrast = await page.evaluate(() => {
          const headline = document.querySelector('[data-news-card="true"] h3');
          const list = document.querySelector('[data-news-list="true"]');
          if (!headline || !list) return null;
          return {
            fg: getComputedStyle(headline).color,
            bg: getComputedStyle(list).backgroundColor,
          };
        });
        expect(headlineContrast).not.toBeNull();
        expect(
          contrastRatio(headlineContrast!.fg, headlineContrast!.bg),
        ).toBeGreaterThanOrEqual(4.5);
      }

      expect(await page.locator("kbd").count()).toBe(0);
      const urlBefore = page.url();
      await pressForbiddenShortcuts(page);
      expect(page.url()).toBe(urlBefore);
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("Library status dots resolve dual-theme semantic variables cleanly across light and dark modes", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorGuards(page);

    const makePaper = (
      id: string,
      title: string,
      pdfStatus: "ready" | "failed" | "none",
      oaPdfUrl: string | null = null,
    ) => ({
      id,
      radarItemId: null,
      uniqueKey: `title:${id}`,
      title,
      authors: ["Kenneth R. Koedinger", "Dragan Gašević"],
      abstract:
        "We evaluate adaptive retrieval models across multilingual text collections.",
      doi: null,
      arxivId: null,
      externalUrl: `https://example.org/${id}`,
      oaPdfUrl,
      pdfPath: pdfStatus === "ready" ? `/tmp/${id}.pdf` : null,
      parsedMdPath: null,
      pdfStatus,
      readStatus: "unread",
      readProgress: 0,
      publishedAt: "2026-05-01",
      citationCount: 12,
      briefMd: null,
      transferMd: null,
      directionIds: [],
      metadata: { venueAbbr: "AIED" },
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    });

    await page.route(
      (url) => url.pathname === "/api/papers",
      (route) => {
        if (route.request().method() === "GET") {
          return route.fulfill({
            json: [
              makePaper("lib-ready", "Ready PDF Paper", "ready"),
              makePaper(
                "lib-oa",
                "Open Access PDF Paper",
                "none",
                "https://arxiv.org/pdf/2605.00001.pdf",
              ),
              makePaper("lib-failed", "Failed PDF Paper", "failed"),
              makePaper("lib-none", "No PDF Paper", "none"),
            ],
          });
        }
        return route.continue();
      },
    );
    await page.route("**/api/papers/count", (route) =>
      route.fulfill({ json: { total: 4 } }),
    );

    await page.route("**/api/directions*", (route) =>
      route.fulfill({ json: [] }),
    );
    await page.route("**/api/venues*", (route) =>
      route.fulfill({ json: [] }),
    );

    const expectedColors = {
      light: {
        ready: "rgb(31, 157, 69)",
        none: "rgb(156, 163, 175)",
      },
      dark: {
        ready: "rgb(48, 209, 88)",
        none: "rgb(110, 118, 133)",
      },
    } as const;

    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.goto("/library");
      await expect(page.locator('[data-library-row="lib-ready"]')).toBeVisible();
      await expect(page.locator('[data-library-row="lib-none"]')).toBeVisible();

      for (const theme of ["light", "dark"] as const) {
        await setTheme(page, theme);
        for (const state of ["ready", "none"] as const) {
          const dot = page.locator(`[data-state="${state}"]`).first();
          await expect(dot).toBeVisible();
          await expect(dot).toHaveCSS(
            "background-color",
            expectedColors[theme][state],
          );
        }
      }

      expect(await page.locator("kbd").count()).toBe(0);
      const urlBefore = page.url();
      await pressForbiddenShortcuts(page);
      expect(page.url()).toBe(urlBefore);
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("Triage swipe progress bar is separated cleanly from toolbar heading and counter pill across viewports and themes", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorGuards(page);

    const mockItems = [
      {
        id: "r3-tr-1",
        uniqueKey: "arxiv:2612.10001",
        venueId: null,
        editionId: null,
        venueFullName: "arXiv (cs.AI / cs.CL)",
        venueAbbr: "arXiv",
        venueTier: "预印本平台",
        title:
          "Evaluating Sparse and Dense Indexes in Multilingual Search",
        authors: ["Alex Archebasov", "Kenneth R. Koedinger"],
        authorProfiles: [
          {
            name: "Alex Archebasov",
            openAlexId: null,
            orcid: null,
            affiliation: "Carnegie Mellon University",
            position: "first",
            isCorresponding: false,
          },
          {
            name: "Kenneth R. Koedinger",
            openAlexId: null,
            orcid: null,
            affiliation: "Carnegie Mellon University",
            position: "last",
            isCorresponding: true,
          },
        ],
        abstract:
          "This study compares the impact of sparse and dense indexes on retrieval accuracy in two controlled experiments.",
        doi: null,
        arxivId: "2612.10001",
        externalUrl: "https://arxiv.org/abs/2612.10001",
        oaPdfUrl: "https://arxiv.org/pdf/2612.10001.pdf",
        publishedAt: "2026-12-14",
        publicationDate: "2026-12-14",
        citationCount: 4,
        matchedDirectionIds: [],
        matchedScholarIds: [],
        aiScore: 92,
        entryScore: 92,
        aiTldr: "比较索引更新后的文档检索效果，区分热门查询与长尾查询的表现。",
        aiTransferNote: "可参考其时间切分设计评估文档更新时的检索效果。",
        triageStatus: "new",
        classic: false,
        fetchedAt: "2026-12-14T08:00:00.000Z",
      },
      {
        id: "r3-tr-2",
        uniqueKey: "arxiv:2612.10002",
        venueId: null,
        editionId: null,
        venueFullName: "EDM",
        venueAbbr: "EDM",
        venueTier: "领域顶会",
        title: "Longitudinal Information Retrieval Under Delayed Retention Tests",
        authors: ["Dragan Gašević"],
        authorProfiles: [
          {
            name: "Dragan Gašević",
            openAlexId: null,
            orcid: null,
            affiliation: "Monash University",
            position: "first",
            isCorresponding: true,
          },
        ],
        abstract:
          "We benchmark temporal information retrieval models on delayed retention assessments across three university courses.",
        doi: null,
        arxivId: null,
        externalUrl: "https://example.org/r3-tr-2",
        oaPdfUrl: null,
        publishedAt: "2026-12-13",
        publicationDate: "2026-12-13",
        citationCount: 8,
        matchedDirectionIds: [],
        matchedScholarIds: [],
        aiScore: 88,
        entryScore: 88,
        aiTldr: "在三门大学课程的延迟保持测试中评测时序信息检索模型表现。",
        aiTransferNote: "有助于校准信息检索模型在长间隔遗忘下的预测误差。",
        triageStatus: "new",
        classic: false,
        fetchedAt: "2026-12-13T08:00:00.000Z",
      },
    ];

    await page.route("**/api/radar/counts*", (route) =>
      route.fulfill({ json: { total: mockItems.length, directions: [] } }),
    );
    await page.route("**/api/radar?*", (route) =>
      route.fulfill({
        json: mockItems,
        headers: {
          "X-Folio-Feed-Meta": JSON.stringify({
            total: mockItems.length,
            hasMore: false,
            lowCount: 0,
            pageSize: 40,
            nextCursor: null,
          }),
        },
      }),
    );
    await page.route("**/api/directions*", (route) =>
      route.fulfill({ json: [] }),
    );
    await page.route("**/api/venues*", (route) =>
      route.fulfill({ json: [] }),
    );
    await page.route("**/api/papers*", (route) =>
      route.fulfill({ json: [] }),
    );

    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.goto("/triage");

      const swipeFeed = page.locator('[data-swipe-feed="true"]');
      await expect(swipeFeed).toBeVisible();

      const progressTrack = swipeFeed.locator('> div[aria-hidden="true"]').first();
      const counterPill = swipeFeed.locator('[data-feed-counter="true"]');
      const firstCard = swipeFeed.locator('[data-story-card="true"]').first();
      const toolbarHeading = page.locator("header.toolbar h1").first();
      const toolbar = page.locator("header.toolbar").first();

      await expect(progressTrack).toBeVisible();
      await expect(counterPill).toBeVisible();
      await expect(firstCard).toBeVisible();

      for (const theme of ["light", "dark"] as const) {
        await setTheme(page, theme);

        const [trackBox, counterBox, cardBox, headingBox, toolbarBox] =
          await Promise.all([
            progressTrack.boundingBox(),
            counterPill.boundingBox(),
            firstCard.boundingBox(),
            toolbarHeading.boundingBox(),
            toolbar.boundingBox(),
          ]);

        expect(trackBox).not.toBeNull();
        expect(counterBox).not.toBeNull();
        expect(cardBox).not.toBeNull();
        expect(headingBox).not.toBeNull();
        expect(toolbarBox).not.toBeNull();

        // Delicate 2px rail
        expect(trackBox!.height).toBeLessThanOrEqual(3);
        // Clearly separated vertically below the toolbar border (NOT glued at y=0 as a heading underline)
        expect(trackBox!.y).toBeGreaterThanOrEqual(
          toolbarBox!.y + toolbarBox!.height + 5,
        );
        // Does not overlap top of story card
        expect(trackBox!.y + trackBox!.height).toBeLessThan(cardBox!.y);
        // Clearly separated horizontally from left-aligned non-interactive "待审阅" heading
        expect(trackBox!.x).toBeGreaterThan(
          headingBox!.x + headingBox!.width + 24,
        );
        // Does not overlap top-right counter pill
        expect(trackBox!.x + trackBox!.width).toBeLessThan(counterBox!.x - 8);
      }

      // Keyboard shortcut redline: pressing J/K/S/X does NOT advance or mutate active card
      expect(await page.locator("kbd").count()).toBe(0);
      const counterBefore = await counterPill.innerText();
      await pressForbiddenShortcuts(page);
      await expect(counterPill).toHaveText(counterBefore);
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
