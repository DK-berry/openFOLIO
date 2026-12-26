import { maxYear } from "@/shared/backfill-range";
import { expect, test } from "@playwright/test";

const NOW = "2026-12-15T06:00:00.000Z";

test("V4 AI-Era Research Paradigm UI overhaul across Review Inbox, 10-item News, Co-Authorship Graph, Library, Venues Patrol & Responsive QA", async ({
  page,
  request,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  // Mock Worker 4C backend endpoints cleanly
  const scholarsState = [
    {
      id: "sch-lan",
      openAlexId: "A5011111111",
      displayName: "Andrew Lan",
      displayNameZh: "兰安德",
      orcid: "0000-0002-1111-2222",
      affiliation: "UMass Amherst",
      hIndex: 39,
      worksCount: 165,
      citedByCount: 6820,
      topics: ["Information Retrieval", "Climate Modeling", "Automated Feedback"],
      group: "primary",
      followedAt: NOW,
      lastSyncedAt: NOW,
      homepageUrl: "https://people.umass.edu/andrewlan/",
      googleScholarUrl: "https://scholar.google.com/citations?user=andrewlan",
      dblpUrl: "https://dblp.org/pid/123/456.html",
      linksCheckedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: "sch-scarlatos",
      openAlexId: "A5022222222",
      displayName: "Alexander Scarlatos",
      displayNameZh: null,
      orcid: null,
      affiliation: "UMass Amherst",
      hIndex: 12,
      worksCount: 28,
      citedByCount: 620,
      topics: ["LLM Simulation", "Math Feedback"],
      group: "primary",
      followedAt: null,
      lastSyncedAt: null,
      homepageUrl: null,
      googleScholarUrl: null,
      dblpUrl: null,
      linksCheckedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: "sch-baker",
      openAlexId: "A5033333333",
      displayName: "Sam Rowan",
      displayNameZh: "瑞安·贝克",
      orcid: "0000-0002-3051-3232",
      affiliation: "University of Pennsylvania",
      hIndex: 80,
      worksCount: 558,
      citedByCount: 32478,
      topics: ["Open Archive", "Data Analytics"],
      group: "primary",
      followedAt: NOW,
      lastSyncedAt: NOW,
      homepageUrl: "https://labs.example.org/ryanbaker/",
      googleScholarUrl: null,
      dblpUrl: null,
      linksCheckedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ];

  const edgesState = [
    {
      id: "edge-lan-scarlatos",
      sourceScholarId: "sch-lan",
      targetScholarId: "sch-scarlatos",
      weight: 4,
      sharedWorks: [
        {
          title:
            "Improving Automated Distractor Generation for Math Multiple-Choice Questions with Overgenerate-and-Rank",
          year: 2024,
          doi: "10.18653/v1/2024.bea-1.1",
          venue: "BEA @ ACL",
        },
        {
          title:
            "Exploring Information Retrieval in Human-System Dialogues using LLMs",
          year: 2025,
          doi: "10.1145/3706468.3706490",
          venue: "LANGX",
        },
      ],
      updatedAt: NOW,
    },
  ];

  await page.route("**/api/scholars/graph", async (route) => {
    const missing = scholarsState.filter(
      (s) => !s.homepageUrl || !s.googleScholarUrl || !s.orcid,
    ).length;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        nodes: scholarsState,
        edges: edgesState,
        missingLinksCount: missing,
      }),
    });
  });

  await page.route("**/api/scholars/enrich-all", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        enriched: 2,
        edgesBuilt: 1,
        missingLinksCount: 1,
      }),
    });
  });

  await page.route("**/api/scholars/*/links", async (route) => {
    const parts = new URL(route.request().url()).pathname.split("/");
    const oaId = parts[parts.length - 2];
    const body = route.request().postDataJSON() as Record<string, string | null>;
    const target = scholarsState.find((s) => s.openAlexId === oaId);
    if (!target) {
      await route.fulfill({ status: 404, body: "{}" });
      return;
    }
    target.homepageUrl = body.homepageUrl ?? null;
    target.googleScholarUrl = body.googleScholarUrl ?? null;
    target.orcid = body.orcid ?? null;
    target.dblpUrl = body.dblpUrl ?? null;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ scholar: target }),
    });
  });

  await page.route("**/api/scholars/*/enrich", async (route) => {
    const parts = new URL(route.request().url()).pathname.split("/");
    const oaId = parts[parts.length - 2];
    const target = scholarsState.find((s) => s.openAlexId === oaId);
    if (!target) {
      await route.fulfill({ status: 404, body: "{}" });
      return;
    }
    target.homepageUrl = target.homepageUrl ?? "https://example.edu/homepage";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ scholar: target }),
    });
  });

  await page.route("**/api/scholars/*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (
      path.endsWith("/graph") ||
      path.endsWith("/enrich-all") ||
      path.endsWith("/links") ||
      path.endsWith("/enrich") ||
      path.endsWith("/follow") ||
      path.endsWith("/search") ||
      path.endsWith("/sync")
    ) {
      await route.fallback();
      return;
    }
    const oaId = path.split("/").pop();
    const target =
      scholarsState.find((s) => s.openAlexId === oaId) ?? scholarsState[0]!;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scholar: target,
        works: [],
      }),
    });
  });

  await page.route("**/api/scholars", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(scholarsState),
    });
  });

  // Mock /api/news with 12 items to prove UI strictly enforces <= 10!
  const mockNewsItems = Array.from({ length: 12 }, (_, i) => ({
    id: `news-${i + 1}`,
    day: "2026-12-15",
    category:
      i % 4 === 0
        ? "学术圈热议"
        : i % 4 === 1
          ? "模型与架构"
          : i % 4 === 2
            ? "跨学科研究"
            : "大厂与产业",
    headlineZh: `第 ${i + 1} 条 AI 圈重磅动态：顶会评审机制与推理模型架构迎来新进展`,
    summaryZh: `一句话背景补充 ${i + 1}，聚焦研究范式与行业落地影响。`,
    sourceName: i % 2 === 0 ? "MIT Tech Review" : "The Batch",
    sourceUrl: `https://example.org/ai-news-${i + 1}`,
    publishedAt: "2026-12-15",
    rank: i + 1,
    createdAt: NOW,
  }));

  await page.route(
    (url) => url.pathname === "/api/news",
    async (route) => {
      const reqUrl = new URL(route.request().url());
      const reqDay = reqUrl.searchParams.get("day") ?? "2026-12-15";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          day: reqDay,
          items: mockNewsItems.map((it) => ({ ...it, day: reqDay })),
          sourcesChecked: ["MIT Tech Review", "The Batch"],
          failedSources: [],
          generatedAt: NOW,
        }),
      });
    },
  );

  // Seed real venue, direction, and 2 radar items (1 enriched + 1 un-enriched)
  let venueId: string | null = null;
  let directionId: string | null = null;
  const createdRadarIds: string[] = [];
  const createdPaperIds: string[] = [];

  try {
    const venue = await (
      await request.post("/api/venues", {
        data: {
          abbr: "LANGX",
          fullName: "International Language and Knowledge Conference",
          kind: "conference",
          rankSystem: "other",
          rankValue: "领域会议",
          connectorType: "openalex",
          homeUrl: "https://series2.example.org/",
        },
      })
    ).json();
    venueId = venue.id;

    const direction = await (
      await request.post("/api/directions", {
        data: {
          slug: "kt-v4-e2e",
          name: "信息检索 (IR)",
          keywords: ["information retrieval", "graph analysis"],
        },
      })
    ).json();
    directionId = direction.id;

    const p1 = await (
      await request.post("/api/radar", {
        data: {
          venueId: venue.id,
          uniqueKey: "doi:10.1145/v4-e2e-1",
          doi: "10.1145/v4-e2e-1",
          title:
            "Exploring Information Retrieval in Human-System Dialogues using Large Language Models",
          authors: ["Alexander Scarlatos", "Sam Rowan", "Andrew Lan"],
          authorProfiles: [
            {
              name: "Alexander Scarlatos",
              openAlexId: "A5022222222",
              affiliation: "UMass Amherst",
              position: "first",
              isCorresponding: false,
            },
            {
              name: "Sam Rowan",
              openAlexId: "A5033333333",
              affiliation: "University of Pennsylvania",
              position: "middle",
              isCorresponding: false,
            },
            {
              name: "Andrew Lan",
              openAlexId: "A5011111111",
              affiliation: "UMass Amherst",
              position: "last",
              isCorresponding: true,
            },
          ],
          venueFullName:
            "International Language and Knowledge Conference",
          venueTier: "领域会议",
          publishedAt: "2025-03-10",
          citationCount: 124,
          abstract:
            "Dialogue-based information retrieval generates rich linguistic traces beyond binary correctness. We introduce a dialogue-aware information retrieval framework that jointly models query terms, index depth, and relevance feedback across multi-turn search sessions.",
          externalUrl: "https://example.org/v4-langx-1",
          oaPdfUrl: "https://example.org/v4-langx-1.pdf",
          aiScore: 94,
          aiTldr:
            "将多轮团队对话语义融入信息检索，突破传统仅看对错标签的局限",
          aiTransferNote:
            "可参考其对话层级建模方式，分开评估单轮查询与多轮查询的检索效果。",
          matchedDirectionIds: [direction.id],
        },
      })
    ).json();
    createdRadarIds.push(p1.id);

    const p2 = await (
      await request.post("/api/radar", {
        data: {
          venueId: venue.id,
          uniqueKey: "doi:10.1145/v4-e2e-2",
          doi: "10.1145/v4-e2e-2",
          title:
            "Interpretable Graph Analysis under Sparse Laboratory Interaction Logs",
          authors: ["Wei Chen", "Mei Lin"],
          authorProfiles: [
            {
              name: "Wei Chen",
              affiliation: "Tsinghua University",
              position: "first",
              isCorresponding: false,
            },
            {
              name: "Mei Lin",
              affiliation: "Beijing Normal University",
              position: "last",
              isCorresponding: true,
            },
          ],
          venueTier: "CCF A",
          publishedAt: "2026-01-18",
          citationCount: 18,
          abstract:
            "We propose a sparse prior for interpretable graph analysis models in low-resource field study environments.",
          externalUrl: "https://example.org/v4-langx-2",
          aiScore: 86,
          aiTldr: null,
          aiTransferNote: null,
          matchedDirectionIds: [direction.id],
        },
      })
    ).json();
    createdRadarIds.push(p2.id);

    // Mock backfill timeline items before initial workspace mount so SWR cache & sidebar stay consistent
    const backfillTimelineItems = [
      {
        id: "bf-dkt-2015",
        uniqueKey: "doi:10.5555/dkt-2015-timeline",
        title: "Deep Information Retrieval",
        authors: ["Chris Piech", "Jonathan Bassen", "Jonathan Huang"],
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
        abstract:
          "Information retrieval — modeling participant knowledge over time — is a foundational problem in computer-aided climate. We introduce Deep Information Retrieval using recurrent neural networks.",
        publishedAt: "2015-12-07",
        publicationDate: "2015-12-07",
        doi: "10.5555/dkt-2015-timeline",
        arxivId: null,
        externalUrl: "https://example.org/dkt-2015",
        oaPdfUrl: null,
        citationCount: 1850,
        venueId,
        editionId: null,
        aiScore: 95,
        entryScore: 95,
        aiTldr: "2015 深度信息检索开山之作，用循环神经网络刻画文档索引动态变化",
        aiTransferNote: "十年演进脉络原点文献",
        matchedDirectionIds: directionId ? [directionId] : [],
        venueFullName: "Advances in Neural Information Processing Systems",
        venueAbbr: "NeurIPS",
        venueTier: "CCF A",
        triageStatus: "new",
        classic: true,
        fetchedAt: NOW,
      },
      {
        ...p1,
        id: "bf-langx-2025",
        publicationDate: "2025-03-10",
        entryScore: 94,
        venueAbbr: "LANGX",
        triageStatus: "new",
        matchedScholarIds: ["A5011111111"],
      },
    ];

    await page.route("**/api/backfill/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          total: 2,
          byYear: { "2026": 0, "2025": 1, "2024": 0, pre2024: 1 },
          classics: 1,
          activeJob: null,
          lastJob: null,
        }),
      });
    });

    await page.route("**/api/backfill/timeline*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(backfillTimelineItems),
      });
    });

    await page.route(
      (url) =>
        url.pathname === "/api/radar" &&
        url.searchParams.get("stream") === "backfill",
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(backfillTimelineItems),
        });
      },
    );

    // 1. Verify «待审阅» (/triage) at 1440x900
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/triage");

    await expect(page.getByRole("heading", { level: 1 })).toHaveText("待审阅");
    await expect(page.locator("kbd")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /刷新前沿/ }),
    ).toHaveCount(0);

    // Sidebar 5 pillars & badges
    const nav = page.getByRole("navigation", { name: "工作台" });
    await expect(nav).toContainText("待审阅");
    await expect(nav).toContainText("学术热点");
    await expect(nav).toContainText("学术洞察");
    await expect(nav).toContainText("我的文献");
    await expect(nav).toContainText("历史补档");
    await expect(nav).toContainText(`2000–${maxYear()}`);

    // Card Anatomy checks on Slide 1
    const slide1 = page.locator('[data-active-slide="true"]');
    await expect(slide1.locator('[data-venue-bar="true"]')).toContainText("LANGX");
    await expect(slide1.locator('[data-venue-bar="true"]')).toContainText("领域会议");
    await expect(slide1.locator('[data-venue-bar="true"]')).toContainText("引用 124");
    await expect(slide1.locator('[data-venue-bar="true"]')).toContainText("信息检索 (IR)");
    await expect(
      slide1.getByRole("heading", { level: 2, name: p1.title }),
    ).toBeVisible();
    await expect(slide1.locator('[data-author-chips="true"]')).toContainText("一作");
    await expect(slide1.locator('[data-author-chips="true"]')).toContainText("Alexander Scarlatos");
    await expect(slide1.locator('[data-author-chips="true"]')).toContainText("UMass Amherst");
    await expect(slide1.locator('[data-author-chips="true"]')).toContainText("通讯");
    await expect(slide1.locator('[data-author-chips="true"]')).toContainText("Andrew Lan*");
    await expect(
      slide1.getByRole("button", { name: "+1 位合著者" }),
    ).toBeVisible();

    // Abstract directly visible & expandable
    await expect(slide1.locator('[data-abstract-section="true"]')).toContainText(
      "Dialogue-based information retrieval",
    );
    await slide1.getByRole("button", { name: "展开完整摘要" }).click();
    await expect(slide1.getByRole("button", { name: "收起摘要" })).toBeVisible();

    // AI Digest below abstract
    await expect(slide1.locator('[data-ai-digest="true"]')).toContainText(
      "一句话看懂",
    );
    await expect(slide1.locator('[data-ai-digest="true"]')).toContainText(
      "对你的启发",
    );

    await page.screenshot({
      path: testInfo.outputPath("v4-triage-1440x900.png"),
      animations: "disabled",
    });

    // Save paper 1 -> verify saved & capture paperId for the library test
    const saveRespPromise = page.waitForResponse(
      (r) => r.url().endsWith("/triage") && r.request().method() === "POST",
    );
    await slide1.getByRole("button", { name: "先收藏" }).click();
    await page
      .getByRole("button", { name: "★★ 重点参考", exact: true })
      .click();
    const saveJson = (await (await saveRespPromise).json()) as {
      undoPaperId?: string;
    };
    if (saveJson.undoPaperId) createdPaperIds.push(saveJson.undoPaperId);

    // Slide 2 is un-enriched -> verify inline "生成 AI 速读" button works
    const slide2 = page.locator('[data-active-slide="true"]');
    await expect(
      slide2.getByRole("heading", { level: 2, name: p2.title }),
    ).toBeVisible();
    await expect(
      slide2.getByRole("button", { name: "生成 AI 速读" }),
    ).toBeVisible();

    // 2. Verify «学术热点» (/pulse) — strictly <= 10 news items, zero paper/GitHub dumps
    await page.getByRole("link", { name: "学术热点" }).click();
    await expect(page).toHaveURL(/\/pulse$/);
    await expect(page.locator("kbd")).toHaveCount(0);
    await expect(page.locator('[data-news-card="true"]')).toHaveCount(10);
    await expect(page.locator('[data-news-list="true"]')).toContainText(
      "第 1 条",
    );
    await expect(page.locator('[data-news-list="true"]')).toContainText(
      "第 10 条",
    );
    await expect(page.locator('[data-news-list="true"]')).not.toContainText(
      "第 11 条",
    );
    await expect(page.locator("body")).not.toContainText("近期活跃研究仓库");
    await expect(page.locator("body")).not.toContainText("HF 每日热榜");

    await page.screenshot({
      path: testInfo.outputPath("v4-pulse-1440x900.png"),
      animations: "disabled",
    });

    // 3. Verify «学术洞察» (/scholars) — SVG Graph, Edge Shared Works, Missing-Link Reminder & Inline Editor
    await page.getByRole("link", { name: /学术洞察/ }).click();
    await page.getByRole("button", { name: "合作图谱", exact: true }).click();
    await expect(page).toHaveURL(/\/scholars\?view=graph$/);
    await expect(page.locator("kbd")).toHaveCount(0);

    const graph = page.locator('[data-scholar-graph="true"]');
    await expect(graph).toBeVisible();
    await expect(
      graph.getByRole("img", { name: "学者合著关系图谱" }),
    ).toBeVisible();
    await expect(graph.locator('[data-graph-node="A5011111111"]')).toBeVisible();
    await expect(graph.locator('[data-graph-node="A5022222222"]')).toBeVisible();
    await expect(graph.locator('[data-missing-link-dot="true"]').first()).toBeVisible();

    // Click co-authorship edge -> opens shared works card
    await graph.locator('[data-graph-edge-badge="edge-lan-scarlatos"]').click();
    const edgeCard = page.locator('[data-edge-card="true"]');
    await expect(edgeCard).toBeVisible();
    await expect(edgeCard).toContainText("共同发表 4 篇论文");
    await expect(edgeCard).toContainText("Improving Automated Distractor Generation");
    await edgeCard.getByRole("button", { name: "关闭合著详情" }).click();

    await page.screenshot({
      path: testInfo.outputPath("v4-scholars-graph-1440x900.png"),
      animations: "disabled",
    });

    // Click Scarlatos node (missing homepage/scholar) -> inline link editor
    await graph.locator('[data-graph-node="A5022222222"]').click();
    const drawer = page.locator('[data-scholar-drawer="true"]');
    await expect(drawer).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: "待补充主页" }),
    ).toBeVisible();
    await drawer.getByRole("button", { name: "编辑/补充外链" }).click();
    await expect(drawer.locator('[data-scholar-link-editor="true"]')).toBeVisible();
    await drawer.getByLabel("个人主页 URL").fill("https://scarlatos.edu/");
    await drawer.getByRole("button", { name: "保存外链" }).click();
    await expect(drawer.getByRole("link", { name: "个人主页" })).toHaveAttribute(
      "href",
      "https://scarlatos.edu/",
    );
    await drawer.getByRole("button", { name: "关闭学者档案" }).click();

    // 4. Verify the library and related works drawer.
    await page.route("**/api/papers/*/related", async (route) => {
      const parts = new URL(route.request().url()).pathname.split("/");
      const targetPaperId = parts[parts.length - 2] ?? "paper-demo-1";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          paperId: targetPaperId,
          similarInFolio: [
            {
              title: p1.title,
              authors: p1.authors,
              year: 2025,
              venue: "LANGX",
              citationCount: 124,
              doi: p1.doi,
              url: p1.externalUrl,
              inFolioPaperId: targetPaperId,
            },
          ],
          earlierWorks: [
            {
              title: "Deep Information Retrieval",
              authors: ["Chris Piech", "Jonathan Bassen", "Jonathan Huang"],
              year: 2015,
              venue: "NeurIPS",
              citationCount: 1850,
              doi: "10.5555/2969239.2969296",
              url: "https://example.org/dkt-2015",
              inFolioPaperId: null,
            },
          ],
          laterWorks: [
            {
              title:
                "Comparing Retrieval Latency and Ranking Quality in Search Systems",
              authors: ["Andrew Lan", "Alexander Scarlatos"],
              year: 2026,
              venue: "CLIM",
              citationCount: 19,
              doi: "10.1007/clim-2026-demo",
              url: "https://example.org/clim-2026-demo",
              inFolioPaperId: null,
            },
          ],
        }),
      });
    });

    await page.getByRole("link", { name: "我的文献" }).click();
    await expect(page).toHaveURL(/\/library$/);
    await expect(page.locator("kbd")).toHaveCount(0);
    await expect(page.getByText(p1.title)).toBeVisible();

    // Open ResearchRabbit-inspired «引文脉络» Related Works Drawer from compact table row menu
    await page
      .locator(`[data-library-row="${createdPaperIds[0]}"]`)
      .getByRole("combobox", { name: "论文操作" })
      .selectOption("related");
    const relatedDrawer = page.locator('[data-related-drawer="true"]');
    await expect(relatedDrawer).toBeVisible();
    await expect(page.locator("kbd")).toHaveCount(0);
    await expect(
      relatedDrawer.locator('[data-related-section="similar"]'),
    ).toContainText("库内关联文献");
    await expect(
      relatedDrawer.locator('[data-related-section="earlier"]'),
    ).toContainText("Deep Information Retrieval");
    await expect(
      relatedDrawer.locator('[data-related-section="later"]'),
    ).toContainText("Comparing Retrieval Latency");

    // 1-click import from earlierWorks into library (and register created ID for cleanup)
    const importRespPromise = page.waitForResponse(
      (r) => r.url().endsWith("/api/papers/import") && r.request().method() === "POST",
    );
    await relatedDrawer
      .locator('[data-related-section="earlier"]')
      .getByRole("button", { name: "导入文献库" })
      .click();
    const importedJson = (await (await importRespPromise).json()) as {
      paper?: { id?: string };
    };
    if (importedJson.paper?.id) createdPaperIds.push(importedJson.paper.id);
    await expect(
      relatedDrawer.locator('[data-related-section="earlier"]'),
    ).toContainText("已在库内 · 去精读");

    await page.screenshot({
      path: testInfo.outputPath("v4-related-drawer-1440x900.png"),
      animations: "disabled",
    });
    await relatedDrawer.getByRole("button", { name: "关闭引文脉络" }).click();
    await expect(relatedDrawer).toHaveCount(0);

    // 4b. Verify «历史补档» (/backfill) — Litmaps-inspired 演进图谱
    await page.getByRole("link", { name: /历史补档/ }).click();
    await expect(page).toHaveURL(/\/backfill$/);
    await expect(page.locator("kbd")).toHaveCount(0);

    await page.getByRole("button", { name: "演进图谱" }).click();
    const timeline = page.locator('[data-evolution-timeline="true"]');
    await expect(timeline).toBeVisible();
    await expect(timeline.locator('[data-timeline-svg="true"]')).toBeVisible();
    await expect(timeline).toContainText("2000 补档起点");
    await expect(timeline.locator('[data-timeline-xtick="2026"]')).toBeVisible();
    await expect(timeline.locator('[data-timeline-ytick="1000"]')).toBeVisible();
    await expect(
      timeline.locator('[data-timeline-node="bf-dkt-2015"]'),
    ).toBeVisible();
    await expect(
      timeline.locator('[data-timeline-node="bf-langx-2025"]'),
    ).toBeVisible();

    // Click node -> opens bottom preview card with 展开摘要 / 收藏入库 / 查看原文
    await timeline.locator('[data-timeline-node="bf-dkt-2015"]').click();
    const preview = timeline.locator('[data-timeline-preview="true"]');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText("Deep Information Retrieval");
    await expect(preview).toContainText("Stanford University");
    await expect(preview.getByRole("button", { name: "收藏入库" })).toBeVisible();
    await expect(preview.getByRole("link", { name: "查看原文" })).toBeVisible();
    await preview.getByRole("button", { name: "展开摘要" }).click();
    await expect(preview).toContainText("foundational problem in computer-aided climate");
    await expect(page.locator("kbd")).toHaveCount(0);

    await page.screenshot({
      path: testInfo.outputPath("v4-backfill-timeline-1440x900.png"),
      animations: "disabled",
    });

    // 5. Verify «会议与期刊» (/venues) — Scheduled Patrol Strip & Per-Venue 补档本刊 button
    await page.getByRole("button", { name: "管理设置" }).click();
    await page.getByRole("link", { name: "会议与期刊" }).click();
    await expect(page).toHaveURL(/\/venues$/);
    await expect(page.locator("kbd")).toHaveCount(0);
    await expect(page.locator('[data-patrol-card="true"]')).toContainText(
      "后台定时自动巡检",
    );
    await expect(page.locator('[data-patrol-card="true"]')).toContainText(
      "立即巡检一次",
    );
    await expect(
      page.getByRole("button", { name: "补档 LANGX" }),
    ).toBeVisible();

    await page.screenshot({
      path: testInfo.outputPath("v4-venues-1440x900.png"),
      animations: "disabled",
    });

    // 6. Responsive QA checks at 1280x800 and 390x844
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/triage");
    const overflow1280 = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow1280).toBe(false);
    await expect(page.locator("kbd")).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("v4-triage-1280x800.png"),
      animations: "disabled",
    });

    await page.setViewportSize({ width: 390, height: 844 });
    const overflow390 = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow390).toBe(false);
    await expect(page.locator("kbd")).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("v4-triage-390x844.png"),
      animations: "disabled",
    });

    await page.goto("/pulse");
    const pulseOverflow390 = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(pulseOverflow390).toBe(false);
    await page.screenshot({
      path: testInfo.outputPath("v4-pulse-390x844.png"),
      animations: "disabled",
    });

    await page.goto("/scholars");
    await page.getByRole("button", { name: "合作图谱", exact: true }).click();
    const scholarsOverflow390 = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(scholarsOverflow390).toBe(false);
    await page.screenshot({
      path: testInfo.outputPath("v4-scholars-390x844.png"),
      animations: "disabled",
    });
  } finally {
    for (const id of createdPaperIds) {
      await request.delete(`/api/papers/import?id=${id}`).catch(() => {});
    }
    for (const id of createdRadarIds) {
      await request
        .post(`/api/radar/${id}/triage`, { data: { action: "dismiss" } })
        .catch(() => {});
    }
    if (directionId) {
      await request.delete(`/api/directions/${directionId}`).catch(() => {});
    }
    if (venueId) {
      await request.delete(`/api/venues/${venueId}`).catch(() => {});
    }
  }

  expect(errors).toEqual([]);
});
