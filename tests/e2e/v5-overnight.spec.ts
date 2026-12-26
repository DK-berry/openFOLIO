import { maxYear } from "@/shared/backfill-range";
import { mockDeepSeekRouting, mockStewardHistory } from "../fixtures/steward-history";
import { expect, test, type Page } from "@playwright/test";

const NOW = "2026-12-16T04:00:00.000Z";
const TODAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());
const YESTERDAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date(Date.now() - 86_400_000));

async function assertZeroKbdAndNoOverflow(page: Page, label: string) {
  await expect(page.locator("kbd"), `${label}: zero kbd elements`).toHaveCount(
    0,
  );
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(
    overflow,
    `${label}: horizontal overflow should be <= 2px (got ${overflow}px)`,
  ).toBeLessThanOrEqual(2);
}

test("V5.0 Editorial UX: Structured Abstract, Library 8-Direction Pills, Archival Newsroom, Multi-Model Assistant, PDF Connector & Coverage Audit", async ({
  page,
  request,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  // Create isolated test venue, 2 directions, and 1 radar item — clean ALL up in finally
  let createdVenueId = "";
  const createdDirectionIds: string[] = [];
  const createdRadarIds: string[] = [];

  try {
    const venueCreate = await request.post("/api/venues", {
      data: {
        abbr: "V5-CLIM",
        fullName: "AI for Climate Simulation (V5 E2E)",
        kind: "conference",
        rankSystem: "other",
        rankValue: "领域顶会",
        connectorType: "openalex",
        enabled: true,
      },
    });
    expect(venueCreate.ok()).toBe(true);
    const firstVenue = (await venueCreate.json()) as {
      id: string;
      abbr: string;
    };
    createdVenueId = firstVenue.id;

    const dirACreate = await request.post("/api/directions", {
      data: {
        name: "生成模型质量评测",
        slug: `v5-dir-a-${Date.now()}`,
        color: "#0071e3",
        keywords: ["index compression", "neural retrieval"],
        exclude: [],
        rubricPrompt: "优先考察索引压缩与召回率之间的关系。",
      },
    });
    expect(dirACreate.ok()).toBe(true);
    const dirA = (await dirACreate.json()) as { id: string; name: string };
    createdDirectionIds.push(dirA.id);

    const dirBCreate = await request.post("/api/directions", {
      data: {
        name: "人机协作任务编排",
        slug: `v5-dir-b-${Date.now()}`,
        color: "#15803d",
        keywords: ["field study orchestration", "analyst-in-the-loop"],
        exclude: [],
        rubricPrompt: "核心关注：人机协作与专家在环任务编排。",
      },
    });
    expect(dirBCreate.ok()).toBe(true);
    const dirB = (await dirBCreate.json()) as { id: string; name: string };
    createdDirectionIds.push(dirB.id);

    const structuredAbstract =
      "ABSTRACT: Background: AI -Supported retrieval systems with \\platformname{} often confound index compression &\\& ranking quality by 18\\%. Objectives: This field study evaluates cross-domain recall. Methods: We conduct a randomized field study with N = 496 participants across four datasets. Results: Our retrieval model achieves AUC = 0.91 and improves cross-domain recall by 24.6\\% (p < 0.001). Conclusion: Comparing storage and recall at fixed latency improves retrieval evaluation.";

    const radarCreate = await request.post("/api/radar", {
      data: {
        uniqueKey: `title:v5-e2e-editorial-${Date.now()}`,
        title:
          "Comparing Recall and Storage Costs in AI-Supported Search Sessions",
        authors: ["Mei Lin", "Alex Example"],
        abstract: structuredAbstract,
        publishedAt: "2026-05-12",
        venueId: firstVenue.id,
        venueFullName: "AI for Climate Simulation",
        venueTier: "领域顶会",
        aiScore: 95,
        aiTldr:
          "提出面向文档检索任务的 压缩索引与召回率评估框架。",
        aiTransferNote:
          "可直接迁移至你的质量评估评测实验设计，提供索引压缩后的跨域召回对照指标。",
        matchedDirectionIds: [dirA.id],
        externalUrl: "https://example.org/v5-editorial-paper",
      },
    });
    expect(radarCreate.ok()).toBe(true);
    const radarPaper = (await radarCreate.json()) as {
      id: string;
      title: string;
    };
    createdRadarIds.push(radarPaper.id);

    // Stateful mock for /api/papers & PATCH /api/papers/:id so we never pollute shared DB papers table
    const mockPapersState = [
      {
        id: "v5-lib-paper-1",
        uniqueKey: "title:v5-e2e-lib-1",
        title:
          "Retrieval Quality Modeling for Code Search",
        authors: ["Wei Zhang", "Lan Chen"],
        abstract:
          "Purpose: Evaluate recall in code search. Findings: Recall improves by 18.4% with query expansion.",
        publishedAt: "2026-03-10",
        doi: null,
        arxivId: null,
        externalUrl: "https://example.org/v5-library-paper",
        oaPdfUrl: null,
        citationCount: 22,
        radarItemId: null,
        directionIds: [dirA.id],
        pdfStatus: "none",
        pdfPath: null,
        parsedMdPath: null,
        readStatus: "unread",
        readProgress: 0,
        briefMd: null,
        transferMd: null,
        metadata: {
          venueId: firstVenue.id,
          aiTldr: "在代码检索任务中验证查询扩展对召回率的提升。",
        },
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "v5-lib-paper-2",
        uniqueKey: "title:v5-e2e-lib-2",
        title:
          "Multimodal Laboratory Orchestration with Analyst-in-the-Loop Agents",
        authors: ["S. Patel"],
        abstract: "Study of field study orchestration agents.",
        publishedAt: "2025-11-02",
        doi: null,
        arxivId: null,
        externalUrl: "https://example.org/v5-library-paper-2",
        oaPdfUrl: null,
        citationCount: 11,
        radarItemId: null,
        directionIds: [] as string[],
        pdfStatus: "none",
        pdfPath: null,
        parsedMdPath: null,
        readStatus: "unread",
        readProgress: 0,
        briefMd: null,
        transferMd: null,
        metadata: { venueId: firstVenue.id },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    await page.route(
      (url) => url.pathname.startsWith("/api/papers"),
      async (route) => {
        const reqUrl = new URL(route.request().url());
        if (
          reqUrl.pathname === "/api/papers/count" &&
          route.request().method() === "GET"
        ) {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ total: mockPapersState.length }),
          });
          return;
        }
        if (
          reqUrl.pathname === "/api/papers" &&
          route.request().method() === "GET"
        ) {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(mockPapersState),
          });
          return;
        }
        const patchMatch = reqUrl.pathname.match(/^\/api\/papers\/([^/]+)$/);
        if (patchMatch && route.request().method() === "PATCH") {
          const targetId = patchMatch[1]!;
          const body = route.request().postDataJSON() as {
            directionIds?: string[];
            readStatus?: string;
          };
          const found = mockPapersState.find((p) => p.id === targetId);
          if (found) {
            if (Array.isArray(body.directionIds)) {
              found.directionIds = body.directionIds;
            }
            if (typeof body.readStatus === "string") {
              found.readStatus = body.readStatus;
            }
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(found),
            });
            return;
          }
        }
        await route.fallback();
      },
    );

    // Mock parallel Worker V5-2A endpoints cleanly so 2B passes 100% independently
    await page.route("**/api/radar/*/translate", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          translationZh:
            "背景：检索评测经常忽略索引大小对召回表现的影响。\n方法：我们在四个语料库中对 N = 496 名受试者开展了随机田野实验。\n结果：所提检索模型取得 AUC = 0.91，并将跨域召回率提升 24.6%（p < 0.001）。",
          cached: false,
          mode: "llm",
        }),
      });
    });

    let newsScheduleState = {
      enabled: true,
      slots: ["06:00", "12:00", "15:00", "18:00", "21:00"],
      timezone: "Asia/Shanghai",
      lastSlotRunAt: NOW,
      nextSlotAt: NOW,
    };
    let newsPrefsState = {
      topCategories: [
        {
          category: "跨学科研究",
          weight: 4.5,
          clicks: 4,
          likes: 2,
          dismisses: 0,
        },
        {
          category: "学术圈热议",
          weight: 2.8,
          clicks: 2,
          likes: 1,
          dismisses: 0,
        },
      ],
      topKeywords: [
        { keyword: "CLIM", weight: 3.4 },
        { keyword: "质量评估", weight: 2.6 },
        { keyword: "推理模型", weight: 1.9 },
      ],
      totalInteractions: 6,
    };
    const recordedNewsInteractions: Array<{ id: string; action: string }> = [];

    await page.route("**/api/news/serendipity**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(null),
      });
    });

    await page.route("**/api/news/dates", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          { day: TODAY, count: 3 },
          { day: YESTERDAY, count: 2 },
          { day: "2026-12-10", count: 4 },
        ]),
      });
    });

    await page.route("**/api/news/schedule", async (route) => {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON() as {
          enabled?: boolean;
          slots?: string[];
        };
        newsScheduleState = {
          ...newsScheduleState,
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          ...(body.slots ? { slots: body.slots } : {}),
        };
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(newsScheduleState),
      });
    });

    await page.route("**/api/news/preferences", async (route) => {
      if (route.request().method() === "DELETE") {
        newsPrefsState = {
          topCategories: [],
          topKeywords: [],
          totalInteractions: 0,
        };
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(newsPrefsState),
      });
    });

    await page.route("**/api/news/*/interact", async (route) => {
      const url = route.request().url();
      const idMatch = url.match(/\/api\/news\/([^/]+)\/interact/);
      const body = route.request().postDataJSON() as { action: string };
      recordedNewsInteractions.push({
        id: idMatch?.[1] ?? "unknown",
        action: body.action,
      });
      newsPrefsState = {
        ...newsPrefsState,
        totalInteractions: newsPrefsState.totalInteractions + 1,
      };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, profile: newsPrefsState }),
      });
    });

    await page.route("**/api/news**", async (route) => {
      const reqUrl = new URL(route.request().url());
      if (
        reqUrl.pathname !== "/api/news" &&
        reqUrl.pathname !== "/api/news/refresh"
      ) {
        await route.fallback();
        return;
      }
      const dayParam = reqUrl.searchParams.get("day");
      if (dayParam === YESTERDAY) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            day: YESTERDAY,
            items: [
              {
                id: "news-yday-1",
                day: YESTERDAY,
                category: "学术圈热议",
                firstSeenAt: NOW,
                batchSlot: "06:00",
                isNew: false,
                userAction: null,
                personalizedReason: null,
                headlineZh:
                  "昨日归档：CLIM 2026 公布最佳论文提名与实证复现倡议",
                summaryZh:
                  "组委会强调长期性能评估与开源评测脚本的重要性。",
                sourceName: "CLIM Newsletter",
                sourceUrl: "https://example.org/news-yday-1",
                publishedAt: YESTERDAY,
                rank: 1,
                createdAt: NOW,
              },
            ],
            sourcesChecked: ["CLIM Newsletter"],
            failedSources: [],
            generatedAt: NOW,
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          day: TODAY,
          items: [
            {
              id: "news-today-1",
              day: TODAY,
              category: "跨学科研究",
              firstSeenAt: NOW,
              batchSlot: "12:00",
              isNew: true,
              userAction: null,
              personalizedReason: "符合你的阅读偏好",
              headlineZh:
                "OpenAI 与高校联合发布 跨域检索质量评测基准",
              summaryZh:
                "覆盖数学、编程与检索任务，重点区分同域与跨域检索的不同表现。",
              sourceName: "Nature News",
              sourceUrl: "https://example.org/news-today-1",
              publishedAt: TODAY,
              rank: 1,
              createdAt: NOW,
            },
            {
              id: "news-today-2",
              day: TODAY,
              category: "模型与架构",
              firstSeenAt: NOW,
              batchSlot: "06:00",
              isNew: false,
              userAction: null,
              personalizedReason: null,
              headlineZh: "DeepSeek 发布新一代长上下文学术推理模型更新",
              summaryZh:
                "在多文档引文溯源与实验设计批判基准上显著降低幻觉率。",
              sourceName: "机器之心",
              sourceUrl: "https://example.org/news-today-2",
              publishedAt: TODAY,
              rank: 2,
              createdAt: NOW,
            },
          ],
          sourcesChecked: ["Nature News", "机器之心"],
          failedSources: [],
          generatedAt: NOW,
        }),
      });
    });

    const stewardCapture: { body: Record<string, unknown> | null } = {
      body: null,
    };
    const recordTurn = await mockStewardHistory(page);
    await page.route("**/api/steward/chat", async (route) => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        stewardCapture.body = body;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: recordTurn({
            userMessage: {
              id: "u-v5-1",
              conversationId: "local",
              role: "user",
              content: String(body.message ?? ""),
              toolName: null,
              toolInput: null,
              toolResult: null,
              createdAt: NOW,
            },
            toolCalls: [],
            assistantMessage: {
              id: "a-v5-1",
              conversationId: "local",
              role: "assistant",
              content:
                "已完成精读库对比与覆盖率核查：\n- **核心共识**：你当前收藏的论文均聚焦 **跨域检索与索引质量评估**。\n- **研究建议**：补充索引更新后的长期稳定性评测。",
              toolName: null,
              toolInput: null,
              toolResult: null,
              createdAt: NOW,
            },
            mutated: false,
            modelInfo: {
              provider: (body.provider as string) || "deepseek",
              model: "deepseek-chat",
              label: "DeepSeek",
              mode: "llm",
            },
            toolActivities: [
              {
                tool: "search_library_papers",
                labelZh: "检索精读库",
                ok: true,
                summary: "2 篇",
              },
              {
                tool: "check_venue_coverage",
                labelZh: "检查 83 刊覆盖率",
                ok: true,
                summary: "已覆盖 12 刊",
              },
            ],
          }),
        });
        return;
      }
      await route.fallback();
    });

    await mockDeepSeekRouting(page);
    let activeChatOverride: {
      provider: string;
      model: string;
      label: string;
    } | null = null;
    await page.route("**/api/models", async (route) => {
      const method = route.request().method();
      if (method === "GET") {
        const real = await route.fetch();
        const json = (await real.json()) as {
          activeChat: { provider: string; model: string; label: string };
          activeReader: { provider: string; model: string; label: string };
          providers: Array<Record<string, unknown>>;
        };
        const providers = json.providers.map((p) =>
          p.id === "deepseek"
            ? {
                ...p,
                hasKey: true,
                configured: true,
                maskedKey: p.maskedKey ?? "test-...e2e",
                source: p.source === "none" ? "env" : p.source,
              }
            : p,
        );
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ...json,
            activeChat: activeChatOverride ?? json.activeChat,
            providers,
          }),
        });
        return;
      }
      if (method === "PUT") {
        const body = route.request().postDataJSON() as {
          activeChatProvider?: string;
          activeChatModel?: string;
        };
        if (body.activeChatProvider && body.activeChatModel) {
          activeChatOverride = {
            provider: body.activeChatProvider,
            model: body.activeChatModel,
            label:
              body.activeChatModel === "deepseek-reasoner"
                ? "DeepSeek R1"
                : "DeepSeek",
          };
        }
        const real = await request.get("/api/models");
        const json = (await real.json()) as {
          activeChat: { provider: string; model: string; label: string };
          activeReader: { provider: string; model: string; label: string };
          providers: Array<Record<string, unknown>>;
        };
        const providers = json.providers.map((p) =>
          p.id === "deepseek"
            ? {
                ...p,
                hasKey: true,
                configured: true,
                maskedKey: p.maskedKey ?? "test-...e2e",
                source: p.source === "none" ? "env" : p.source,
              }
            : p,
        );
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ...json,
            activeChat: activeChatOverride ?? json.activeChat,
            providers,
          }),
        });
        return;
      }
      await route.fallback();
    });

    // =========================================================================
    // GATE 1: Editorial Abstract in Swipe Card & List Detail Panel (1440x900)
    // =========================================================================
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/triage");

    const editorialCard = page
      .locator(
        `[data-paper-id="${radarPaper.id}"] [data-editorial-abstract="true"]`,
      )
      .first();
    await expect(editorialCard).toBeVisible();
    await expect(editorialCard).toHaveAttribute(
      "data-abstract-kind",
      "structured",
    );
    await expect(editorialCard).not.toContainText("ABSTRACT:");
    await expect(editorialCard).not.toContainText("\\platformname");
    await expect(editorialCard).not.toContainText("\\%");
    await expect(editorialCard).toContainText("AI-Supported");
    await expect(editorialCard).toContainText("18%");
    await expect(
      editorialCard.locator('[data-abstract-section-label="BACKGROUND"]'),
    ).toBeVisible();
    await expect(
      editorialCard.locator('[data-abstract-section-label="OBJECTIVES"]'),
    ).toBeVisible();
    await expect(
      editorialCard.locator('[data-abstract-section-label="METHODS"]'),
    ).toBeVisible();

    // Clicking 中英对照 directly on a COLLAPSED abstract must immediately reveal the visible translation box!
    await editorialCard.locator('[data-bilingual-toggle="true"]').click();
    await expect(
      editorialCard.locator('[data-bilingual-toggle="true"]'),
    ).toHaveAttribute("aria-pressed", "true");
    const translationBox = editorialCard.locator(
      '[data-abstract-translation="true"]',
    );
    await expect(translationBox).toBeVisible();
    await expect(translationBox).toContainText("N = 496");
    await expect(
      editorialCard.locator('[data-abstract-section-label="RESULTS"]'),
    ).toBeVisible();
    await expect(
      editorialCard.locator('[data-abstract-section-label="CONCLUSION"]'),
    ).toBeVisible();
    await expect(
      editorialCard.locator('[data-quant-signal="true"]').first(),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("v5-01-editorial-abstract-swipe.png"),
      animations: "disabled",
    });

    await page.getByRole("button", { name: "列表" }).click();
    await page
      .getByRole("button", { name: new RegExp(radarPaper.title) })
      .click();
    const detailAbstract = page.locator(
      'article[aria-label="论文详情"] [data-editorial-abstract="true"]',
    );
    await expect(detailAbstract).toBeVisible();
    await expect(
      detailAbstract.locator('[data-abstract-section-label="BACKGROUND"]'),
    ).toBeVisible();
    await assertZeroKbdAndNoOverflow(page, "triage-1440");

    // =========================================================================
    // GATE 2: /library Direction Filter & 1-Click Direction Tagger
    // =========================================================================
    await page.goto("/library");
    await expect(page.locator('[data-direction-pill-bar="true"]')).toHaveCount(
      0,
    );
    const dirSelect = page.getByRole("combobox", { name: "按类别筛选" });
    await expect(dirSelect).toBeVisible();
    await dirSelect.selectOption(dirA.id);
    await expect(
      page.locator('[data-library-row="v5-lib-paper-1"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-library-row="v5-lib-paper-2"]'),
    ).toHaveCount(0);

    await dirSelect.selectOption("");
    await expect(
      page.locator('[data-library-row="v5-lib-paper-2"]'),
    ).toBeVisible();
    await page.getByRole("button", { name: "卡片视图" }).click();
    await expect(
      page.locator('[data-library-card="v5-lib-paper-2"]'),
    ).toBeVisible();
    await page.locator('[data-tag-direction-btn="v5-lib-paper-2"]').click();
    const tagPopover = page.locator(
      '[data-tag-direction-popover="v5-lib-paper-2"]',
    );
    await expect(tagPopover).toBeVisible();
    await tagPopover.locator(`[data-tag-option="${dirB.id}"]`).click();
    await expect(
      page.locator('[data-assigned-directions="v5-lib-paper-2"]'),
    ).toContainText(dirB.name);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "列表视图" }).click();
    await page.screenshot({
      path: testInfo.outputPath("v5-02-library-directions.png"),
      animations: "disabled",
    });
    await assertZeroKbdAndNoOverflow(page, "library-1440");

    // =========================================================================
    // GATE 3: /pulse Archival Personalized Newsroom
    // =========================================================================
    await page.goto("/pulse");
    await expect(page.locator('[data-news-archive-bar="true"]')).toBeVisible();
    await expect(page.locator('[data-date-display="true"]')).toHaveText(
      /^\d{4}-\d{2}-\d{2}$/,
    );
    await expect(page.locator('[data-news-schedule-pill="true"]')).toContainText(
      "06:00 · 12:00 · 15:00 · 18:00 · 21:00",
    );
    await expect(page.locator('[data-news-new-badge="true"]')).toBeVisible();
    await expect(
      page.locator('[data-personalized-reason="true"]'),
    ).toContainText("符合你的阅读偏好");

    await page.locator('[data-news-schedule-pill="true"]').click();
    await expect(
      page.locator('[data-news-schedule-popover="true"]'),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await page.locator('[data-news-like="news-today-1"]').click();
    await expect(
      page.locator('[data-news-like="news-today-1"]'),
    ).toHaveAttribute("aria-pressed", "true");

    await page.locator('[data-news-dismiss="news-today-2"]').click();
    await expect(
      page.locator('[data-news-id="news-today-2"]'),
    ).toHaveAttribute("data-dismissed", "true");
    await expect(page.getByText("以后少推此类热点")).toBeVisible();
    expect(
      recordedNewsInteractions.some(
        (e) => e.id === "news-today-1" && e.action === "like",
      ),
    ).toBe(true);
    expect(
      recordedNewsInteractions.some(
        (e) => e.id === "news-today-2" && e.action === "dismiss",
      ),
    ).toBe(true);

    await page.locator('[data-news-prefs-btn="true"]').click();
    const prefsPopover = page.locator('[data-news-prefs-popover="true"]');
    await expect(prefsPopover).toBeVisible();
    await expect(prefsPopover).toContainText("跨学科研究");
    await expect(prefsPopover).toContainText("CLIM");
    await page.screenshot({
      path: testInfo.outputPath("v5-03-pulse-newsroom.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");

    await page.locator(`[data-archive-day="${YESTERDAY}"]`).click();
    await expect(page.locator('[data-news-list="true"]')).toContainText(
      "昨日归档：CLIM 2026",
    );
    await assertZeroKbdAndNoOverflow(page, "pulse-1440");

    // =========================================================================
    // GATE 4: Supercharged Multi-Model Folio 助手
    // =========================================================================
    await page.getByRole("button", { name: "助手" }).click();
    const modelBtn = page.locator('[data-steward-model-btn="true"]');
    await expect(modelBtn).toBeVisible();
    await expect(
      page.getByRole("button", { name: "总结今日最值得关注的 3 条动态" }),
    ).toBeVisible();

    await modelBtn.click();
    const modelMenu = page.locator('[data-steward-model-menu="true"]');
    await expect(modelMenu).toBeVisible();
    await expect(modelMenu).toContainText("DeepSeek");
    await expect(modelMenu).toContainText("OpenAI");
    await expect(modelMenu).toContainText("Gemini");
    await modelMenu
      .locator('[data-model-option="deepseek:deepseek-reasoner"]')
      .click();
    await expect(modelBtn).toContainText("DeepSeek Reasoner");

    await page
      .getByRole("textbox", { name: "发消息给助手" })
      .fill("对比我收藏的论文局限性");
    await page.getByRole("button", { name: "发送消息" }).click();
    await expect(page.getByRole("group", { name: "工具执行记录" })).toContainText(
      "检索精读库",
    );
    await expect(page.getByRole("group", { name: "工具执行记录" })).toContainText(
      "检查 83 刊覆盖率",
    );
    await expect(
      page.locator('[data-assistant-model-label="true"]'),
    ).toContainText("DeepSeek Chat");
    // Verify real Markdown <strong> rendering and zero raw ** asterisks in assistant stream
    const stewardStream = page.locator('[aria-label="助手对话"]');
    await expect(
      stewardStream.locator("strong", { hasText: "核心共识" }),
    ).toBeVisible();
    await expect(stewardStream).not.toContainText("**核心共识**");
    expect(stewardCapture.body?.version).toBe(7);
    expect(stewardCapture.body?.channel).toBe("deepseek_api");
    expect(stewardCapture.body?.model).toBe("deepseek-reasoner");
    await page.screenshot({
      path: testInfo.outputPath("v5-04-steward-multimodel.png"),
      animations: "disabled",
    });
    await page.getByRole("button", { name: "关闭助手" }).click();

    // =========================================================================
    // GATE 5: /settings AI Multi-Model Config + PDF Connector
    // =========================================================================
    await page.goto("/settings?tab=models");
    await expect(
      page.locator('[data-settings-anchor-tabs="true"]'),
    ).toBeVisible();
    await expect(page.locator('[data-settings-models="true"]')).toBeVisible();
    await expect(
      page.locator('[data-model-provider-card="deepseek"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-model-provider-card="openai"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-model-provider-card="gemini"]'),
    ).toBeVisible();

    const provider = page.locator('[data-model-provider-card="deepseek"] button[aria-expanded]');
    if (await provider.getAttribute("aria-expanded") === "false") await provider.click();
    await page.locator('[data-test-model-btn="deepseek"]').click();
    await expect(
      page.locator('[data-model-provider-card="deepseek"] [role="status"]'),
    ).toBeVisible();

    await page.locator('[data-settings-tab="publishers"]').click();
    const pubSection = page.locator('#publishers');
    await expect(pubSection).toBeVisible();
    await expect(pubSection.getByRole("heading", { name: "PDF 获取与浏览器插件" })).toBeVisible();
    await expect(pubSection.getByRole("button", { name: "复制插件目录路径" })).toBeEnabled();
    await expect(pubSection.getByLabel("学校图书馆入口网址")).toBeVisible();

    await page.locator('[data-settings-tab="models"]').click();
    await page
      .locator('[data-settings-models="true"]')
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath("v5-05-settings-models.png"),
      animations: "disabled",
    });
    await page.locator('[data-settings-tab="publishers"]').click();
    await page
      .locator('#publishers')
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath("v5-06-settings-pdf-connector.png"),
      animations: "disabled",
    });
    await assertZeroKbdAndNoOverflow(page, "settings-1440");

    // =========================================================================
    // GATE 6: /venues Coverage Audit Ledger & /backfill Controls
    // =========================================================================
    await page.route("**/api/venues/coverage", async (route) => {
      const response = await route.fetch();
      const report = await response.json();
      const row = report.items.find((v: { venueId: string }) => v.venueId === firstVenue.id);
      row.status = "unavailable";
      row.lastError = "2026 无独立届次 · 官方日程";
      report.summary.unavailableVenues++;
      report.summary.missingVenues--;
      await route.fulfill({ response, json: report });
    });
    await page.goto("/venues");
    await expect(
      page.locator('[data-venue-coverage-summary="true"]'),
    ).toContainText("本年度扫描 · 覆盖 0/13 · 命中 0 篇");
    await expect(
      page.locator('[data-venue-coverage-filters="true"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-coverage-filter="failed"]'),
    ).toBeVisible();
    await expect(
      page.locator(`[data-venue-coverage="${firstVenue.id}"]`),
    ).toBeVisible();
    await page.locator('[data-coverage-filter="unavailable"]').click();
    const badge = page.locator(`[data-venue-coverage="${firstVenue.id}"]`);
    await expect(badge).toHaveText("2026 无独立届次");
    await expect(badge).toHaveAttribute("data-coverage-tone", "neutral");
    await page.locator('[data-coverage-filter="complete"]').click();
    await expect(badge).toHaveCount(0);
    await page.locator('[data-coverage-filter="all"]').click();
    await page.screenshot({
      path: testInfo.outputPath("v5-07-venues-coverage.png"),
      animations: "disabled",
    });
    await assertZeroKbdAndNoOverflow(page, "venues-1440");

    await page.goto("/backfill");
    const backfillSwitcher = page.locator('[data-backfill-mode-toggle="true"]');
    await expect(backfillSwitcher).toContainText("刷流");
    await expect(backfillSwitcher).toContainText("列表");
    await expect(backfillSwitcher).toContainText("演进图谱");
    await page.locator("summary").filter({ hasText: "补档管理" }).click();
    await expect(
      page.locator('[data-exhaustive-backfill-btn="true"]'),
    ).toContainText(`当年全刊补档 (${maxYear()})`);
    await expect(page.locator('[data-deep-backfill-btn="true"]')).toContainText(
      `2000–${maxYear()} 全量补档`,
    );
    await expect(page.locator('[data-recalibrate-btn="true"]')).toContainText(
      "重校相关性",
    );
    await page.locator('[data-recalibrate-btn="true"]').click();
    await expect(page.getByText(/已重校：高相关论文从/)).toBeVisible();
    await assertZeroKbdAndNoOverflow(page, "backfill-1440");

    // =========================================================================
    // GATE 7: Responsive & Zero-kbd Check across 1280x800 and 390x844
    // =========================================================================
    for (const vp of [
      { name: "1280x800", width: 1280, height: 800 },
      { name: "390x844", width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const routePath of [
        "/triage",
        "/library",
        "/pulse",
        "/venues",
        "/backfill",
        "/settings",
      ]) {
        await page.goto(routePath);
        await expect(page.locator("main")).toBeVisible();
        await assertZeroKbdAndNoOverflow(page, `${routePath}-${vp.name}`);
      }
      if (vp.name === "390x844") {
        await page.goto("/pulse");
        await page.screenshot({
          path: testInfo.outputPath("v5-08-mobile-pulse-390.png"),
          animations: "disabled",
        });
      }
    }
  } finally {
    for (const rId of createdRadarIds) {
      await request
        .post(`/api/radar/${rId}/triage`, { data: { action: "dismiss" } })
        .catch(() => {});
    }
    for (const dId of createdDirectionIds) {
      await request.delete(`/api/directions/${dId}`).catch(() => {});
    }
    if (createdVenueId) {
      await request.delete(`/api/venues/${createdVenueId}`).catch(() => {});
    }
    await request.delete("/api/steward/chat").catch(() => {});
  }

  expect(errors, `Console/page errors: ${errors.join("; ")}`).toEqual([]);
});
