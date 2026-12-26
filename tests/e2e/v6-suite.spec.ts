import { mockStewardHistory } from "../fixtures/steward-history";
import { expect, test, type Page } from "@playwright/test";

const NOW = "2026-12-16T06:00:00.000Z";
const TODAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());

async function assertCleanPage(page: Page, label: string) {
  await expect(page.locator("kbd"), `${label}: zero kbd`).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(
    overflow,
    `${label}: horizontal overflow <= 2px (got ${overflow}px)`,
  ).toBeLessThanOrEqual(2);
}

async function setThemeLive(page: Page, theme: "light" | "dark") {
  await page.evaluate((next) => {
    window.dispatchEvent(
      new CustomEvent("folio:set-theme", { detail: { theme: next } }),
    );
  }, theme);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

test("V6.0 Wave 2C Frontend Suite: PDF Connector, Scholars CRUD, Community/Serendipity Newsroom & Harness Executor (Light + Dark)", async ({
  page,
  request,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  await page.setViewportSize({ width: 1440, height: 900 });

  let createdScholarId = "";
  let createdVenueId = "";

  try {
    // =========================================================================
    // 1. PDF acquisition settings
    // =========================================================================
    await page.goto("/settings?tab=publishers");
    await setThemeLive(page, "light");
    const pubSection = page.locator("#publishers");
    await expect(pubSection.getByRole("heading", { name: "PDF 获取与浏览器插件" })).toBeVisible();
    await expect(pubSection.getByRole("button", { name: "复制插件目录路径" })).toBeEnabled();
    await expect(pubSection.getByRole("switch", { name: "自动监听下载目录" })).toBeVisible();

    await pubSection.scrollIntoViewIfNeeded();
    await assertCleanPage(page, "settings-light");
    await page.screenshot({
      path: testInfo.outputPath("v6-settings-light.png"),
      animations: "disabled",
    });

    await setThemeLive(page, "dark");
    await assertCleanPage(page, "settings-dark");
    await page.screenshot({
      path: testInfo.outputPath("v6-settings-dark.png"),
      animations: "disabled",
    });
    await setThemeLive(page, "light");

    // =========================================================================
    // 2. Full Scholars CRUD Flow (/scholars — live backend POST/PATCH/DELETE!)
    // =========================================================================
    await page.goto("/scholars");
    await page.getByRole("button", { name: "合作图谱", exact: true }).click();
    await expect(page.locator('[data-add-scholar-btn="true"]')).toBeVisible();

    // Open Add Scholar modal and manually create a scholar
    await page.locator('[data-add-scholar-btn="true"]').click();
    const addModal = page.locator('[data-add-scholar-modal="true"]');
    await expect(addModal).toBeVisible();
    await addModal.locator('[data-add-scholar-tab="manual"]').click();

    const uniqueScholarName = `Dr. Ada Lovelace V6`;
    await addModal.getByRole("textbox", { name: "学者姓名" }).fill(uniqueScholarName);
    await addModal
      .getByRole("textbox", { name: "所属高校或机构" })
      .fill("Example University");
    await addModal.locator('[data-category-option="other"]').click();
    await addModal
      .getByRole("textbox", { name: "研究方向与简介备注" })
      .fill("关注跨领域检索与系统评测。");
    await addModal
      .getByRole("textbox", { name: "GitHub URL" })
      .fill("https://github.com/ada-v6-research");

    const createResponsePromise = page.waitForResponse(
      (res) =>
        res.url().endsWith("/api/scholars") &&
        res.request().method() === "POST",
    );
    await addModal.locator('[data-submit-create-scholar="true"]').click();
    const createRes = await createResponsePromise;
    expect(createRes.status()).toBe(201);
    const createdJson = (await createRes.json()) as {
      scholar: { openAlexId: string };
    };
    createdScholarId = createdJson.scholar.openAlexId;
    expect(createdScholarId).toMatch(/^manual:/);

    // Switch to List View and open newly created scholar drawer
    await page.getByRole("button", { name: "学者列表", exact: true }).click();
    const createdCard = page.locator(`[data-scholar-card="${createdScholarId}"]`);
    await expect(createdCard).toBeVisible();
    await expect(createdCard).toContainText(uniqueScholarName);
    await expect(createdCard).toContainText("Example University");

    await createdCard.locator("button").first().click();
    const drawer = page.locator('[data-scholar-drawer="true"]');
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('[data-scholar-bio="true"]')).toContainText(
      "关注跨领域检索与系统评测。",
    );
    await expect(drawer.getByRole("link", { name: "GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/ada-v6-research",
    );

    // Edit scholar institution -> verify 「已校准」 badge appears
    await drawer.locator('[data-edit-scholar-btn="true"]').click();
    const editor = drawer.locator('[data-scholar-profile-editor="true"]');
    await expect(editor).toBeVisible();
    await editor
      .getByRole("textbox", { name: "编辑所属高校或机构" })
      .fill("Example Research Lab");
    await editor
      .getByRole("textbox", { name: "编辑研究简介与备注" })
      .fill("已更新研究备注：聚焦跨语言索引与表示迁移。");
    await editor.locator('[data-save-scholar-profile="true"]').click();

    await expect(editor).toHaveCount(0);
    await expect(drawer).toContainText("Example Research Lab");
    await expect(
      drawer.locator('[data-scholar-verified-affiliation="true"]'),
    ).toContainText("已校准");
    await expect(drawer.locator('[data-scholar-bio="true"]')).toContainText(
      "已更新研究备注：聚焦跨语言索引与表示迁移。",
    );

    await assertCleanPage(page, "scholars-light");
    await page.screenshot({
      path: testInfo.outputPath("v6-scholars-light.png"),
      animations: "disabled",
    });

    await setThemeLive(page, "dark");
    await assertCleanPage(page, "scholars-dark");
    await page.screenshot({
      path: testInfo.outputPath("v6-scholars-dark.png"),
      animations: "disabled",
    });
    await setThemeLive(page, "light");

    // Delete scholar with inline confirmation
    await drawer.locator('[data-delete-scholar-btn="true"]').click();
    const confirmBox = drawer.locator('[data-delete-scholar-confirm="true"]');
    await expect(confirmBox).toBeVisible();
    await expect(confirmBox).toContainText("此操作不可撤销");
    await confirmBox.locator('[data-confirm-delete-scholar="true"]').click();

    await expect(drawer).toHaveCount(0);
    await expect(createdCard).toHaveCount(0);
    createdScholarId = "";

    // =========================================================================
    // 3. Upgraded Newsroom UI (/pulse): Serendipity + Community + Sharp Commentary
    // =========================================================================
    let serendipityState = {
      day: TODAY,
      title:
        "How Index Compression Changes Retrieval Accuracy Across Languages",
      authors: ["Elena Rostova", "Marcus Vance", "K. Tanaka"],
      venue: "Information Retrieval",
      year: 2026,
      discipline: "信息检索与问答",
      externalUrl: "https://example.org/serendipity-index",
      doi: "10.1000/index",
      abstract: "Controlled experiments on retrieval under different compression budgets.",
      whyReadZh:
        "控制索引空间预算，比较不同压缩方法在多种语言上的检索误差。",
      crossDomainInsightZh:
        "可按语言和文档长度分层，比较相同存储预算下的召回率。",
      sharpTakeZh:
        "只看总体平均准确率，容易忽略低资源语言上的损失。",
      savedPaperId: null as string | null,
      createdAt: NOW,
    };

    await page.route("**/api/news/serendipity/save", async (route) => {
      serendipityState = { ...serendipityState, savedPaperId: "paper-ser-1" };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, savedPaperId: "paper-ser-1" }),
      });
    });

    await page.route("**/api/news/serendipity**", async (route) => {
      if (route.request().method() === "POST") {
        serendipityState = {
          ...serendipityState,
          title: "Epistemic Trust and Over-Reliance in Human-AI Decision Teams",
          discipline: "人机协作与认知卸载",
          savedPaperId: null,
        };
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(serendipityState),
      });
    });

    await page.route("**/api/news/dates", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([{ day: TODAY, count: 4 }]),
      });
    });
    await page.route("**/api/news/schedule", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          enabled: true,
          slots: ["06:00", "12:00", "18:00"],
          timezone: "Asia/Shanghai",
          lastSlotRunAt: NOW,
          nextSlotAt: NOW,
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
    await page.route("**/api/news**", async (route) => {
      const reqUrl = new URL(route.request().url());
      if (reqUrl.pathname !== "/api/news") {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          day: TODAY,
          items: [
            {
              id: "v6-news-1",
              day: TODAY,
              category: "学术圈热议",
              newsKind: "conference",
              conferenceTag: "ICML 2026 Best Paper",
              headlineZh:
                "ICML 2026 公布最佳论文名单，推理时计算缩放理论获奖",
              summaryZh:
                "组委会公布 4 篇 Best Paper，重点关注推理时计算与可验证推理边界。",
              commentaryZh:
                "与其卷更大预训练参数，今年评委明显把票投给了「把推理算力花在刀刃上」的理论工作。",
              sourceName: "ICML Official",
              sourceUrl: "https://example.org/icml-2026-best-paper",
              publishedAt: TODAY,
              rank: 1,
              createdAt: NOW,
            },
            {
              id: "v6-news-2",
              day: TODAY,
              category: "学术圈热议",
              newsKind: "community",
              conferenceTag: null,
              headlineZh:
                "Reddit r/MachineLearning 热议顶会审稿人使用大模型写评审意见",
              summaryZh:
                "多位作者贴出模板化评审意见引发社区讨论，呼吁建立审稿质量追责机制。",
              commentaryZh:
                "AI 写论文、AI 审论文的闭环一旦跑通，同行评审就真成算力空转了。",
              sourceName: "Reddit r/MachineLearning",
              sourceUrl: "https://example.org/reddit-review-debate",
              publishedAt: TODAY,
              rank: 2,
              createdAt: NOW,
            },
            {
              id: "v6-news-3",
              day: TODAY,
              category: "大厂与产业",
              newsKind: "industry",
              conferenceTag: null,
              headlineZh: "主流云厂商下调长上下文推理 API 价格 40%",
              summaryZh:
                "批处理与缓存命中计费同步降价，降低学术团队批量文献分析成本。",
              commentaryZh:
                "价格战打到最后，真正受益的是需要跑万篇论文批处理的科研小团队。",
              sourceName: "TechCrunch",
              sourceUrl: "https://example.org/api-pricing-drop",
              publishedAt: TODAY,
              rank: 3,
              createdAt: NOW,
            },
            {
              id: "v6-news-4",
              day: TODAY,
              category: "开源社区",
              newsKind: "official",
              conferenceTag: null,
              headlineZh: "OpenAlex 发布机构消歧与作者主页补全引擎 v2",
              summaryZh:
                "显著提升同名学者与多机构变更记录的准确率，并开放批量查询接口。",
              commentaryZh:
                "对所有做学者图谱和文献计量工具的团队来说，这比发一篇刷榜论文实用十倍。",
              sourceName: "OpenAlex Blog",
              sourceUrl: "https://example.org/openalex-v2",
              publishedAt: TODAY,
              rank: 4,
              createdAt: NOW,
            },
          ],
          sourcesChecked: ["ICML Official", "Reddit", "TechCrunch", "OpenAlex"],
          failedSources: [],
          generatedAt: NOW,
        }),
      });
    });

    await page.goto("/pulse");

    // Verify Daily Serendipity Magazine Card sits above Academic News
    const serCard = page.locator('[data-serendipity-card="true"]');
    await expect(serCard).toBeVisible();
    const newsMasthead = page.locator('[data-news-masthead="true"]');
    const newsList = page.locator('[data-news-list="true"]');
    await expect(newsMasthead).toBeVisible();
    await expect(newsList).toBeVisible();
    const serBox = await serCard.boundingBox();
    const mastheadBox = await newsMasthead.boundingBox();
    const listBox = await newsList.boundingBox();
    expect(serBox).not.toBeNull();
    expect(mastheadBox).not.toBeNull();
    expect(listBox).not.toBeNull();
    expect(serBox!.y).toBeLessThan(mastheadBox!.y);
    expect(serBox!.y + serBox!.height).toBeLessThanOrEqual(mastheadBox!.y);
    expect(serBox!.y).toBeLessThan(listBox!.y);
    await expect(serCard).toContainText("今日破茧一文");
    await expect(
      serCard.locator('[data-serendipity-discipline="true"]'),
    ).toHaveText("信息检索与问答");
    await expect(serCard).toContainText(
      "How Index Compression Changes Retrieval Accuracy Across Languages",
    );
    await expect(serCard).toContainText("破茧理由");
    await expect(serCard).toContainText("跨界启发");
    await expect(serCard).toContainText("锐评");

    // 1-click save Daily Serendipity
    const saveSerBtn = serCard.locator('[data-serendipity-save-btn="true"]');
    await expect(saveSerBtn).toContainText("收藏入库");
    await saveSerBtn.click();
    await expect(saveSerBtn).toContainText("已入库 ✓");
    await expect(saveSerBtn).toHaveAttribute("data-saved", "true");

    // Verify news kind badges, conferenceTag & sharp commentary strip
    await expect(
      page.locator('[data-conference-tag="true"]'),
    ).toContainText("ICML 2026 Best Paper");
    await expect(
      page.locator('[data-news-commentary="true"]').first(),
    ).toContainText("把推理算力花在刀刃上");

    // Filter by 社区热议 (community)
    await page.locator('[data-news-kind-filter="community"]').click();
    await expect(page.locator('[data-news-card="true"]')).toHaveCount(1);
    await expect(page.locator('[data-news-list="true"]')).toContainText(
      "Reddit r/MachineLearning",
    );

    // Filter by 顶会 & Best Paper (conference)
    await page.locator('[data-news-kind-filter="conference"]').click();
    await expect(page.locator('[data-news-card="true"]')).toHaveCount(1);
    await expect(page.locator('[data-news-list="true"]')).toContainText(
      "ICML 2026 Best Paper",
    );

    // Reset back to All for full Light & Dark screenshots
    await page.locator('[data-news-kind-filter="all"]').click();
    await expect(page.locator('[data-news-card="true"]')).toHaveCount(4);

    await assertCleanPage(page, "pulse-light");
    await page.screenshot({
      path: testInfo.outputPath("v6-pulse-light.png"),
      animations: "disabled",
    });

    await setThemeLive(page, "dark");
    await assertCleanPage(page, "pulse-dark");
    await page.screenshot({
      path: testInfo.outputPath("v6-pulse-dark.png"),
      animations: "disabled",
    });
    await setThemeLive(page, "light");

    // =========================================================================
    // 4. Assistant Harness Client UI Executor (Live set_theme + navigate)
    // =========================================================================
    let stewardTurn = 0;
    const recordTurn = await mockStewardHistory(page);
    await page.route("**/api/steward/chat", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ messages: [], llmConfigured: true }),
        });
        return;
      }
      if (route.request().method() === "POST") {
        stewardTurn += 1;
        const body = route.request().postDataJSON() as { message: string };
        if (stewardTurn === 1) {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: recordTurn({
              userMessage: {
                id: "u-v6-1",
                conversationId: "local",
                role: "user",
                content: body.message,
                toolName: null,
                toolInput: null,
                toolResult: null,
                createdAt: NOW,
              },
              toolCalls: [],
              assistantMessage: {
                id: "a-v6-1",
                conversationId: "local",
                role: "assistant",
                content: "已为你切换到深色模式。",
                toolName: null,
                toolInput: null,
                toolResult: null,
                createdAt: NOW,
              },
              mutated: false,
              uiActions: [{ type: "set_theme", payload: { theme: "dark" } }],
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: recordTurn({
            userMessage: {
              id: "u-v6-2",
              conversationId: "local",
              role: "user",
              content: body.message,
              toolName: null,
              toolInput: null,
              toolResult: null,
              createdAt: NOW,
            },
            toolCalls: [],
            assistantMessage: {
              id: "a-v6-2",
              conversationId: "local",
              role: "assistant",
              content: "已切换回浅色主题，并跳转到历史补档。",
              toolName: null,
              toolInput: null,
              toolResult: null,
              createdAt: NOW,
            },
            mutated: true,
            mutatedResources: ["backfill"],
            uiActions: [
              { type: "set_theme", payload: { theme: "light" } },
              { type: "navigate", payload: { path: "/backfill" } },
              {
                type: "refresh_views",
                payload: { scopes: ["backfill"] },
              },
            ],
          }),
        });
        return;
      }
      await route.fallback();
    });

    await page.getByRole("button", { name: "助手" }).click();
    await expect(
      page.getByRole("button", { name: "总结今日最值得关注的 3 条动态" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "总结今日热点与锐评" }),
    ).toBeVisible();

    // Send turn 1 -> live switch to dark theme!
    await page
      .getByRole("textbox", { name: "发消息给助手" })
      .fill("帮我切换到深色主题");
    await page.getByRole("button", { name: "发送消息" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(
      page.locator('[data-ui-action-chip="set_theme"]').first(),
    ).toContainText("已切换深色主题");

    // Listen for folio:state-mutated and send turn 2 -> live switch to light + navigate /backfill
    await page.evaluate(() => {
      window.addEventListener(
        "folio:state-mutated",
        (ev) => {
          const detail = (ev as CustomEvent<{ scopes?: string[] }>).detail;
          document.body.dataset.v6StateMutated = (detail?.scopes ?? []).join(",");
        },
        { once: true },
      );
    });
    await page
      .getByRole("textbox", { name: "发消息给助手" })
      .fill("切回浅色主题并打开历史补档");
    await page.getByRole("button", { name: "发送消息" }).click();

    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page).toHaveURL(/\/backfill$/);
    await expect(page.locator("body")).toHaveAttribute(
      "data-v6-state-mutated",
      "backfill",
    );
    await expect(
      page.locator('[data-ui-action-chip="navigate"]'),
    ).toContainText("已跳转至历史补档");
    await assertCleanPage(page, "backfill-after-harness");

    // URL query deep links (?year=&venue=) activate filters on /backfill
    const venueRes = await request.post("/api/venues", {
      data: {
        abbr: "ICML",
        fullName: "International Conference on Machine Learning",
        kind: "conference",
        rankSystem: "ccf",
        rankValue: "CCF A",
        connectorType: "openalex",
        enabled: true,
      },
    });
    expect(venueRes.ok()).toBe(true);
    const venue = (await venueRes.json()) as { id: string };
    createdVenueId = venue.id;
    await page.goto("/backfill?year=2026&venue=icml");
    await expect(page.getByLabel("起始年份")).toHaveValue("2026");
    await expect(page.getByLabel("结束年份")).toHaveValue("2026");
    await expect(page.getByLabel("按刊会筛选补档")).toHaveValue(venue.id);
  } finally {
    if (createdScholarId) {
      await request
        .delete(`/api/scholars/${encodeURIComponent(createdScholarId)}`)
        .catch(() => {});
    }
    if (createdVenueId) {
      await request
        .delete(`/api/venues/${encodeURIComponent(createdVenueId)}`)
        .catch(() => {});
    }
  }

  expect(errors, `Console/page errors: ${errors.join("; ")}`).toEqual([]);
});
