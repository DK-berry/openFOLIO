import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const SCREENSHOT_DIR = process.env.HIG_AUDIT_SCREENSHOT_DIR || "";
if (SCREENSHOT_DIR) mkdirSync(SCREENSHOT_DIR, { recursive: true });

const MOCK_AGY_MODELS = [
  "gemini-4-neon-low",
  "gemini-4-neon-medium",
  "gemini-4-neon-high",
  "gemini-4-carbon-medium",
  "gemini-4-helium-medium",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  ...Array.from({ length: 16 }, (_, i) => `antigravity-model-${i + 8}`),
];

const MOCK_DESKTOP_STATE = {
  desktop: true,
  app: { version: "0.7.0", build: "fixture" },
  selection: { mode: "agy", model: "gemini-4-neon-low", effort: "low" },
  accounts: [
    {
      id: "agy",
      installed: true,
      version: "1.6.4",
      authorized: true,
      modelCount: MOCK_AGY_MODELS.length,
      models: MOCK_AGY_MODELS,
    },
    {
      id: "codex",
      installed: true,
      version: "0.180.0",
      authorized: true,
      modelCount: null,
    },
    {
      id: "gemini",
      installed: false,
      version: null,
      authorized: false,
      modelCount: null,
    },
    {
      id: "claude",
      installed: false,
      version: null,
      authorized: false,
      modelCount: null,
    },
  ],
  proxy: {
    system: "http://127.0.0.1:18080",
    effective: "http://127.0.0.1:18080",
    override: "",
  },
};

function build25Venues() {
  const verifiedCore = [
    {
      abbr: "JCMX",
      title:
        "Open Research Series 11",
      kind: "journal" as const,
      issn: "0000-0000",
      sourceId: "S900010011",
      verified: true,
      evidence: "OpenAlex",
    },
    {
      abbr: "JDS-X",
      title: "Open Research Series 12",
      kind: "journal" as const,
      issn: "0003-486X",
      sourceId: "S9000000012",
      verified: true,
      evidence: "OpenAlex",
    },
    {
      abbr: "M&D",
      title: "Open Research Series 8",
      kind: "journal" as const,
      issn: "0360-0300",
      sourceId: "S900010008",
      verified: true,
      evidence: "OpenAlex",
    },
    {
      abbr: "AAAI",
      title: "Proceedings of the AAAI Conference on Artificial Intelligence",
      kind: "conference" as const,
      issn: "2159-5399",
      sourceId: "S4210191458",
      verified: true,
      evidence: "OpenAlex",
    },
  ];
  const extraVerified = Array.from({ length: 18 }, (_, i) => ({
    abbr: `OBS-${i + 1}`,
    title: `Journal of Earth Observation Vol ${i + 1}`,
    kind: i % 3 === 0 ? ("conference" as const) : ("journal" as const),
    issn: `10${String(10 + i).padStart(2, "0")}-42${String(10 + i).padStart(2, "0")}`,
    sourceId: `S900000${i + 1}`,
    verified: true,
    evidence: i % 2 === 0 ? "OpenAlex" : "内置目录",
  }));
  const unverified = [
    {
      abbr: "NicheEd-1",
      title: "Emerging Laboratory Analytics Review",
      kind: "journal" as const,
      verified: false,
      evidence: "待核验",
    },
    {
      abbr: "NicheEd-2",
      title: "Symposium on Generative Modeling",
      kind: "conference" as const,
      verified: false,
      evidence: "待核验",
    },
    {
      abbr: "NicheEd-3",
      title: "Last Trackable Venue Item #25",
      kind: "journal" as const,
      verified: false,
      evidence: "待核验",
    },
  ];
  return [...verifiedCore, ...extraVerified, ...unverified];
}

async function installDesktopMocks(page: Page, options?: { slowRecommend?: boolean }) {
  const desktopState = structuredClone(MOCK_DESKTOP_STATE);
  await page.route("**/api/desktop", async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(desktopState),
      });
      return;
    }
    const body = req.postDataJSON() as { action?: string; selection?: typeof desktopState.selection };
    if (body.action === "models") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          elapsedMs: 320,
          models: MOCK_AGY_MODELS,
        }),
      });
      return;
    }
    if (body.action === "test") {
      await new Promise((r) => setTimeout(r, 750));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          elapsedMs: 760,
          authMs: body.selection?.mode === "codex" ? 96 : undefined,
        }),
      });
      return;
    }
    if (body.action === "save" && body.selection) {
      desktopState.selection = body.selection;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, elapsedMs: 12 }),
      });
      return;
    }
    if (body.action === "check_update") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          elapsedMs: 180,
          current: "0.7.0",
          available: false,
          message: "当前为私有预览版 v0.7.0，暂无公开正式版发布。",
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, elapsedMs: 20, code: "12345.mocktoken" }),
    });
  });

  await page.route("**/api/desktop/recommend", async (route) => {
    const rows = build25Venues();
    if (options?.slowRecommend) {
      await new Promise((r) => setTimeout(r, 700));
    }
    const frames = [
      `event: progress\ndata: ${JSON.stringify({ step: 1, elapsedMs: 40, proxy: true })}\n\n`,
      `event: progress\ndata: ${JSON.stringify({ step: 2, elapsedMs: 180, mode: "gemini-4-neon-low" })}\n\n`,
      `event: progress\ndata: ${JSON.stringify({ step: 3, elapsedMs: 450, generated: 22, checked: 10, verified: 9, total: 25, item: rows[0] })}\n\n`,
      `event: progress\ndata: ${JSON.stringify({ step: 4, elapsedMs: 1240, generated: 22, checked: 25, verified: 22, total: 25, verificationMs: 790, rows })}\n\n`,
    ].join("");
    await route.fulfill({
      status: 200,
      headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      body: frames,
    });
  });
}

async function assertZeroShortcutsAndNoOverflow(page: Page, routeLabel: string) {
  const metrics = await page.evaluate(() => {
    const kbdCount = document.querySelectorAll("kbd").length;
    const keyShortcutsAttr = document.querySelectorAll("[aria-keyshortcuts]").length;
    const text = document.body.innerText || "";
    const hasShortcutCopy = /快捷键|⌘|Ctrl\+|Alt\+/i.test(text);
    const hasLegacySubCopy = /订阅/.test(text);
    const overflowX =
      document.documentElement.scrollWidth - window.innerWidth;
    return {
      kbdCount,
      keyShortcutsAttr,
      hasShortcutCopy,
      hasLegacySubCopy,
      overflowX,
    };
  });
  expect(metrics.kbdCount, `${routeLabel}: no <kbd>`).toBe(0);
  expect(metrics.keyShortcutsAttr, `${routeLabel}: no aria-keyshortcuts`).toBe(0);
  expect(metrics.hasShortcutCopy, `${routeLabel}: no shortcut copy`).toBe(false);
  expect(metrics.hasLegacySubCopy, `${routeLabel}: use 追踪刊会 not 订阅`).toBe(
    false,
  );
  expect(
    metrics.overflowX,
    `${routeLabel}: no horizontal overflow`,
  ).toBeLessThanOrEqual(2);
}

async function capture(page: Page, name: string) {
  if (!SCREENSHOT_DIR) return;
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`) });
}

test.describe("openFOLIO 0.7.0 Desktop HIG & P0 UX Verification", () => {
  test.use({ deviceScaleFactor: 2 });

  test("Onboarding Step 1-3: dual-mode AI, live timer, 3-step SSE progress, 25-venue scroll & enabled checkboxes at 1140x780 and 820x580", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await installDesktopMocks(page, { slowRecommend: true });

    await page.setViewportSize({ width: 1140, height: 780 });
    await page.goto("/triage?onboarding=1");
    const modal = page.locator("[data-onboarding-modal]");
    await expect(modal).toBeVisible();

    // Step 1: Brand mark, slogan, topic + transparent tracking copy
    await expect(page).toHaveTitle("openFOLIO · 你的本地开源科研雷达");
    await expect(modal).toContainText("openFOLIO");
    await expect(modal).toContainText("你的本地开源科研雷达。");
    await expect(
      modal.locator('img[src="/icon.svg"]').first(),
    ).toBeVisible();
    await expect(modal).toContainText(
      "仅追踪公开发表的论文标题与摘要目录，绝不自动付费下载 PDF",
    );
    await modal.getByRole("button", { name: /气候建模/ }).click();
    await capture(page, "01-onboarding-step1-1140");
    await modal.locator("[data-onboarding-next='1']").click();

    // Step 2: Dual-mode AI, proxy banner, Antigravity + Codex first, live timer test
    await expect(modal.locator("[data-desktop-proxy-banner]")).toContainText(
      "已自动继承系统代理 127.0.0.1:18080",
    );
    const cardIds = await modal
      .locator("[data-account-card]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-account-card")));
    expect(cardIds).toEqual(["agy", "codex", "gemini", "claude"]);
    await expect(modal.locator("[data-account-card='agy']")).toContainText("v1.6.4");
    await expect(modal.locator("[data-account-card='agy']")).toContainText(
      "23 个可用模型",
    );
    await expect(modal.locator("[data-account-card='codex']")).toContainText(
      "v0.180.0",
    );

    // Click Codex card & test connectivity -> verify live multi-step timer (NOT static 测试中…)
    await modal.locator("[data-account-card='codex']").click();
    await modal.locator("[data-desktop-test-btn='account']").click();
    const liveProgress = modal.locator("[data-live-test-progress]");
    await expect(liveProgress).toBeVisible();
    await expect(liveProgress).toContainText(/正在检测本机 CLI|正在验证授权/);
    await expect(liveProgress).toContainText(/\d+\.\ds/);
    await expect(modal.locator("[data-desktop-ai-feedback]")).toContainText(
      /连通成功 · 鉴权 96 ms/,
    );
    await capture(page, "02-onboarding-step2-accounts-1140");

    // Check API / Local tab shows 4 presets + Keychain trust badge
    await modal.locator("[data-ai-mode-tab='api_local']").click();
    await expect(modal.locator("[data-keychain-badge]")).toContainText("系统钥匙串");
    const presetIds = await modal
      .locator("[data-api-preset]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-api-preset")));
    expect(presetIds).toEqual(["deepseek", "gemini", "openai", "ollama"]);
    await capture(page, "03-onboarding-step2-api-1140");

    // Switch back to Antigravity account and start Step 3
    await modal.locator("[data-ai-mode-tab='account']").click();
    await modal.locator("[data-account-card='agy']").click();
    await modal.locator("[data-onboarding-next='2']").click();

    // Step 3: Live 3-step progress card (zero gray skeleton bars)
    const progressCard = modal.locator("[data-recommend-progress]");
    await expect(progressCard).toBeVisible();
    await expect(progressCard).toContainText("第 1 步：读取网络与代理");
    await expect(progressCard).toContainText("第 2 步：大模型分析研究方向");
    await expect(progressCard).toContainText("第 3 步：并发核验刊会");
    await expect(modal.locator(".skeleton")).toHaveCount(0);
    await capture(page, "04-onboarding-step3-progress-1140");

    // Wait for all 25 venues to arrive
    await expect(modal.locator("[data-venue-candidate-row]")).toHaveCount(25);
    await expect(modal.locator("[data-venue-summary]")).toContainText(
      "找到 25 个相关刊会 · 已选中 22 个",
    );

    // All candidate checkboxes are enabled. Unverified row has soft hint & is clickable
    await expect(
      modal.locator("[data-venue-candidate-row] input[type='checkbox'][disabled]"),
    ).toHaveCount(0);
    const unverifiedRow = modal
      .locator("[data-venue-candidate-row][data-verified='false']")
      .last();
    await expect(unverifiedRow).toContainText(
      "暂未自动查到 ISSN，仍可手动开启追踪",
    );
    await unverifiedRow.scrollIntoViewIfNeeded();
    const lastCandidate = unverifiedRow.getByRole("checkbox");
    await expect(lastCandidate).not.toBeChecked();
    await lastCandidate.click();
    await expect(lastCandidate).toBeChecked();
    await expect(modal.locator("[data-venue-summary]")).toContainText(
      "找到 25 个相关刊会 · 已选中 23 个",
    );
    await capture(page, "05-onboarding-step3-list-1140");

    // Verify smooth scrolling & zero truncation at minimum 820x580 desktop viewport!
    await page.setViewportSize({ width: 820, height: 580 });
    const scrollList = modal.locator("[data-venue-scroll-list]");
    const scrollMetrics = await scrollList.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return {
        overflowY: getComputedStyle(el).overflowY,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        scrollTop: el.scrollTop,
      };
    });
    expect(scrollMetrics.overflowY).toBe("auto");
    expect(scrollMetrics.scrollHeight).toBeGreaterThan(
      scrollMetrics.clientHeight,
    );
    const lastRowBox = await unverifiedRow.boundingBox();
    const footerBox = await modal
      .locator("[data-onboarding-footer]")
      .boundingBox();
    expect(lastRowBox).not.toBeNull();
    expect(footerBox).not.toBeNull();
    expect(lastRowBox!.y + lastRowBox!.height).toBeLessThanOrEqual(
      footerBox!.y + 2,
    );
    await capture(page, "06-onboarding-step3-820x580");
    await assertZeroShortcutsAndNoOverflow(page, "onboarding-820x580");
    expect(errors).toEqual([]);
  });

  test("Full 7-route 2x HIG audit at 1140x780 and 820x580 with zero shortcuts and no 5xx", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    const serverErrors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("response", (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    // Seed sample venues/directions and a sample paper so all 7 routes render rich content
    await request.post("/api/seed");
    await request.patch("/api/profile", { data: { onboardingCompleted: true } });
    await request.post("/api/papers", {
      data: {
        title:
          "Adaptive Experimental Reasoning in Large Language Models for STEM Simulation",
        authors: ["Lin Wei", "Sarah Chen", "Alex Rivera"],
        abstract:
          "We investigate adaptive calibration strategies for LLM-based simulation systems across computational physics and environmental field studies.",
        publishedAt: "2026-03-15",
        venue: "JCMX",
        importance: 3,
      },
    });
    await installDesktopMocks(page);

    // Mock /api/news and /api/news/serendipity so /pulse renders both cards deterministically
    const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    await page.route("**/api/news**", async (route) => {
      const parsedUrl = new URL(route.request().url());
      const path = parsedUrl.pathname;
      const dayParam = parsedUrl.searchParams.get("day") || today;
      if (path.endsWith("/serendipity")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            day: dayParam,
            discipline: "认知科学 × 实验技术",
            title:
              "Multi-Scale Damping Improves Long-Term Transfer Beyond Immediate Accuracy",
            authors: ["M. Lindholm", "K. Patel"],
            venue: "Nature Human Behaviour",
            year: 2026,
            externalUrl: "https://example.org/paper/serendipity-1",
            doi: "10.1038/s41562-026-0001-x",
            abstract:
              "Controlled multi-scale damping promotes durable cross-domain transfer across complex reasoning tasks.",
            whyReadZh:
              "通过可控的多尺度阻尼机制，显著提升跨任务迁移能力，而非仅优化即时测试准确率。",
            crossDomainInsightZh:
              "对智能调度系统设计启发巨大：适度延迟反馈比即时切换调度策略更能保持系统稳定。",
            sharpTakeZh: "打破「丝滑即有效」的 AI 调度迷思。",
            savedPaperId: null,
            createdAt: new Date().toISOString(),
          }),
        });
        return;
      }
      if (path.endsWith("/dates")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([{ day: today, count: 2 }]),
        });
        return;
      }
      if (path.includes("/schedule") || path.includes("/preferences")) {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          day: dayParam,
          items: [
            {
              id: "news-1",
              day: dayParam,
              category: "学术圈热议",
              headlineZh: "AAAI 2026 气候人工智能研讨会公布最新开放评测基准",
              summaryZh:
                "覆盖多轮实验对话与错误诊断两大核心维度，支持本地可复现评测。",
              commentaryZh: "有助于统一智能实验系统的横向对照实验口径。",
              newsKind: "conference",
              conferenceTag: "AAAI",
              sourceName: "AAAI Blog",
              sourceUrl: "https://example.org/news/1",
              publishedAt: new Date().toISOString(),
              rank: 1,
              createdAt: new Date().toISOString(),
            },
            {
              id: "news-2",
              day: dayParam,
              category: "模型与架构",
              headlineZh: "新一代轻量推理模型在长文档科学摘要上实现低延迟突破",
              summaryZh:
                "在保持方法细节准确提取的前提下，将首字延迟压缩至秒级。",
              newsKind: "official",
              sourceName: "Research Wire",
              sourceUrl: "https://example.org/news/2",
              publishedAt: new Date().toISOString(),
              rank: 2,
              createdAt: new Date().toISOString(),
            },
          ],
          sourcesChecked: ["AAAI Blog", "Research Wire"],
          failedSources: [],
          generatedAt: new Date().toISOString(),
        }),
      });
    });

    const routes: Array<{ path: string; name: string }> = [
      { path: "/triage", name: "triage" },
      { path: "/backfill", name: "backfill" },
      { path: "/library", name: "library" },
      { path: "/pulse", name: "pulse" },
      { path: "/venues", name: "venues-coverage" },
      { path: "/venues?tab=deadlines", name: "venues-deadlines" },
      { path: "/insights", name: "insights" },
      { path: "/settings", name: "settings" },
    ];

    for (const vp of [
      { width: 1140, height: 780, tag: "1140" },
      { width: 820, height: 580, tag: "820" },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const route of routes) {
        await page.goto(route.path);
        await expect(page.locator("main")).toBeVisible();
        await page.waitForTimeout(300);

        if (route.name === "pulse") {
          const serendipity = page.locator("[data-serendipity-card]");
          await expect(serendipity).toBeVisible();
          const newsHeading = page.getByText("AAAI 2026 气候人工智能研讨会公布最新开放评测基准");
          await expect(newsHeading).toBeVisible();
          const sBox = await serendipity.boundingBox();
          const nBox = await newsHeading.boundingBox();
          expect(sBox).not.toBeNull();
          expect(nBox).not.toBeNull();
          // Confirm «今日破茧一文» is positioned ABOVE «学术新闻»!
          expect(sBox!.y).toBeLessThan(nBox!.y);
        }

        if (route.name === "backfill" && vp.tag === "820") {
          const selects = page.locator("main select");
          const count = await selects.count();
          for (let i = 0; i < count; i++) {
            const box = await selects.nth(i).boundingBox();
            if (box) {
              expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
            }
          }
        }

        if (route.name === "triage" && vp.tag === "1140") {
          await expect(page).toHaveTitle("openFOLIO · 你的本地开源科研雷达");
          await expect(page.locator("aside.sidebar .brand")).toHaveText(
            "openFOLIO",
          );
          expect(
            await page
              .locator('aside.sidebar img[src="/icon.svg"]')
              .first()
              .evaluate((img: HTMLImageElement) => img.naturalWidth),
          ).toBeGreaterThan(0);
          // Verify collapsed sidebar displays 22px Signal Prism mark
          await page.getByRole("button", { name: "收起导航栏" }).click();
          await expect(page.locator("img.toolbar-brand-mark")).toBeVisible();
          await page.getByRole("button", { name: "展开导航栏" }).click();
          await expect(page.locator("aside.sidebar .brand")).toBeVisible();
        }

        if (route.name === "settings") {
          await page.locator('[data-settings-tab="models"]').click();
          await page.locator("[data-connection-details] > summary").click();
          await expect(
            page.locator('[aria-label="模型接入方式"]'),
          ).toBeVisible();
          if (vp.tag === "1140") {
            await page.locator("[data-desktop-settings]").scrollIntoViewIfNeeded();
            await capture(page, `route-settings-desktop-${vp.tag}`);
          }
          await page.locator('[data-settings-tab="backup"]').click();
          await expect(page.locator("[data-check-update-btn]")).toBeVisible();
          const aboutCard = page.locator("[data-desktop-about-card]");
          await expect(aboutCard).toContainText("openFOLIO 桌面端");
          await expect(aboutCard).toContainText("你的本地开源科研雷达。");
          await expect(aboutCard.locator('img[src="/icon.svg"]')).toBeVisible();
        }

        if (route.name === "venues-coverage") {
          const recommendCard = page.locator('[data-venue-recommend="true"]');
          await expect(recommendCard).toBeVisible();
          const expandBtn = recommendCard.getByRole("button", {
            name: "展开推荐",
          });
          if (await expandBtn.isVisible().catch(() => false)) {
            await expandBtn.click();
          }
          await expect(page.locator('[aria-label="研究方向"]')).toBeVisible();
        }

        await assertZeroShortcutsAndNoOverflow(
          page,
          `${route.name}@${vp.tag}`,
        );
        await capture(page, `route-${route.name}-${vp.tag}`);
      }
    }

    expect(serverErrors).toEqual([]);
    expect(errors).toEqual([]);
  });
});
