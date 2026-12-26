import { maxYear } from "@/shared/backfill-range";
import { expect, test, type Page } from "@playwright/test";

const NOW = "2026-12-15T04:00:00.000Z";

function mockScholarsList() {
  return [
    {
      id: "sch-baker",
      openAlexId: "A5088695714",
      displayName: "Sam Rowan",
      displayNameZh: "瑞安·贝克",
      orcid: "https://orcid.org/0000-0002-3051-3232",
      affiliation: "University of Pennsylvania",
      hIndex: 80,
      worksCount: 558,
      citedByCount: 32478,
      topics: [
        "Open Archive",
        "Data Analytics",
        "Integrated Trial Systems",
      ],
      group: "primary",
      followedAt: NOW,
      lastSyncedAt: NOW,
      homepageUrl: "https://labs.example.org/ryanbaker/",
      googleScholarUrl: "https://scholar.google.com/citations?user=baker",
      dblpUrl: null,
      linksCheckedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: "sch-piech",
      openAlexId: "A5074969309",
      displayName: "Chris Piech",
      displayNameZh: "克里斯·皮奇",
      orcid: "https://orcid.org/0000-0001-5140-0467",
      affiliation: "Stanford University",
      hIndex: 36,
      worksCount: 120,
      citedByCount: 20344,
      topics: [
        "Deep Information Retrieval",
        "AI for Climate",
        "Data Analytics",
      ],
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
      id: "sch-bengio",
      openAlexId: "A5086198262",
      displayName: "Yoshua Bengio",
      displayNameZh: "约书亚·本吉奥",
      orcid: "https://orcid.org/0000-0002-9322-3515",
      affiliation: "Mila - Quebec AI Institute",
      hIndex: 215,
      worksCount: 1120,
      citedByCount: 842000,
      topics: ["Deep Learning", "Causal Representation", "AI Safety"],
      group: "general_ai",
      followedAt: null,
      lastSyncedAt: null,
      homepageUrl: "https://yoshuabengio.org/",
      googleScholarUrl: "https://scholar.google.com/citations?user=bengio",
      dblpUrl: null,
      linksCheckedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ];
}

function mockNewsPayload() {
  const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  return {
    day,
    generatedAt: NOW,
    sourcesChecked: ["TechCrunch AI", "MIT Technology Review", "The Batch"],
    failedSources: [],
    items: [
      {
        id: "news-1",
        day,
        category: "跨学科研究",
        headlineZh:
          "跨机构团队联合发布开放式检索评测方案，强调跨领域迁移测试。",
        summaryZh:
          "新基准覆盖文本检索与编程场景，重点识别数据重复导致的效果高估。",
        sourceName: "MIT Technology Review",
        sourceUrl: "https://example.org/news-1",
        publishedAt: "2026-12-15",
        rank: 1,
        createdAt: NOW,
      },
      {
        id: "news-2",
        day,
        category: "模型与架构",
        headlineZh:
          "DeepSeek 公布新一代推理模型训练技术报告，展示更低算力成本的过程验证方案。",
        summaryZh: null,
        sourceName: "The Batch",
        sourceUrl: "https://example.org/news-2",
        publishedAt: "2026-12-14",
        rank: 2,
        createdAt: NOW,
      },
      {
        id: "news-3",
        day,
        category: "学术圈热议",
        headlineZh:
          "NeurIPS 与 ICLR 联合讨论大语言模型辅助审稿透明披露新规，引发程序委员会热议。",
        summaryZh: "拟要求投稿与审稿阶段明确标注 AI 工具介入边界。",
        sourceName: "Nature News",
        sourceUrl: "https://example.org/news-3",
        publishedAt: "2026-12-14",
        rank: 3,
        createdAt: NOW,
      },
    ],
  };
}

async function installSocialPulseMocks(page: Page) {
  const scholars = mockScholarsList();

  await page.route("**/api/scholars/graph", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        nodes: scholars,
        edges: [
          {
            id: "edge-baker-piech",
            sourceScholarId: "sch-baker",
            targetScholarId: "sch-piech",
            weight: 2,
            sharedWorks: [
              {
                title: "Information Retrieval Across Open-Ended Laboratories",
                year: 2025,
                doi: "10.1145/example-shared-1",
                venue: "LANGX",
              },
            ],
            updatedAt: NOW,
          },
        ],
        missingLinksCount: 1,
      }),
    });
  });

  await page.route("**/api/scholars/search**", async (route) => {
    const url = new URL(route.request().url());
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const matches = scholars
      .filter(
        (s) =>
          s.displayName.toLowerCase().includes(q) ||
          (s.displayNameZh ?? "").toLowerCase().includes(q) ||
          (s.affiliation ?? "").toLowerCase().includes(q) ||
          q.includes("baker"),
      )
      .map((s) => ({
        ...s,
        matchedWork: s.openAlexId === "A5088695714",
        representativeWorks: [
          {
            title: "Open Archive and Data Analytics",
            url: "https://example.org/archive-book",
          },
        ],
      }));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(matches.length > 0 ? matches : [scholars[0]]),
    });
  });

  await page.route("**/api/scholars/sync", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        syncedScholars: scholars.filter((s) => s.followedAt).length,
        newWorks: 2,
        failedBatches: 0,
      }),
    });
  });

  await page.route("**/api/scholars/*/follow", async (route) => {
    const parts = new URL(route.request().url()).pathname.split("/");
    const openAlexId = parts[parts.length - 2];
    const target = scholars.find((s) => s.openAlexId === openAlexId);
    if (!target) {
      await route.fulfill({
        status: 404,
        body: JSON.stringify({
          error: { code: "NOT_FOUND", message: "未找到学者" },
        }),
      });
      return;
    }
    target.followedAt = route.request().method() === "PUT" ? NOW : null;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ scholar: target }),
    });
  });

  await page.route("**/api/scholars/*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (
      path.endsWith("/search") ||
      path.endsWith("/sync") ||
      path.endsWith("/follow") ||
      path.endsWith("/graph")
    ) {
      await route.fallback();
      return;
    }
    const openAlexId = path.split("/").pop();
    const target =
      scholars.find((s) => s.openAlexId === openAlexId) ?? scholars[0]!;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scholar: target,
        works: [
          {
            title:
              "Longitudinal Ranking Stability After Index Updates in Multilingual Search",
            venue: "LANGX",
            year: 2026,
            publishedAt: "2026-12-13",
            citedByCount: 18,
            url: "https://example.org/baker-2026",
            doi: "10.1145/3650000.3650101",
            pdfUrl: null,
            abstract:
              "Longitudinal study of ranking after index updates.",
            inLibrary: false,
            paperId: null,
            radarItemId: null,
          },
        ],
      }),
    });
  });

  await page.route("**/api/scholars", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(scholars),
    });
  });

  const news = mockNewsPayload();
  await page.route("**/api/news/dates", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{ day: news.day, count: news.items.length }]),
    });
  });
  await page.route("**/api/news/schedule", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        enabled: true,
        slots: ["06:00", "12:00", "15:00", "18:00", "21:00"],
        timezone: "Asia/Shanghai",
        lastSlotRunAt: null,
        nextSlotAt: null,
      }),
    });
  });
  await page.route("**/api/news/preferences", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        topCategories: [],
        topKeywords: [],
        totalInteractions: 0,
      }),
    });
  });
  await page.route("**/api/news/refresh", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(news),
    });
  });
  await page.route((url) => url.pathname === "/api/news", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(news),
    });
  });
}

test("commanding 900px scholarly card, author drawer, live 4-stage async patrol banner, and News/Backfill/Scholars views", async ({
  page,
  request,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  await installSocialPulseMocks(page);

  // Mock async patrol ticket & 4-stage polling progression
  let pollStep = 0;
  await page.route("**/api/patrol/trigger", async (route) => {
    pollStep = 0;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        jobId: "job-v4-demo",
        status: "pending",
        stream: "latest",
        deduplicated: false,
      }),
    });
  });

  await page.route("**/api/jobs/job-v4-demo", async (route) => {
    pollStep += 1;
    const progress =
      pollStep === 1
        ? {
            jobId: "job-v4-demo",
            stream: "latest",
            status: "running",
            phase: "fetch",
            completedVenues: 4,
            totalVenues: 10,
            currentVenue: "KDD",
            scanned: 18,
            filtered: 0,
            scored: 0,
            inserted: 0,
            duplicates: 0,
            updated: 0,
            failedVenues: [],
            partial: false,
            updatedAt: new Date().toISOString(),
            lastError: null,
            result: null,
          }
        : {
            jobId: "job-v4-demo",
            stream: "latest",
            status: "succeeded",
            phase: "done",
            completedVenues: 10,
            totalVenues: 10,
            currentVenue: null,
            scanned: 42,
            filtered: 16,
            scored: 16,
            inserted: 5,
            duplicates: 2,
            updated: 0,
            failedVenues: [],
            partial: false,
            updatedAt: new Date().toISOString(),
            lastError: null,
            result: null,
          };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(progress),
    });
  });

  let venueId: string | null = null;
  let directionId: string | null = null;
  const createdRadarIds: string[] = [];

  try {
    const venue = await (
      await request.post("/api/venues", {
        data: {
          abbr: "KDD",
          fullName:
            "ACM SIGKDD Conference on Knowledge Discovery and Data Mining",
          kind: "conference",
          rankSystem: "ccf",
          rankValue: "CCF A",
          connectorType: "openalex",
          homeUrl: "https://kdd.org",
        },
      })
    ).json();
    venueId = venue.id;

    const direction = await (
      await request.post("/api/directions", {
        data: {
          slug: "operator-modeling-v3",
          name: "检索性能建模",
          keywords: ["information retrieval", "causal modeling"],
        },
      })
    ).json();
    directionId = direction.id;

    const p1 = await (
      await request.post("/api/radar", {
        data: {
          venueId: venue.id,
          venueTier: "CCF A",
          uniqueKey: "doi:10.1145/v3-demo-1",
          doi: "10.1145/v3-demo-1",
          title:
            "Measurement of Retrieval Quality Across Collections",
          authors: [
            "Sam Rowan",
            "Wei Chen",
            "Mei Lin",
            "Hana Sato",
            "David Kim",
          ],
          authorProfiles: [
            {
              name: "Sam Rowan",
              openAlexId: "A5088695714",
              affiliation: "University of Pennsylvania",
              position: "first",
              isCorresponding: false,
            },
            {
              name: "Wei Chen",
              affiliation: "Tsinghua University",
              position: "middle",
              isCorresponding: false,
            },
            {
              name: "David Kim",
              affiliation: "Stanford University",
              position: "last",
              isCorresponding: true,
            },
          ],
          publishedAt: "2026-12-10",
          citationCount: 42,
          abstract:
            "We propose a causal latent comparison framework that separates AI-assisted field study accuracy from durable independent problem-solving competence.",
          externalUrl: "https://example.org/v3-paper-1",
          oaPdfUrl: "https://example.org/v3-paper-1.pdf",
          aiScore: 92,
          aiTldr:
            "用分层对照实验比较两种索引方案的跨域检索表现\n做法：构建检索质量模型，联合建模查询深度、请求延迟和相关性标注。\n发现：在 3 个公开检索数据集上，对跨域排序的预测 AUC 提升 9.6%。",
          aiTransferNote:
            "直接对应你的项目质量评估主线，可直接参考其反事实干预评价指标。",
          matchedDirectionIds: [direction.id],
        },
      })
    ).json();
    createdRadarIds.push(p1.id);

    // 1. Verify Commanding 900px Scholarly Card at 1440x900
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/triage");

    await expect(page.locator("kbd")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /刷新前沿/ }),
    ).toHaveCount(0);

    const activeSlide = page.locator('[data-active-slide="true"]');
    const storyCard = activeSlide.locator('[data-story-card="true"]');
    await expect(storyCard).toBeVisible();

    const geometry = await storyCard.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        width: rect.width,
        height: rect.height,
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    expect(geometry.width).toBeGreaterThanOrEqual(720);
    expect(geometry.height).toBeGreaterThanOrEqual(540);
    expect(geometry.docOverflow).toBe(false);

    // Venue bar, Original English Title, First & Corresponding Authors with institutions
    await expect(storyCard).toContainText("KDD");
    await expect(storyCard).toContainText("CCF A");
    await expect(storyCard).toContainText("2026-12-10");
    await expect(storyCard).toContainText("引用 42");
    await expect(storyCard).toContainText("检索性能建模");
    await expect(
      storyCard.getByRole("heading", { level: 2, name: p1.title }),
    ).toBeVisible();
    await expect(storyCard).toContainText("University of Pennsylvania");
    await expect(storyCard).toContainText("David Kim*");
    await expect(
      storyCard.getByRole("button", { name: "+1 位合著者" }),
    ).toBeVisible();

    // Click Author Chip -> opens ScholarProfileDrawer without leaving /triage
    await storyCard.getByRole("button", { name: /Sam Rowan/ }).click();
    const drawer = page.locator('[data-scholar-drawer="true"]');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText("University of Pennsylvania");
    await expect(drawer).toContainText("32.5k");
    await expect(drawer).toContainText("Longitudinal Ranking Stability");

    await drawer.getByRole("button", { name: "关闭学者档案" }).click();
    await expect(drawer).toHaveCount(0);

    // 2. Test Live 4-Stage Async Sync Banner via /venues "立即巡检一次"
    await page.getByRole("button", { name: "管理设置" }).click();
    await page.getByRole("link", { name: "会议与期刊" }).click();
    await expect(page).toHaveURL(/\/venues$/);
    await page.getByRole("button", { name: "立即巡检一次" }).click();
    const syncBanner = page.locator('[data-sync-banner="expanded"]');
    await expect(syncBanner).toBeVisible();
    await expect(syncBanner).toContainText("4/4 完成 · 新增 5 篇高相关", {
      timeout: 8_000,
    });
    await syncBanner.getByRole("button", { name: "立即查看" }).click();
    await expect(page.locator('[data-sync-banner="expanded"]')).toHaveCount(0);

    // 3. Verify «学术热点» (/pulse) — <=10 one-line AI circle news
    await page.getByRole("link", { name: "学术热点" }).click();
    await expect(page).toHaveURL(/\/pulse$/);
    await expect(page.locator("kbd")).toHaveCount(0);
    await expect(page.locator('[data-news-masthead="true"]')).toContainText(
      "今日学术与前沿热点",
    );
    await expect(page.locator('[data-news-card="true"]')).toHaveCount(3);

    await page.getByRole("combobox", { name: "热点分类筛选" }).selectOption("跨学科研究");
    await expect(page.locator('[data-news-card="true"]')).toHaveCount(1);
    await page.getByRole("button", { name: /全部/ }).click();
    await expect(page.locator('[data-news-card="true"]')).toHaveCount(3);

    // 4. Verify «历史补档» (/backfill)
    await page.getByRole("link", { name: /历史补档/ }).click();
    await expect(page).toHaveURL(/\/backfill$/);
    await expect(page.locator("kbd")).toHaveCount(0);
    await expect(page.locator('[data-backfill-metrics="true"]')).toContainText(
      `${maxYear() - 2}–${maxYear()}`,
    );
    await expect(page.locator('[data-backfill-metrics="true"]')).toContainText(
      `2000–${maxYear() - 3}`,
    );
    await page.locator("summary").filter({ hasText: "补档管理" }).click();
    await expect(
      page.getByRole("button", { name: `2000–${maxYear()} 全量补档` }).first(),
    ).toBeVisible();

    // 5. Verify «学术洞察» (/scholars)
    await page.getByRole("link", { name: /学术洞察/ }).click();
    await page.getByRole("button", { name: "合作图谱", exact: true }).click();
    await expect(page).toHaveURL(/\/scholars\?view=graph$/);
    await expect(page.locator("kbd")).toHaveCount(0);
    await expect(page.locator('[data-scholar-graph="true"]')).toBeVisible();

    await page.getByRole("button", { name: "学者列表", exact: true }).click();
    await expect(page.locator('[data-scholars-grid="true"]')).toContainText(
      "Sam Rowan",
    );
    await expect(page.locator('[data-scholars-grid="true"]')).toContainText(
      "Chris Piech",
    );

    const piechCard = page.locator('[data-scholar-card="A5074969309"]');
    await piechCard.getByRole("button", { name: "关注", exact: true }).click();
    await expect(
      piechCard.getByRole("button", { name: "已关注", exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "同步新作" }).click();
    await expect(page.getByText(/已同步 \d+ 位关注学者/)).toBeVisible();

    await page.screenshot({
      path: testInfo.outputPath("v3-scholars-1440x900.png"),
      animations: "disabled",
    });
  } finally {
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
