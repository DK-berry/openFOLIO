import { expect, test, type Page } from "@playwright/test";

function attachErrorGuards(page: Page) {
  const consoleErrors: string[] = [];
  const consoleWarnings: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
    if (msg.type() === "warning") consoleWarnings.push(msg.text());
  });
  page.on("pageerror", (err) => {
    pageErrors.push(String(err));
  });
  return { consoleErrors, consoleWarnings, pageErrors };
}

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((t) => {
    window.localStorage.setItem("folio-theme", t);
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t;
  }, theme);
}

async function waitForScrollToSettle(page: Page, selector: string) {
  let previous = -1;
  let stableCount = 0;
  await expect
    .poll(
      async () => {
        const current = await page
          .locator(selector)
          .evaluate((el) => Math.round(el.scrollTop));
        if (current === previous) {
          stableCount += 1;
        } else {
          previous = current;
          stableCount = 0;
        }
        return stableCount;
      },
      { timeout: 4000, intervals: [80, 80, 100, 120] },
    )
    .toBeGreaterThanOrEqual(2);
}

async function pressForbiddenShortcuts(page: Page) {
  for (const key of ["j", "k", "s", "x", "J", "K", "S", "X"]) {
    await page.keyboard.press(key);
  }
}

test.describe("Folio Round 2 Apple HIG Edge Details (PR-2C)", () => {
  test("Settings anchor jump aligns target heading cleanly and scrolls previous Save button completely out of view", async ({
    page,
  }) => {
    const { consoleErrors, consoleWarnings, pageErrors } =
      attachErrorGuards(page);

    await page.route("**/api/profile", (route) =>
      route.fulfill({
        json: {
          id: "local",
          markdown:
            "# 研究示例 · 数据科学\n\n关注信息检索、数据质量与可复现性。",
          details: {
            researchLines: [
              "信息检索（IR）与文档排序",
              "生成模型与质量评估",
              "学习推荐与自适应检索",
            ],
            theories: ["证据中心设计（ECD）", "自我调节学习（SRL）"],
            technologies: ["大语言模型智能体", "因果推断"],
            preferences: ["优先公开基准与实验数据上的验证"],
            exclusions: [
              "泛泛的问卷调查或纯产品宣传",
              "禁止纯产业产品发布、融资、硬件榜单或与 AI/教育方法无关的科普",
            ],
          },
          updatedAt: "2026-12-18T00:00:00.000Z",
        },
      }),
    );

    await page.route("**/api/models", (route) =>
      route.fulfill({
        json: {
          providers: [
            {
              id: "deepseek",
              label: "DeepSeek",
              defaultModel: "deepseek-chat",
              availableModels: ["deepseek-chat", "deepseek-reasoner"],
              baseUrl: "https://api.deepseek.com",
              hasKey: true,
              configured: true,
              source: "env",
              maskedKey: "test-***744e",
            },
            {
              id: "openai",
              label: "OpenAI GPT",
              defaultModel: "gpt-4o",
              availableModels: ["gpt-4o", "gpt-4.1"],
              baseUrl: "https://api.openai.com/v1",
              hasKey: false,
              configured: false,
              source: "none",
              maskedKey: null,
            },
            {
              id: "gemini",
              label: "Google Gemini",
              defaultModel: "gemini-2.5-pro",
              availableModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
              baseUrl: "https://generativelanguage.googleapis.com",
              hasKey: false,
              configured: false,
              source: "none",
              maskedKey: null,
            },
          ],
          activeChat: {
            provider: "deepseek",
            model: "deepseek-chat",
            label: "DeepSeek Chat",
          },
          activeReader: {
            provider: "deepseek",
            model: "deepseek-chat",
            label: "DeepSeek Chat",
          },
        },
      }),
    );

    await page.route("**/api/connector/health", (route) =>
      route.fulfill({
        json: {
          extensionDir: "/tmp/folio-connector-extension",
        },
      }),
    );

    await page.route("**/api/publishers/downloads", (route) =>
      route.fulfill({
        json: {
          enabled: false,
          watching: false,
          available: true,
          watchDir: "/tmp/folio-e2e-downloads",
          libraryUrl: "https://lib.example.edu/",
          pendingPaperCount: 2,
          recentImports: [],
        },
      }),
    );

    const viewports = [
      { width: 1440, height: 900 },
      { width: 1024, height: 768 },
    ];
    const themes: Array<"light" | "dark"> = ["light", "dark"];

    await page.setViewportSize(viewports[0]!);
    await page.goto("/settings");
    await expect(page.locator("#models h2")).toBeVisible();
    await expect(page.locator("#publishers")).toBeVisible();
    // Anchor tab reflects updated copy and never resurrects legacy publisher login phrasing
    await expect(page.locator('[data-settings-tab="publishers"]')).toHaveText(
      "PDF 获取与插件",
    );
    await expect(page.locator('[data-settings-anchor-bar="true"]')).not.toContainText(
      "出版商机构权限",
    );
    // Settings switches reuse the global Apple .switch style
    await expect(
      page.locator("#publishers button.switch[role='switch']"),
    ).toHaveCount(1);

    // Manual scroll from top to bottom updates Scroll-Spy active anchor
    const scroller = page.locator('[data-settings-scroll="true"]');
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event("scroll"));
    });
    await expect(page.locator('[data-settings-tab="backup"]')).toHaveAttribute(
      "aria-current",
      "true",
    );
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event("scroll"));
    });
    await expect(
      page.locator('[data-settings-tab="appearance"]'),
    ).toHaveAttribute("aria-current", "true");

    for (const vp of viewports) {
      await page.setViewportSize(vp);
      for (const theme of themes) {
        await setTheme(page, theme);

        // Reset to top via appearance tab
        await page.locator('[data-settings-tab="appearance"]').click();
        await waitForScrollToSettle(page, '[data-settings-scroll="true"]');

        // Jump to AI 模型配置
        await page.locator('[data-settings-tab="models"]').click();
        await waitForScrollToSettle(page, '[data-settings-scroll="true"]');

        const scrollMarginTop = await page
          .locator("#models")
          .evaluate((el) => parseFloat(getComputedStyle(el).scrollMarginTop));
        expect(scrollMarginTop).toBeGreaterThanOrEqual(96);

        const scrollerBox = await page
          .locator('[data-settings-scroll="true"]')
          .boundingBox();
        const anchorBarBox = await page
          .locator('[data-settings-anchor-bar="true"]')
          .boundingBox();
        const modelsHeadingBox = await page
          .locator("#models h2")
          .boundingBox();
        const saveProfileBtnBox = await page
          .getByRole("button", { name: "保存画像" })
          .boundingBox();

        expect(scrollerBox).not.toBeNull();
        expect(anchorBarBox).not.toBeNull();
        expect(modelsHeadingBox).not.toBeNull();
        expect(saveProfileBtnBox).not.toBeNull();

        const anchorBottom = anchorBarBox!.y + anchorBarBox!.height;

        // Target heading is neatly aligned right below the sticky anchor bar
        expect(modelsHeadingBox!.y).toBeGreaterThanOrEqual(anchorBottom + 8);
        expect(modelsHeadingBox!.y).toBeLessThanOrEqual(anchorBottom + 36);

        // Previous section's "保存画像" button is completely scrolled out above the sticky bar & scrollport top
        const saveBtnBottom = saveProfileBtnBox!.y + saveProfileBtnBox!.height;
        expect(saveBtnBottom).toBeLessThanOrEqual(anchorBottom);
        expect(saveBtnBottom).toBeLessThanOrEqual(scrollerBox!.y + 2);
      }
    }

    // Forbidden keyboard shortcuts produce zero scroll/navigation changes
    const urlBefore = page.url();
    const scrollBefore = await page
      .locator('[data-settings-scroll="true"]')
      .evaluate((el) => el.scrollTop);
    await pressForbiddenShortcuts(page);
    expect(page.url()).toBe(urlBefore);
    const scrollAfter = await page
      .locator('[data-settings-scroll="true"]')
      .evaluate((el) => el.scrollTop);
    expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(1);

    expect(consoleErrors).toEqual([]);
    expect(
      consoleWarnings.filter((w) => /preloaded using link preload/i.test(w)),
    ).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("Triage 1024x768 list footer stays strictly single-line and direction bar shows dynamic right fade when overflowing", async ({
    page,
  }) => {
    const { consoleErrors, consoleWarnings, pageErrors } =
      attachErrorGuards(page);

    const mockDirections = [
      {
        id: "dir-1",
        name: "学习推荐与自适应检索",
        slug: "adaptive-tutoring",
        color: "#0066cc",
        keywords: ["tutoring"],
        exclude: [],
        rubricPrompt: "",
        weight: 1,
        enabled: true,
      },
      {
        id: "dir-2",
        name: "生成模型与质量评估",
        slug: "model-assessment",
        color: "#4f46e5",
        keywords: ["model"],
        exclude: [],
        rubricPrompt: "",
        weight: 1,
        enabled: true,
      },
      {
        id: "dir-3",
        name: "大模型推理与智能体",
        slug: "llm-agents",
        color: "#059669",
        keywords: ["agents"],
        exclude: [],
        rubricPrompt: "",
        weight: 1,
        enabled: true,
      },
      {
        id: "dir-4",
        name: "人机协作与可解释 AI",
        slug: "hai-xai",
        color: "#d97706",
        keywords: ["hai"],
        exclude: [],
        rubricPrompt: "",
        weight: 1,
        enabled: true,
      },
      {
        id: "dir-5",
        name: "图分析 (GA)",
        slug: "graph-analysis",
        color: "#db2777",
        keywords: ["cd"],
        exclude: [],
        rubricPrompt: "",
        weight: 1,
        enabled: true,
      },
      {
        id: "dir-6",
        name: "信息检索 (IR)",
        slug: "information-retrieval",
        color: "#2563eb",
        keywords: ["kt"],
        exclude: [],
        rubricPrompt: "",
        weight: 1,
        enabled: true,
      },
      {
        id: "dir-7",
        name: "数据分析与行为建模 (LA)",
        slug: "data-analysis",
        color: "#7c3aed",
        keywords: ["la"],
        exclude: [],
        rubricPrompt: "",
        weight: 1,
        enabled: true,
      },
    ];

    const mockItems = [
      {
        id: "tr-1",
        uniqueKey: "arxiv:2612.00101",
        venueId: null,
        editionId: null,
        venueFullName: "arXiv (cs.AI / cs.LG / cs.CL / cs.CY)",
        venueAbbr: "arXiv",
        venueTier: "预印本平台",
        title:
          "KC-Kit: Refining Knowledge Components with Testable Natural-Language Rules",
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
          "Fitting knowledge-component (KC) models to learning records reveals where students struggle and enables testable natural-language rule refinement.",
        publishedAt: "2026-12-14",
        publicationDate: "2026-12-14",
        doi: "10.48550/arXiv.2612.00101",
        arxivId: "2612.00101",
        externalUrl: "https://arxiv.org/abs/2612.00101",
        oaPdfUrl: "https://arxiv.org/pdf/2612.00101.pdf",
        aiScore: 91,
        entryScore: 91,
        aiTldr:
          "将自然语言规则与查询日志结合，自动定位索引召回的薄弱环节并生成可验证的改写假设。",
        aiTransferNote:
          "可直接用于你的 IR 细粒度错误诊断实验，作为可解释知识图谱的对比基线。",
        matchedDirectionIds: ["dir-2", "dir-7"],
        matchedScholarIds: [],
        citationCount: 0,
        classic: false,
        triageStatus: "new",
        fetchedAt: "2026-12-18T00:00:00.000Z",
      },
      {
        id: "tr-2",
        uniqueKey: "arxiv:2612.00102",
        venueId: null,
        editionId: null,
        venueFullName: "Artificial Intelligence in Education",
        venueAbbr: "AIED",
        venueTier: "AI+Ed",
        title: "Examining Temporality in Self-Regulated Writing Relative to Learners' Own Pace",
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
          "Passage-of-time measures in data analysis typically summarize how long learners engage in an activity.",
        publishedAt: "2026-12-10",
        publicationDate: "2026-12-10",
        doi: "10.1007/aied-2026-102",
        arxivId: null,
        externalUrl: "https://example.com/aied-2026-102",
        oaPdfUrl: null,
        aiScore: 86,
        entryScore: 86,
        aiTldr:
          "提出以用户操作节奏为基准的时间归一化指标，显著提升自我调节写作轨迹的可解释性。",
        aiTransferNote: "可借鉴其时间窗建模思路改进学习行为序列特征。",
        matchedDirectionIds: ["dir-6"],
        matchedScholarIds: [],
        citationCount: 4,
        classic: false,
        triageStatus: "new",
        fetchedAt: "2026-12-18T00:00:00.000Z",
      },
    ];

    await page.route("**/api/venues", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/directions", (route) =>
      route.fulfill({ json: mockDirections }),
    );
    await page.route("**/api/radar/counts*", (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("groupDirections") === "1") {
        return route.fulfill({
          json: {
            total: 43,
            directions: [
              { id: "dir-1", count: 2 },
              { id: "dir-2", count: 29 },
              { id: "dir-3", count: 5 },
              { id: "dir-4", count: 8 },
              { id: "dir-5", count: 2 },
              { id: "dir-6", count: 5 },
              { id: "dir-7", count: 14 },
            ],
          },
        });
      }
      return route.fulfill({ json: { total: 43, directions: [] } });
    });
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

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto("/triage");

    // Switch to list mode
    await page.getByRole("button", { name: "列表", exact: true }).click();
    const detail = page.locator('article[aria-label="论文详情"]');
    await expect(detail).toBeVisible();

    for (const vp of [
      { width: 1024, height: 768 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(vp);
      for (const theme of ["light", "dark"] as const) {
        await setTheme(page, theme);

        // Verify all 4 footer action controls sit strictly on a single horizontal row
        const downloadBtn = detail.getByRole("button", {
          name: "下载 PDF 并阅读",
        });
        const saveBtn = detail.getByRole("button", { name: "先收藏" });
        const dismissBtn = detail.getByRole("button", { name: "不感兴趣" });
        const extLink = detail.getByRole("link", { name: "看原文" });

        await expect(downloadBtn).toBeVisible();
        await expect(saveBtn).toBeVisible();
        await expect(dismissBtn).toBeVisible();
        await expect(extLink).toBeVisible();

        const boxes = await Promise.all([
          downloadBtn.boundingBox(),
          saveBtn.boundingBox(),
          dismissBtn.boundingBox(),
          extLink.boundingBox(),
        ]);
        const detailBox = await detail.boundingBox();
        expect(detailBox).not.toBeNull();

        for (const box of boxes) {
          expect(box).not.toBeNull();
          // No horizontal overflow beyond the detail pane
          expect(box!.x + box!.width).toBeLessThanOrEqual(
            detailBox!.x + detailBox!.width + 1,
          );
        }

        // All boundingBox.y values align on the exact same row (zero wrapping)
        const baseY = boxes[0]!.y;
        const baseCenterY = boxes[0]!.y + boxes[0]!.height / 2;
        for (const box of boxes) {
          expect(Math.abs(box!.y - baseY)).toBeLessThanOrEqual(6);
          expect(
            Math.abs(box!.y + box!.height / 2 - baseCenterY),
          ).toBeLessThanOrEqual(3);
        }
      }
    }

    // At 1024x768, verify overflowing horizontal direction bar shows right fade mask and hides it at right end
    await page.setViewportSize({ width: 1024, height: 768 });
    for (const theme of ["light", "dark"] as const) {
      await setTheme(page, theme);
      const wrap = page.locator('[data-direction-bar-wrap="true"]');
      const nav = page.getByRole("navigation", { name: "快速切换研究方向" });
      const rightFade = page.locator('[data-direction-fade-right="true"]');

      await expect(wrap).toBeVisible();
      await nav.evaluate((el) => {
        el.scrollLeft = 0;
        el.dispatchEvent(new Event("scroll"));
      });

      const overflowPx = await nav.evaluate(
        (el) => el.scrollWidth - el.clientWidth,
      );
      expect(overflowPx).toBeGreaterThan(20);
      await expect(wrap).toHaveAttribute("data-fade-right", "true");
      await expect(wrap).toHaveAttribute("data-fade-left", "false");
      await expect
        .poll(() => rightFade.evaluate((el) => Number(getComputedStyle(el).opacity)))
        .toBeGreaterThan(0.95);

      const fadeStyle = await rightFade.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          backgroundImage: cs.backgroundImage,
          pointerEvents: cs.pointerEvents,
        };
      });
      expect(fadeStyle.backgroundImage).toContain("linear-gradient");
      expect(fadeStyle.pointerEvents).toBe("none");

      // Scroll to rightmost end -> right fade naturally disappears, left fade appears
      await nav.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
        el.dispatchEvent(new Event("scroll"));
      });
      await expect(wrap).toHaveAttribute("data-fade-right", "false");
      await expect(wrap).toHaveAttribute("data-fade-left", "true");
      await expect
        .poll(() => rightFade.evaluate((el) => Number(getComputedStyle(el).opacity)))
        .toBeLessThan(0.05);
    }

    // Verify zero J/K/S/X keyboard shortcut responses
    const activeTitleBefore = await detail.locator("h2").innerText();
    await pressForbiddenShortcuts(page);
    expect(await detail.locator("h2").innerText()).toBe(activeTitleBefore);
    expect(await page.locator("kbd").count()).toBe(0);

    expect(consoleErrors).toEqual([]);
    expect(
      consoleWarnings.filter((w) => /preloaded using link preload/i.test(w)),
    ).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("Scholars graph clicking directly on node name capsule opens scholar drawer reliably without hitting underlying edges", async ({
    page,
  }) => {
    const { consoleErrors, consoleWarnings, pageErrors } =
      attachErrorGuards(page);

    const mockScholars = [
      {
        id: "sc-1",
        openAlexId: "A5011111111",
        displayName: "Dragan Gašević",
        displayNameZh: null,
        affiliation: "Monash University",
        bio: "Learning analytics & AI in education",
        homepageUrl: "https://dragangasevic.com",
        googleScholarUrl: "https://scholar.google.com/citations?user=dg",
        orcid: "0000-0001-9265-1908",
        githubUrl: null,
        dblpUrl: null,
        hIndex: 82,
        worksCount: 410,
        citedByCount: 38000,
        topics: ["Learning Analytics", "Self-Regulated Learning"],
        group: "ai_edu",
        followedAt: "2026-12-01T00:00:00.000Z",
        lastSyncedAt: null,
        linksCheckedAt: null,
        manualFields: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "sc-2",
        openAlexId: "A5022222222",
        displayName: "Mutlu Cukurova",
        displayNameZh: null,
        affiliation: "University College London",
        bio: "AI in Education & Human-AI Collaboration",
        homepageUrl: "https://profiles.ucl.ac.uk/",
        googleScholarUrl: null,
        orcid: null,
        githubUrl: null,
        dblpUrl: null,
        hIndex: 44,
        worksCount: 190,
        citedByCount: 9200,
        topics: ["AIED", "Multimodal Learning Analytics"],
        group: "ai_edu",
        followedAt: "2026-12-01T00:00:00.000Z",
        lastSyncedAt: null,
        linksCheckedAt: null,
        manualFields: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "sc-3",
        openAlexId: "A5033333333",
        displayName: "Ryan S. Baker",
        displayNameZh: null,
        affiliation: "University of Pennsylvania",
        bio: "Educational Data Mining",
        homepageUrl: "https://learninganalytics.upenn.edu/",
        googleScholarUrl: null,
        orcid: null,
        githubUrl: null,
        dblpUrl: null,
        hIndex: 88,
        worksCount: 450,
        citedByCount: 42000,
        topics: ["Educational Data Mining", "Information Retrieval"],
        group: "ai_edu",
        followedAt: "2026-12-01T00:00:00.000Z",
        lastSyncedAt: null,
        linksCheckedAt: null,
        manualFields: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "sc-4",
        openAlexId: "A5044444444",
        displayName: "Kenneth R. Koedinger",
        displayNameZh: null,
        affiliation: "Carnegie Mellon University",
        bio: "Cognitive Tutors",
        homepageUrl: "https://pact.cs.cmu.edu/koedinger.html",
        googleScholarUrl: null,
        orcid: null,
        githubUrl: null,
        dblpUrl: null,
        hIndex: 102,
        worksCount: 520,
        citedByCount: 59000,
        topics: ["Information Retrieval", "ITS"],
        group: "ai_edu",
        followedAt: "2026-12-01T00:00:00.000Z",
        lastSyncedAt: null,
        linksCheckedAt: null,
        manualFields: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    // Dense edges so multiple co-authorship paths pass right behind node name capsules
    const mockEdges = [
      {
        id: "e-1",
        sourceScholarId: "sc-1",
        targetScholarId: "sc-2",
        weight: 5,
        sharedWorks: [
          {
            title: "Human-AI Analytics Collaboration",
            venue: "LAK",
            year: 2025,
            doi: "10.1145/10001",
          },
        ],
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "e-2",
        sourceScholarId: "sc-1",
        targetScholarId: "sc-3",
        weight: 4,
        sharedWorks: [],
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "e-3",
        sourceScholarId: "sc-1",
        targetScholarId: "sc-4",
        weight: 3,
        sharedWorks: [],
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "e-4",
        sourceScholarId: "sc-2",
        targetScholarId: "sc-3",
        weight: 2,
        sharedWorks: [],
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "e-5",
        sourceScholarId: "sc-2",
        targetScholarId: "sc-4",
        weight: 2,
        sharedWorks: [],
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "e-6",
        sourceScholarId: "sc-3",
        targetScholarId: "sc-4",
        weight: 6,
        sharedWorks: [],
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    await page.route("**/api/scholars/graph", (route) =>
      route.fulfill({
        json: {
          nodes: mockScholars,
          edges: mockEdges,
          missingLinksCount: 3,
        },
      }),
    );
    await page.route("**/api/scholars", (route) =>
      route.fulfill({ json: mockScholars }),
    );
    for (const s of mockScholars) {
      await page.route(`**/api/scholars/${s.openAlexId}`, (route) =>
        route.fulfill({ json: { scholar: s, works: [] } }),
      );
    }

    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize(vp);
      await page.goto("/scholars");
      await page.getByRole("button", { name: "合作图谱", exact: true }).click();
      await expect(page.locator('[data-scholar-graph="true"]')).toBeVisible();

      // Verify SVG DOM paint order: nodes layer is strictly after (above) edges layer
      const nodesAfterEdges = await page.evaluate(() => {
        const edgesLayer = document.querySelector('[data-graph-edges-layer="true"]');
        const nodesLayer = document.querySelector('[data-graph-nodes-layer="true"]');
        if (!edgesLayer || !nodesLayer) return false;
        return Boolean(
          edgesLayer.compareDocumentPosition(nodesLayer) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        );
      });
      expect(nodesAfterEdges).toBe(true);

      for (const theme of ["light", "dark"] as const) {
        await setTheme(page, theme);

        for (const target of [
          {
            id: "A5011111111",
            name: "Dragan Gašević",
            affiliation: "Monash University",
          },
          {
            id: "A5033333333",
            name: "Ryan S. Baker",
            affiliation: "University of Pennsylvania",
          },
        ]) {
          const labelText = page.locator(
            `[data-graph-node-label-text="${target.id}"]`,
          );
          await expect(labelText).toBeVisible();

          // Confirm pointer-events & cursor cover the label text itself
          const stylesCheck = await labelText.evaluate((el) => {
            const cs = getComputedStyle(el);
            return {
              cursor: cs.cursor,
              pointerEvents: cs.pointerEvents,
            };
          });
          expect(stylesCheck.cursor).toBe("pointer");
          expect(stylesCheck.pointerEvents).toBe("all");

          // Confirm hit-testing at exact center of the name capsule text hits the node, never an edge
          const labelBox = await labelText.boundingBox();
          expect(labelBox).not.toBeNull();
          const cx = labelBox!.x + labelBox!.width / 2;
          const cy = labelBox!.y + labelBox!.height / 2;

          const hitNodeId = await page.evaluate(
            ({ x, y }) =>
              document
                .elementFromPoint(x, y)
                ?.closest("[data-graph-node]")
                ?.getAttribute("data-graph-node") ?? null,
            { x: cx, y: cy },
          );
          expect(hitNodeId).toBe(target.id);

          // Click directly on the scholar name text (NOT the circle center)
          await page.mouse.click(cx, cy);

          const drawer = page.locator('[data-scholar-drawer="true"]');
          await expect(drawer).toBeVisible();
          const scrimStyle = await page
            .locator('[data-scholar-scrim="true"]')
            .evaluate((el) => {
              const cs = getComputedStyle(el);
              return { zIndex: cs.zIndex, backdropFilter: cs.backdropFilter };
            });
          expect(scrimStyle.zIndex).toBe("43");
          expect(scrimStyle.backdropFilter).toContain("blur(4px)");
          await expect(drawer).toContainText(target.name);
          await expect(drawer).toContainText(target.affiliation);
          await expect(page.locator('[data-edge-card="true"]')).toHaveCount(0);

          // Close drawer cleanly before next check
          await page.keyboard.press("Escape");
          await expect(drawer).toHaveCount(0);
        }

        // Verify zero overlap between co-authorship edge weight bubbles and scholar name pills
        const overlapCount = await page.evaluate(() => {
          const badges = Array.from(
            document.querySelectorAll("[data-graph-edge-badge] rect"),
          ).map((el) => el.getBoundingClientRect());
          const labels = Array.from(
            document.querySelectorAll("[data-graph-node-label] rect"),
          ).map((el) => el.getBoundingClientRect());
          let overlaps = 0;
          for (const b of badges) {
            for (const l of labels) {
              const hit =
                b.left < l.right &&
                b.right > l.left &&
                b.top < l.bottom &&
                b.bottom > l.top;
              if (hit) overlaps += 1;
            }
          }
          return overlaps;
        });
        expect(overlapCount).toBe(0);

        // Verify clicking a co-authorship edge badge outside nodes still opens the shared works card
        const edgeBadge = page.locator('[data-graph-edge-badge="e-1"]');
        await expect(edgeBadge).toBeVisible();
        await edgeBadge.click();
        const edgeCard = page.locator('[data-edge-card="true"]');
        await expect(edgeCard).toBeVisible();
        await expect(edgeCard).toContainText("Human-AI Analytics Collaboration");
        await edgeCard.getByRole("button", { name: "关闭合著详情" }).click();
        await expect(edgeCard).toHaveCount(0);
      }
    }

    // Forbidden shortcuts must not open drawers or trigger errors
    await pressForbiddenShortcuts(page);
    await expect(page.locator('[data-scholar-drawer="true"]')).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
    expect(
      consoleWarnings.filter((w) => /preloaded using link preload/i.test(w)),
    ).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
