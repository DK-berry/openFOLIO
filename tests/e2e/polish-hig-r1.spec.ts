import { mockDeepSeekRouting } from "../fixtures/steward-history";
import { expect, test, type Page } from "@playwright/test";

function attachErrorGuards(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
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
    document.documentElement.style.colorScheme = t;
  }, theme);
}

test.describe("Folio Round 1 Apple HIG Polish (PR-B)", () => {
  test("Reader page: explicit AI model switcher, single empty CTA, no-PDF UX, and 1024px single-line topbar", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorGuards(page);

    let activeReaderModel = "deepseek-chat";
    let activeReaderProvider = "deepseek";
    const routing = await mockDeepSeekRouting(page);

    const paperId = "hig-reader-no-pdf-1";
    const mockPaper = {
      id: paperId,
      radarItemId: null,
      uniqueKey: "doi:10.1145/1234567.8901234",
      title: "Comparing Ranking Accuracy and Query Latency in Information Retrieval",
      authors: ["Dana Márquez", "Robin Fields", "Sam Rowan"],
      abstract:
        "We study multilingual document retrieval in &quot;AI-assisted&quot; search systems. " +
        "Prior approaches often conflate query expansion gains with improved ranking. " +
        "We propose a causal latent factor model that separates query expansion from ranking improvements. " +
        "Evaluations across three longitudinal datasets show consistent improvements over strong baselines. " +
        "Code and datasets are released athttps://github.com/example/retrieval-study for open reproduction.",
      doi: "10.1145/1234567.8901234",
      arxivId: null,
      externalUrl: "https://dl.acm.org/doi/10.1145/1234567.8901234",
      oaPdfUrl: null,
      pdfPath: null,
      parsedMdPath: null,
      pdfStatus: "none",
      readStatus: "unread",
      readProgress: 0,
      publishedAt: "2026-04-12",
      citationCount: 18,
      briefMd: null,
      transferMd: null,
      directionIds: [],
      metadata: {},
      createdAt: "2026-04-12T00:00:00.000Z",
      updatedAt: "2026-04-12T00:00:00.000Z",
    };

    await page.route(`**/api/papers/${paperId}`, (route) =>
      route.fulfill({ json: mockPaper }),
    );
    // The paper exists only in this browser fixture. Keep Echo scoped to
    // the same ID and page so unexpected requests still fail the error guard.
    await page.route(`**/api/reader/echo?paperId=${paperId}&page=1`, (route) =>
      route.fulfill({ json: { paperId, page: 1, items: [], elapsedMs: 0 } }),
    );
    await page.route(`**/api/papers/${paperId}/brief`, (route) =>
      route.fulfill({
        json: {
          briefMd: null,
          transferMd: null,
          mode: null,
          generatedAt: null,
          parsedPagesCount: 0,
        },
      }),
    );
    await page.route(`**/api/papers/${paperId}/highlights`, (route) =>
      route.fulfill({ json: [] }),
    );
    await page.route(`**/api/papers/${paperId}/qa`, (route) =>
      route.fulfill({ json: { turns: [] } }),
    );
    await page.route(`**/api/papers/${paperId}/notes`, (route) =>
      route.fulfill({
        headers: { "X-Note-Library": route.request().headers()["x-note-library"] },
        json: { note: null },
      }),
    );
    await page.route("**/api/models", async (route) => {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON() as {
          activeReaderProvider?: string;
          activeReaderModel?: string;
        };
        if (body.activeReaderProvider)
          activeReaderProvider = body.activeReaderProvider;
        if (body.activeReaderModel) activeReaderModel = body.activeReaderModel;
      }
      await route.fulfill({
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
              source: "saved",
              maskedKey: "test-***1234",
            },
            {
              id: "openai",
              label: "OpenAI",
              defaultModel: "gpt-4.1",
              availableModels: ["gpt-4.1", "gpt-4o"],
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
              hasKey: true,
              configured: true,
              source: "env",
              maskedKey: "key***",
            },
          ],
          activeChat: {
            provider: "deepseek",
            model: "deepseek-chat",
            label: "DeepSeek Chat",
          },
          activeReader: {
            provider: activeReaderProvider,
            model: activeReaderModel,
            label:
              activeReaderModel === "deepseek-reasoner"
                ? "DeepSeek R1"
                : activeReaderModel === "gemini-2.5-pro"
                  ? "Gemini 2.5 Pro"
                  : "DeepSeek Chat",
          },
        },
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/reader/${paperId}`);

    // 1. No-PDF: left drawer is collapsed by default, upload dropzone visible at top, abstract decoded & paragraphed
    const leftToggle = page.getByRole("button", { name: "左栏" });
    await expect(leftToggle).toHaveAttribute("aria-expanded", "false");

    const dropzone = page.locator('[data-pdf-dropzone="true"]');
    await expect(dropzone).toBeVisible();
    await expect(dropzone.locator('[data-reader-upload-btn="true"]')).toBeVisible();

    const abstractBox = page.locator('[data-reader-abstract="true"]');
    await expect(abstractBox).toBeVisible();
    const abstractText = await abstractBox.innerText();
    expect(abstractText).toContain('"AI-assisted"');
    expect(abstractText).toContain("at https://github.com/example/retrieval-study");
    expect(abstractText).not.toContain("&quot;");
    expect(await abstractBox.locator("p").count()).toBeGreaterThanOrEqual(2);

    // 2. Switch to AI 精读助手: explicit model pill + switch + single empty CTA
    await page.getByRole("tab", { name: "AI 精读助手" }).click();
    const modelBtn = page.locator('[data-reader-model-btn="true"]');
    await expect(modelBtn).toBeVisible();
    await expect(modelBtn).toContainText("DeepSeek Chat");

    // Empty state has strictly ONE "生成 AI 摘要" button
    await expect(
      page.getByRole("button", { name: "生成 AI 摘要", exact: true }),
    ).toHaveCount(1);

    // Switch model to DeepSeek R1 and verify unconfigured provider shows Key guidance
    await modelBtn.click();
    const modelMenu = page.locator('[data-reader-model-menu="true"]');
    await expect(modelMenu).toBeVisible();
    await expect(modelMenu.locator('[data-setup-provider="openai"]')).toContainText(
      "去设置填 Key",
    );
    await modelMenu
      .locator('[data-model-option="deepseek:deepseek-reasoner"]')
      .click();
    await expect(modelBtn).toContainText("DeepSeek Reasoner");
    expect(activeReaderProvider).toBe("deepseek");
    expect(activeReaderModel).toBe("deepseek-reasoner");
    expect(routing.deep).toEqual({ channel: "deepseek_api", model: "deepseek-reasoner" });
    expect(routing.fast).toEqual({ channel: "deepseek_api", model: "deepseek-chat" });

    // Dark theme check
    await setTheme(page, "dark");
    await expect(modelBtn).toBeVisible();

    // 3. 1024x768 single-line topbar check (height <= 56px)
    await setTheme(page, "light");
    await page.setViewportSize({ width: 1024, height: 768 });
    const topbarBox = await page.locator("header").first().boundingBox();
    expect(topbarBox).not.toBeNull();
    expect(topbarBox!.height).toBeLessThanOrEqual(56);
    await expect(page.locator('[data-reader-more-btn="true"]')).toBeVisible();

    // No keyboard shortcut hints or bindings
    expect(await page.locator("kbd").count()).toBe(0);
    await page.keyboard.press("j");
    await page.keyboard.press("k");
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("Scholars graph: large connected nodes, isolated tray, zoom stability & instant drawer", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorGuards(page);

    const mockScholars = [
      {
        id: "sc-1",
        openAlexId: "A5011111111",
        displayName: "Dana Márquez",
        displayNameZh: null,
        affiliation: "Monash University",
        bio: "Data analytics & AI in climate",
        homepageUrl: "https://dragangasevic.com",
        googleScholarUrl: "https://scholar.google.com/citations?user=dg",
        orcid: "0000-0001-9265-1908",
        githubUrl: null,
        dblpUrl: null,
        hIndex: 82,
        worksCount: 410,
        citedByCount: 38000,
        topics: ["Data Analytics", "Adaptive Control"],
        group: "primary",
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
        displayName: "Sam Rowan",
        displayNameZh: null,
        affiliation: "University of Pennsylvania",
        bio: "",
        homepageUrl: null,
        googleScholarUrl: null,
        orcid: null,
        githubUrl: null,
        dblpUrl: null,
        hIndex: 88,
        worksCount: 450,
        citedByCount: 42000,
        topics: ["Open Archive", "Information Retrieval"],
        group: "primary",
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
        displayName: "Robin Fields",
        displayNameZh: null,
        affiliation: "Carnegie Mellon University",
        bio: "",
        homepageUrl: "https://research.example.org/fields.html",
        googleScholarUrl: null,
        orcid: null,
        githubUrl: null,
        dblpUrl: null,
        hIndex: 102,
        worksCount: 520,
        citedByCount: 59000,
        topics: ["Adaptive Systems", "Integrated Trial Systems"],
        group: "primary",
        followedAt: "2026-12-01T00:00:00.000Z",
        lastSyncedAt: null,
        linksCheckedAt: null,
        manualFields: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `iso-${i}`,
        openAlexId: `A600000000${i}`,
        displayName: `Isolated Researcher ${i + 1}`,
        displayNameZh: null,
        affiliation: "Stanford University",
        bio: "",
        homepageUrl: null,
        googleScholarUrl: null,
        orcid: null,
        githubUrl: null,
        dblpUrl: null,
        hIndex: 25 + i,
        worksCount: 60 + i,
        citedByCount: 1500 + i * 200,
        topics: ["CLIM"],
        group: "primary",
        followedAt: null,
        lastSyncedAt: null,
        linksCheckedAt: null,
        manualFields: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      })),
    ];

    const mockEdges = [
      {
        id: "e-1",
        sourceScholarId: "sc-1",
        targetScholarId: "sc-2",
        weight: 4,
        sharedWorks: [
          {
            title: "Co-authored Data Analytics Benchmark",
            venue: "LANGX",
            year: 2025,
            doi: "10.1145/99999",
          },
        ],
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "e-2",
        sourceScholarId: "sc-2",
        targetScholarId: "sc-3",
        weight: 3,
        sharedWorks: [],
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    await page.route("**/api/scholars/graph", (route) =>
      route.fulfill({
        json: {
          nodes: mockScholars,
          edges: mockEdges,
          missingLinksCount: 8,
        },
      }),
    );
    await page.route("**/api/scholars", (route) =>
      route.fulfill({ json: mockScholars }),
    );
    // Deliberately delay detail fetch to prove drawer opens INSTANTLY with local cached profile
    await page.route("**/api/scholars/A5011111111", async (route) => {
      await new Promise((r) => setTimeout(r, 450));
      await route.fulfill({
        json: {
          scholar: mockScholars[0],
          works: [
            {
              title: "Adaptive Control in Generative AI Laboratories",
              venue: "LANGX",
              year: 2026,
              citedByCount: 24,
              inLibrary: false,
            },
          ],
        },
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/scholars");
    await page.getByRole("button", { name: "合作图谱", exact: true }).click();

    // Primary button is "+ 新增学者", secondary is "自动补全外链与关系"
    await expect(
      page.locator('[data-add-scholar-btn="true"]'),
    ).toHaveClass(/primary/);

    // Connected node renders clearly >= 36px on screen
    const connectedCircle = page
      .locator('[data-graph-node="A5011111111"] circle')
      .first();
    await expect(connectedCircle).toBeVisible();
    const circleBox = await connectedCircle.boundingBox();
    expect(circleBox).not.toBeNull();
    expect(circleBox!.width).toBeGreaterThanOrEqual(36);

    // Isolated scholars appear cleanly in the tray (not cluttering SVG)
    const tray = page.locator('[data-isolated-scholars-tray="true"]');
    await expect(tray).toBeVisible();
    await expect(tray.locator('[data-isolated-scholar="true"]')).toHaveCount(6);

    // Zoom in 3 times -> connected nodes remain inside visible SVG frame
    const zoomIn = page.getByRole("button", { name: "放大图谱" });
    await zoomIn.click();
    await zoomIn.click();
    await zoomIn.click();
    const svgBox = await page
      .locator('[data-scholar-graph-svg="true"]')
      .boundingBox();
    const nodeBoxAfterZoom = await page
      .locator('[data-graph-node="A5011111111"]')
      .boundingBox();
    expect(svgBox).not.toBeNull();
    expect(nodeBoxAfterZoom).not.toBeNull();
    expect(nodeBoxAfterZoom!.y + nodeBoxAfterZoom!.height).toBeGreaterThan(
      svgBox!.y,
    );
    expect(nodeBoxAfterZoom!.y).toBeLessThan(svgBox!.y + svgBox!.height);

    // Reset and click connected node -> drawer renders local profile INSTANTLY + only 1 ORCID link
    await page.getByRole("button", { name: "重置" }).click();
    await page.locator('[data-graph-node="A5011111111"]').click();
    const drawer = page.locator('[data-scholar-drawer="true"]');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText("Dana Márquez");
    await expect(drawer).toContainText("Monash University");
    // No duplicate ORCID link
    await expect(drawer.getByRole("link", { name: /ORCID/ })).toHaveCount(1);
    // Recent works load right after
    await expect(drawer).toContainText(
      "Adaptive Control in Generative AI Laboratories",
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("Library, Related Drawer, Steward docking & Settings anchor", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorGuards(page);

    const mockPapers = [
      {
        id: "lib-p1",
        radarItemId: null,
        uniqueKey: "arxiv:2601.00011",
        title: "Causal Information Retrieval with Tool Evaluation",
        authors: ["Alice Chen", "Bob Lin"],
        abstract: "Study on KT",
        doi: "10.1145/111",
        arxivId: "2601.00011",
        externalUrl: "https://arxiv.org/abs/2601.00011",
        oaPdfUrl: null,
        pdfPath: null,
        parsedMdPath: null,
        pdfStatus: "ready",
        readStatus: "reading",
        readProgress: 40,
        publishedAt: "2026-02-10",
        citationCount: 12,
        briefMd: null,
        transferMd: null,
        directionIds: [],
        metadata: {
          aiTldr:
            "做法：构建两阶段检索模型比较召回与重排效果。发现：更新索引后跨语种检索准确率提升 11%。",
        },
        createdAt: "2026-02-10T00:00:00.000Z",
        updatedAt: "2026-02-10T00:00:00.000Z",
      },
    ];

    await page.route(
      (url) => url.pathname === "/api/papers",
      (route) => route.fulfill({ json: mockPapers }),
    );
    await page.route("**/api/papers/count", (route) =>
      route.fulfill({ json: { total: mockPapers.length } }),
    );
    await page.route("**/api/papers/lib-p1/related", (route) =>
      route.fulfill({
        json: {
          paperId: "lib-p1",
          similarInFolio: [],
          earlierWorks: [
            {
              title: "Deep Information Retrieval",
              authors: ["Chris Piech"],
              year: 2015,
              venue: "NeurIPS",
              citationCount: 2800,
              doi: "10.5555/dkt",
              url: "https://proceedings.neurips.cc/dkt",
              inFolioPaperId: null,
            },
          ],
          laterWorks: [],
        },
      }),
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/library");

    // 1. Default compact table row includes 引文脉络 entry inside 论文操作 menu
    const row = page.locator('[data-library-row="lib-p1"]');
    await expect(row).toBeVisible();
    await row.getByRole("combobox", { name: "论文操作" }).selectOption("related");
    const relDrawer = page.locator('[data-related-drawer="true"]');
    await expect(relDrawer).toBeVisible();
    const drawerBg = await relDrawer.evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    );
    const alphaMatch = drawerBg.match(/rgba?\([^,]+,[^,]+,[^,]+(?:,\s*([\d.]+))?\)/);
    const alpha = alphaMatch?.[1] !== undefined ? Number(alphaMatch[1]) : 1;
    expect(alpha).toBeGreaterThanOrEqual(0.98);
    await page.keyboard.press("Escape");
    await expect(relDrawer).toHaveCount(0);

    // 2. Switch to card view: venue badge shows arXiv · 2026, excerpt splits 做法 / 发现 into 2 lines
    await page.getByRole("button", { name: "卡片视图" }).click();
    const card = page.locator('[data-library-card="lib-p1"]');
    await expect(card).toBeVisible();
    await expect(card.locator('[data-venue-badge="true"]')).toContainText("arXiv");
    const excerptLines = card.locator('[data-library-excerpt="true"] p');
    await expect(excerptLines).toHaveCount(2);
    await card.getByRole("button", { name: "引文脉络" }).click();
    await expect(relDrawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(relDrawer).toHaveCount(0);

    // 3. Wide-screen Steward opens non-modally (scrim hidden!)
    await page.getByRole("button", { name: "助手" }).click();
    await expect(page.locator('[data-steward-panel="true"]')).toBeVisible();
    const scrimDisplay = await page
      .locator(".scrim")
      .evaluate((el) => getComputedStyle(el).display);
    expect(scrimDisplay).toBe("none");
    await page.getByRole("button", { name: "关闭助手" }).click();

    // 4. Tabbed settings replace the old scrolling page. Verify actual
    // top clearance and that the previous group's controls are gone.
    await page.goto("/settings");
    await page.locator('[data-settings-tab="models"]').click();
    const models = page.locator("#models h2");
    await expect(models).toBeInViewport({ ratio: 1 });
    expect((await models.boundingBox())!.y).toBeGreaterThanOrEqual(72);
    await expect(page.getByRole("heading", { name: "外观主题" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "保存画像" })).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("Backfill evolution timeline: clean non-overlapping multi-year and single-year 12-month view", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorGuards(page);

    const mockBackfill = [
      {
        id: "bf-2000-1",
        uniqueKey: "doi:10.5555/dkt-2000-hig",
        venueId: null,
        editionId: null,
        venueFullName: "Advances in Neural Information Processing Systems",
        venueAbbr: "NeurIPS",
        venueTier: "CCF-A",
        title: "Deep Information Retrieval",
        authors: ["Chris Piech"],
        authorProfiles: [
          {
            name: "Chris Piech",
            openAlexId: null,
            orcid: null,
            affiliation: "Stanford University",
            position: "first",
            isCorresponding: false,
          },
        ],
        abstract: "DKT seminal work",
        publishedAt: "2000-12-01",
        publicationDate: "2000-12-01",
        doi: "10.5555/dkt-2000-hig",
        arxivId: null,
        externalUrl: "https://example.com/dkt",
        oaPdfUrl: null,
        aiScore: 92,
        entryScore: 92,
        aiTldr: "DKT",
        aiTransferNote: null,
        matchedDirectionIds: [],
        matchedScholarIds: [],
        citationCount: 2500,
        classic: true,
        triageStatus: "new",
        fetchedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "bf-2024-jan",
        uniqueKey: "doi:10.1007/clim-2024-jan",
        venueId: null,
        editionId: null,
        venueFullName: "AI for Climate Simulation",
        venueAbbr: "CLIM",
        venueTier: "AI+Ed",
        title: "Adaptive Simulation in January 2024",
        authors: ["Alice"],
        authorProfiles: [
          {
            name: "Alice",
            openAlexId: null,
            orcid: null,
            affiliation: "CMU",
            position: "first",
            isCorresponding: false,
          },
        ],
        abstract: "Adaptive simulation",
        publishedAt: "2024-01-15",
        publicationDate: "2024-01-15",
        doi: "10.1007/clim-2024-jan",
        arxivId: null,
        externalUrl: "https://example.com/clim-2024-jan",
        oaPdfUrl: null,
        aiScore: 86,
        entryScore: 86,
        aiTldr: "Adaptive simulation",
        aiTransferNote: null,
        matchedDirectionIds: [],
        matchedScholarIds: [],
        citationCount: 45,
        classic: false,
        triageStatus: "new",
        fetchedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "bf-2024-nov",
        uniqueKey: "doi:10.5281/archive-2024-nov",
        venueId: null,
        editionId: null,
        venueFullName: "Open Archive",
        venueAbbr: "ARCH",
        venueTier: "AI+Ed",
        title: "Diagnostic Modeling in November 2024",
        authors: ["Bob"],
        authorProfiles: [
          {
            name: "Bob",
            openAlexId: null,
            orcid: null,
            affiliation: "MIT",
            position: "first",
            isCorresponding: false,
          },
        ],
        abstract: "Diagnostic modeling",
        publishedAt: "2024-11-20",
        publicationDate: "2024-11-20",
        doi: "10.5281/archive-2024-nov",
        arxivId: null,
        externalUrl: "https://example.com/archive-2024-nov",
        oaPdfUrl: null,
        aiScore: 88,
        entryScore: 88,
        aiTldr: "Diagnostic modeling",
        aiTransferNote: null,
        matchedDirectionIds: [],
        matchedScholarIds: [],
        citationCount: 62,
        classic: false,
        triageStatus: "new",
        fetchedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    const fulfillTimeline = (route: import("@playwright/test").Route) => {
      const url = new URL(route.request().url());
      const yr = url.searchParams.get("year");
      const filtered =
        yr && /^\d{4}$/.test(yr)
          ? mockBackfill.filter((i) => i.publishedAt.startsWith(yr))
          : mockBackfill;
      return route.fulfill({ json: filtered });
    };
    await page.route("**/api/backfill/timeline*", fulfillTimeline);
    await page.route("**/api/radar?*", fulfillTimeline);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/backfill");

    // Open 演进图谱
    await page.getByRole("button", { name: "演进图谱" }).click();
    const timeline = page.locator('[data-evolution-timeline="true"]');
    await expect(timeline).toBeVisible();
    await expect(timeline).toHaveAttribute("data-timeline-mode", "multi_year");

    // Zero 12-pill overflow strip below chart
    await expect(
      timeline.locator('[data-timeline-overflow-strip="true"]'),
    ).toHaveCount(0);

    // 2000 timeline milestone pill does NOT overlap top count label
    const count2000Box = await timeline
      .locator('[data-timeline-col-count="2000"]')
      .boundingBox();
    const milestoneBox = await timeline
      .locator('[data-timeline-milestone="2000"] rect')
      .nth(1)
      .boundingBox();
    expect(count2000Box).not.toBeNull();
    expect(milestoneBox).not.toBeNull();
    expect(milestoneBox!.y).toBeGreaterThanOrEqual(
      count2000Box!.y + count2000Box!.height - 1,
    );

    // Select single year 2024 -> switches to 12-month axis with full horizontal spread
    await page.locator('[data-coverage-toggle="true"]').click();
    await page.locator('[data-coverage-year="2024"]').click();
    await expect(timeline).toHaveAttribute("data-timeline-mode", "single_year");
    await expect(timeline.locator('[data-timeline-xtick="2024-01"]')).toBeVisible();
    await expect(timeline.locator('[data-timeline-xtick="2024-12"]')).toBeVisible();
    await expect(timeline).not.toContainText("点击筛选本年");

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
