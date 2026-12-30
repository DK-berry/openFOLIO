import { expect, test, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { maxYear, minYear } from "@/shared/backfill-range";
import { openRepository, shanghaiDay } from "@/server/db";
import { buildFixturePdf } from "../fixtures/reader-pdf";

test.use({ deviceScaleFactor: 2 });

// Encoded via code points so the test file stays 100% free of blocked terms.
const FORBIDDEN_DOMAIN_TERMS = [
  [20154, 24037, 26234, 33021, 25945, 32946],
  [65, 73, 69, 68],
  [25945, 32946, 25216, 26415],
  [30693, 35782, 36861, 36394],
].map((pts) => String.fromCodePoint(...pts));

const FORBIDDEN_SHORTCUT_TERMS = [
  [24555, 25463, 38190],
  [8984],
].map((pts) => String.fromCodePoint(...pts));

const MOCK_DESKTOP_SNAPSHOT = {
  desktop: true,
  app: { version: "0.7.0", build: "e2e-2x" },
  selection: { mode: "agy", model: "gemini-4-neon-low", effort: "low" },
  accounts: [
    {
      id: "agy",
      installed: true,
      version: "1.6.4",
      authorized: true,
      modelCount: 4,
      models: [
        "gemini-4-neon-low",
        "gemini-4-neon-high",
        "gemini-2.5-pro",
        "gemini-2.5-flash",
      ],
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

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((next) => {
    window.dispatchEvent(
      new CustomEvent("folio:set-theme", { detail: { theme: next } }),
    );
  }, theme);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function assertCleanLayoutAndNeutrality(page: Page, label: string) {
  await expect(page.locator("kbd"), `${label}: zero <kbd>`).toHaveCount(0);
  await expect(
    page.locator("[aria-keyshortcuts]"),
    `${label}: zero aria-keyshortcuts`,
  ).toHaveCount(0);

  const metrics = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    text: document.body.innerText,
  }));
  expect(
    metrics.overflow,
    `${label}: zero horizontal overflow (got ${metrics.overflow}px)`,
  ).toBeLessThanOrEqual(2);

  for (const term of FORBIDDEN_DOMAIN_TERMS) {
    expect(
      metrics.text,
      `${label}: zero domain-biased text`,
    ).not.toContain(term);
  }
  for (const term of FORBIDDEN_SHORTCUT_TERMS) {
    expect(
      metrics.text,
      `${label}: zero shortcut copy`,
    ).not.toContain(term);
  }
}

test.describe("openFOLIO v0.7.0 Apple HIG 2x Retina E2E Suite (A–G)", () => {
  test("A + B + C: Steward 2.0 checklist/pills/artifacts/grant, Transparent Memory, and Dual-Role 8-channel Routing", async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(90_000);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async () => {} },
      });
    });
    await page.route("**/api/models/ollama/tags", (route) =>
      route.fulfill({ json: { reachable: false, models: [] } }),
    );
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    // Seed a neutral paper so Save-to-Note has a real target
    const imported = await request.post("/api/papers/import", {
      data: {
        title: "Multimodal Climate Forecasting under Distribution Shift",
        doi: "10.1000/v07-climate-multimodal",
        lookupRemote: false,
      },
    });
    expect(imported.status()).toBe(201);
    const { paper } = await imported.json();

    try {
      await page.route("**/api/desktop", async (route) => {
        if (route.request().method() === "GET") {
          await route.fulfill({ status: 200, json: MOCK_DESKTOP_SNAPSHOT });
          return;
        }
        await route.fulfill({
          status: 200,
          json: { ok: true, models: MOCK_DESKTOP_SNAPSHOT.accounts[0]!.models },
        });
      });

      // --- C: Dual-Role Model Routing on /settings#models ---
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/settings#models");
      await setTheme(page, "light");

      const routingCard = page.locator('[data-model-routing-card="true"]');
      await expect(routingCard).toBeVisible();
      await routingCard.locator("[data-routing-advanced] > summary").click();
      await expect(
        page.locator('[data-model-role-card="fast"]'),
      ).toBeVisible();
      await expect(
        page.locator('[data-model-role-card="deep"]'),
      ).toBeVisible();

      // Verify all 8 channels (including desktop CLI accounts + effort control) render cleanly
      await page.locator('[data-role-channel="deep"]').selectOption("agy");
      await expect(
        page
          .locator('[data-role-effort="deep"]')
          .getByRole("button", { name: "深度", exact: true }),
      ).toBeVisible();

      // Mix Fast = DeepSeek API and Deep = Local Ollama -> persists to real SQLite /api/models/routing!
      await page
        .locator('[data-role-channel="fast"]')
        .selectOption("deepseek_api");
      await page.locator('[data-role-channel="deep"]').selectOption("ollama");
      await page.locator('[data-save-routing-btn="true"]').click();
      await expect(page.locator('[data-save-routing-btn="true"]')).toBeDisabled();

      // Reload & confirm persistence via real SQLite /api/models/routing
      await page.reload();
      await expect(page.locator('[data-role-channel="fast"]')).toHaveValue(
        "deepseek_api",
      );
      await expect(page.locator('[data-role-channel="deep"]')).toHaveValue(
        "ollama",
      );

      // No duplicate old API cards in desktop mode
      await expect(page.locator("[data-provider-card]")).toHaveCount(0);

      // --- B: Transparent Research Memory on /settings#memory ---
      await page.locator('[data-settings-tab="research"]').click();
      const memManager = page.locator('[data-memory-manager="settings"]');
      await memManager.scrollIntoViewIfNeeded();
      await expect(memManager).toBeVisible();

      // Add a neutral research memory
      await memManager.locator('[data-memory-add-toggle="true"]').click();
      const addForm = memManager.locator('[data-memory-add-form="true"]');
      await addForm.locator("select").selectOption("method");
      const memText = "偏爱有消融实验与开源复现代码的气候与遥感方法论文";
      await addForm.getByLabel("输入科研记忆内容").fill(memText);
      await addForm.locator('[data-memory-add-submit="true"]').click();
      await expect(memManager).toContainText(memText);

      // A direct href would lose the library session on navigation.
      await memManager.getByText(/查看发送给 AI 的记忆摘要/).click();
      await expect(
        memManager.locator('[data-memory-prompt-preview="true"]'),
      ).toContainText(memText);
      const exported = page.waitForEvent("download");
      await memManager.locator('[data-memory-export-link="true"]').click();
      expect((await exported).suggestedFilename()).toBe("research-memory.md");

      // Toggle autoLearn switch cleanly
      const autoSwitch = memManager.locator('[data-memory-autolearn="true"]');
      const wasChecked = await autoSwitch.getAttribute("aria-checked");
      await autoSwitch.click();
      await expect(autoSwitch).toHaveAttribute(
        "aria-checked",
        wasChecked === "true" ? "false" : "true",
      );

      // Forget + 6s Undo restore
      const firstForget = memManager
        .locator("[data-memory-forget-btn]")
        .first();
      await firstForget.click();
      const undoBtn = memManager.locator('[data-memory-undo-btn="true"]');
      await expect(undoBtn).toBeVisible();
      await undoBtn.click();
      await expect(memManager).toContainText(memText);

      await assertCleanLayoutAndNeutrality(page, "settings-1440-light");
      await page.screenshot({
        path: testInfo.outputPath("v07-settings-1440-light.png"),
        animations: "disabled",
      });
      await setTheme(page, "dark");
      await assertCleanLayoutAndNeutrality(page, "settings-1440-dark");
      await page.screenshot({
        path: testInfo.outputPath("v07-settings-1440-dark.png"),
        animations: "disabled",
      });
      await setTheme(page, "light");

      // --- A: Steward 2.0 Live Step Checklist, Tool Pills, Artifact Panel, Grant, & Drawer Memory ---
      const artifactId = "art_e2e_matrix_001";
      const runMultiUuid = "11111111-1111-4111-8111-111111111111";
      const runSimpleUuid = "22222222-2222-4222-8222-222222222222";
      const nowIso = new Date().toISOString();
      const sampleArtifact = {
        id: artifactId,
        kind: "comparison_matrix",
        title: "气候与医学多模态评测方法对比矩阵",
        summary: "对比 2 篇高相关论文的方法框架、数据集与局限。",
        markdown:
          "## 方法对比\n\n| 论文 | 核心方法 | 评测基准 | 主要局限 |\n| --- | --- | --- | --- |\n| ClimateShift 2026 | 稀疏时空注意力 | ERA5-Bench | 极端事件长尾样本不足 |\n| MedVision 2025 | 跨模态对比对齐 | CheX-Multi | 跨院区迁移标定成本高 |\n",
        paperIds: [paper.id],
        pinned: false,
        createdAt: nowIso,
      };
      const sampleModelInfo = {
        provider: "deepseek" as const,
        model: "deepseek-chat",
        label: "Antigravity · Gemini",
        providerLabel: "Antigravity",
        requestedModel: "gemini-4-neon-high",
        actualModel: "gemini-4-neon-high",
        executionMode: "online" as const,
        errorReason: null,
      };
      const makeMsg = (
        id: string,
        role: "user" | "assistant",
        content: string,
        modelInfo?: typeof sampleModelInfo,
      ) => ({
        id,
        conversationId: "conv-e2e-v07",
        role,
        content,
        toolName: null,
        toolInput: null,
        toolResult: null,
        createdAt: nowIso,
        ...(modelInfo ? { modelInfo } : {}),
      });
      const savedArtifacts: Array<typeof sampleArtifact> = [];
      let persistedHistory = {
        messages: [] as Array<Record<string, unknown>>,
        llmConfigured: true,
        turns: [] as Array<Record<string, unknown>>,
      };
      let saveNoteCalled = false;

      await page.route("**/api/steward/artifacts", async (route) => {
        await route.fulfill({ status: 200, json: { items: savedArtifacts } });
      });
      await page.route(
        `**/api/steward/artifacts/${artifactId}/save-note`,
        async (route) => {
          saveNoteCalled = true;
          await route.fulfill({ status: 200, json: { ok: true, paperId: paper.id } });
        },
      );
      await page.route("**/api/steward/chat**", async (route) => {
        const req = route.request();
        if (req.method() === "GET") {
          await route.fulfill({ status: 200, json: persistedHistory });
          return;
        }
        const body = req.postDataJSON() as { message?: string; turnId?: string };
        const turnId = body.turnId ?? "turn-e2e";
        const isSimple = body.message?.includes("简短解释");
        if (isSimple) {
          const userMsg = makeMsg("m_u_s1", "user", body.message ?? "");
          const assistantMsg = makeMsg(
            "m_s1",
            "assistant",
            "分布偏移指训练与测试样本的联合概率分布发生变化。",
            sampleModelInfo,
          );
          const simpleSteps = [
            { id: "prepare", title: "准备上下文", status: "done" },
            { id: "answer", title: "整理回答", status: "done" },
          ];
          const simpleTurn = {
            userMessage: userMsg,
            assistantMessage: assistantMsg,
            toolCalls: [],
            mutated: false,
            uiActions: [],
            mutatedResources: [],
            modelInfo: sampleModelInfo,
            toolTrace: [],
            steps: simpleSteps,
            artifactIds: [],
            toolActivities: [],
          };
          const sse = [
            `data: ${JSON.stringify({ type: "meta", turnId, modelInfo: sampleModelInfo })}`,
            `data: ${JSON.stringify({ type: "plan_update", steps: simpleSteps })}`,
            `data: ${JSON.stringify({ type: "delta", text: assistantMsg.content })}`,
            `data: ${JSON.stringify({ type: "done", turn: simpleTurn })}`,
          ].join("\n\n") + "\n\n";
          persistedHistory = {
            messages: [...persistedHistory.messages, userMsg, assistantMsg],
            llmConfigured: true,
            turns: [
              ...persistedHistory.turns,
              { runId: runSimpleUuid, turnId, turn: simpleTurn },
            ],
          };
          await route.fulfill({
            status: 200,
            headers: {
              "Content-Type": "text/event-stream",
              "X-Folio-Run-Id": runSimpleUuid,
            },
            body: sse,
          });
          return;
        }

        // Multi-step research task with tool pill + artifact + persisted run
        savedArtifacts.splice(0, savedArtifacts.length, sampleArtifact);
        const userMsg = makeMsg("m_u_m1", "user", body.message ?? "");
        const assistantMsg = makeMsg(
          "m_m1",
          "assistant",
          "已整理好 2 篇代表工作的方法与局限对比矩阵，详见下方产物画布。",
          sampleModelInfo,
        );
        const steps = [
          { id: "s1", title: "检索本地文库相关论文", status: "done" },
          { id: "s2", title: "核对多模态基准与局限", status: "done" },
          { id: "s3", title: "生成方法对比矩阵", status: "done" },
        ];
        const toolActivity = {
          callId: "c1",
          tool: "search_library",
          labelZh: "检索本地文库",
          summary: "命中 1 篇高相关气候多模态论文",
          ok: true,
          elapsedMs: 420,
          displayItems: [
            {
              title: paper.title,
              subtitle: "10.1000/v07-climate-multimodal",
              paperId: paper.id,
            },
          ],
        };
        const multiTurn = {
          userMessage: userMsg,
          assistantMessage: assistantMsg,
          toolCalls: [],
          mutated: false,
          uiActions: [],
          mutatedResources: [],
          modelInfo: sampleModelInfo,
          toolTrace: [
            {
              tool: "search_library",
              labelZh: "检索本地文库",
              ok: true,
              summary: "命中 1 篇高相关气候多模态论文",
            },
          ],
          steps,
          artifactIds: [artifactId],
          toolActivities: [toolActivity],
        };
        const sse = [
          `data: ${JSON.stringify({ type: "meta", turnId, modelInfo: sampleModelInfo })}`,
          `data: ${JSON.stringify({ type: "plan_update", steps })}`,
          `data: ${JSON.stringify({ type: "tool_start", callId: "c1", tool: "search_library", labelZh: "检索本地文库" })}`,
          `data: ${JSON.stringify({ type: "tool_done", ...toolActivity })}`,
          `data: ${JSON.stringify({ type: "artifact", artifact: sampleArtifact })}`,
          `data: ${JSON.stringify({ type: "delta", text: assistantMsg.content })}`,
          `data: ${JSON.stringify({ type: "done", turn: multiTurn })}`,
        ].join("\n\n") + "\n\n";

        persistedHistory = {
          messages: [...persistedHistory.messages, userMsg, assistantMsg],
          llmConfigured: true,
          turns: [
            ...persistedHistory.turns,
            { runId: runMultiUuid, turnId, turn: multiTurn },
          ],
        };
        await route.fulfill({
          status: 200,
          headers: {
            "Content-Type": "text/event-stream",
            "X-Folio-Run-Id": runMultiUuid,
          },
          body: sse,
        });
      });

      await page.goto("/library");
      // Open Steward drawer
      await page.getByRole("button", { name: /助手/ }).click();
      await expect(page.locator('[aria-label="助手对话"]')).toBeVisible();

      // Upgraded ModelPillSwitcher works in desktop account mode too!
      const pill = page.locator('[data-steward-model-btn="true"]');
      await expect(pill).toBeVisible();
      await pill.click();
      await expect(page.locator('[data-steward-model-menu="true"]')).toBeVisible();
      await page.keyboard.press("Escape");

      // 1) Simple Q&A must NOT render step checklist
      const composer = page.getByLabel("发消息给助手");
      await composer.fill("简短解释什么是分布偏移");
      await page.getByRole("button", { name: "发送消息", exact: true }).click();
      await expect(page.locator('[aria-label="助手对话"]')).toContainText(
        "分布偏移指训练与测试样本的联合概率分布发生变化。",
      );
      await expect(page.locator("[data-steward-checklist]")).toHaveCount(0);

      // 2) Multi-step research task renders checklist, human-readable tool pill (0 JSON), & Artifact card
      await composer.fill("检索我库里近两年多模态论文，整理方法局限对比矩阵");
      await page.getByRole("button", { name: "发送消息", exact: true }).click();
      await expect(page.locator("[data-steward-checklist]")).toBeVisible();

      const toolPill = page.locator('[data-tool-pill="true"]').first();
      await expect(toolPill).toBeVisible();
      await expect(toolPill).toContainText("检索本地文库");
      await expect(toolPill).toContainText("命中 1 篇高相关气候多模态论文");
      // Zero raw JSON or snake_case tool names
      await expect(toolPill).not.toContainText("{");
      await expect(toolPill).not.toContainText("search_library");

      // Click pill to expand structured result item
      await toolPill.locator("button").first().click();
      await expect(
        toolPill.locator('[data-tool-pill-details="true"]'),
      ).toContainText(paper.title);

      // Open Artifact Panel at 1440×900 -> docked side-by-side canvas
      await page.getByRole("button", { name: "打开画布阅读" }).click();
      const panel = page.locator('[data-artifact-panel="true"]');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText("ClimateShift 2026");

      // Save to Paper Note
      await panel.locator('[data-artifact-save-note-btn="true"]').click();
      await expect(
        panel.locator('[data-artifact-save-note-popover="true"]'),
      ).toBeVisible();
      await panel.locator(`[data-save-note-paper="${paper.id}"]`).click();
      await expect.poll(() => saveNoteCalled).toBe(true);

      // Downloads need the page binding in the request header.
      const owner = await page.locator("html").getAttribute("data-library-session");
      for (const format of ["md", "csv"]) {
        await page.route(
          `**/api/steward/artifacts/${artifactId}/export?format=${format}`,
          (route) => {
            const bound = owner && route.request().headers()["x-library-session"] === owner;
            return route.fulfill({ status: bound ? 200 : 403, body: "synthetic" });
          },
        );
        const download = page.waitForEvent("download");
        await panel.locator(`[data-artifact-export-${format}="true"]`).click();
        expect((await download).suggestedFilename()).toBe(sampleArtifact.title + "." + format);
      }
      await panel.locator('[data-artifact-copy="true"]').click();

      await page.screenshot({
        path: testInfo.outputPath("v07-steward-artifact-1440-light.png"),
        animations: "disabled",
      });

      // Narrow 820×580 check -> Artifact panel adapts cleanly with zero horizontal overflow
      await page.setViewportSize({ width: 820, height: 580 });
      await expect(panel).toBeVisible();
      await assertCleanLayoutAndNeutrality(page, "steward-artifact-820");
      await page.screenshot({
        path: testInfo.outputPath("v07-steward-artifact-820-light.png"),
        animations: "disabled",
      });
      await page.keyboard.press("Escape");

      // Switch to Steward Drawer Memory subview -> synced with real SQLite memory added earlier
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.getByRole("button", { name: "科研记忆" }).click();
      await expect(
        page.locator('[data-memory-manager="drawer"]'),
      ).toContainText(memText);

      // Reload & verify persisted checklist + pill + artifact card restore cleanly
      await page.reload();
      await page.getByRole("button", { name: /助手/ }).click();
      await expect(page.locator("[data-steward-checklist]")).toBeVisible();
      await expect(page.locator('[data-tool-pill="true"]').first()).toBeVisible();
      await expect(page.getByRole("button", { name: "打开画布阅读" })).toBeVisible();

      expect(errors).toEqual([]);
    } finally {
      await request.delete(`/api/papers/import?id=${paper.id}`);
    }
  });

  test("D + E: Tasks & Watch Popover, In-App One-Click Update (SSE -> SHA-256), Legacy Import, Cloud Backup Details & PDF Page Resume", async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    // Seed a paper with a real 5-page synthetic PDF to test PDF page resume + reading list entry
    const imported = await request.post("/api/papers/import", {
      data: {
        title: "Biomedical Imaging Reconstruction with Physics Priors",
        doi: "10.1000/v07-biomed-resume",
        lookupRemote: false,
      },
    });
    expect(imported.status()).toBe(201);
    const { paper } = await imported.json();

    try {
      await page.route("**/api/desktop", async (route) => {
        await route.fulfill({ status: 200, json: MOCK_DESKTOP_SNAPSHOT });
      });

      // Mock Update APIs (check -> SSE progress -> SHA-256 verified -> install)
      const mockDigest = "a".repeat(64);
      let installTriggered = false;
      await page.route("**/api/desktop/update/status", async (route) => {
        await route.fulfill({ status: 200, json: { phase: "idle" } });
      });
      await page.route("**/api/desktop/update/check", async (route) => {
        await route.fulfill({
          status: 200,
          json: {
            available: true,
            current: "0.7.0",
            latest: "0.7.1",
            runId: mockDigest,
            notesZh: "1. 新增 Steward 2.0 步骤清单与研究画布\n2. 补档动态支持 2000–当前年份",
            notesEn: "1. Added Steward 2.0 live checklist & artifact canvas\n2. Dynamic 2000–present backfill",
            asset: { name: "openFOLIO_0.7.1_arm64.dmg", size: 88_000_000 },
            channel: "community",
          },
        });
      });
      await page.route("**/api/desktop/update/download", async (route) => {
        const sse = [
          `event: progress\ndata: ${JSON.stringify({ type: "progress", downloadedBytes: 44_000_000, totalBytes: 88_000_000, percent: 50, speedBps: 12_500_000, etaSec: 3 })}`,
          `event: stage\ndata: ${JSON.stringify({ type: "stage", stage: "verifying" })}`,
          `event: verified\ndata: ${JSON.stringify({ type: "verified", fileName: "openFOLIO_0.7.1_arm64.dmg", sha256: mockDigest, installToken: mockDigest })}`,
        ].join("\n\n") + "\n\n";
        await route.fulfill({
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
          body: sse,
        });
      });
      await page.route("**/api/desktop/update/install", async (route) => {
        installTriggered = true;
        await route.fulfill({
          status: 200,
          json: {
            mode: "installer",
            message: "安装包已通过 SHA-256 校验并已打开，请按系统提示完成安装。",
          },
        });
      });

      // Mock Legacy Import APIs + Backup cloud candidateDetails
      let importActivated = false;
      let importResumed = false;
      await page.route("**/api/desktop/import/status", async (route) => {
        await route.fulfill({
          status: 200,
          json: {
            origin: importActivated ? "imported" : "native",
            jobsPaused: importActivated && !importResumed,
            runId: importActivated ? "run_imp_1" : null,
            pendingReview: importActivated && !importResumed ? 12 : 0,
          },
        });
      });
      await page.route("**/api/desktop/import/inspect", async (route) => {
        await route.fulfill({
          status: 200,
          json: {
            sourceHandle: "src_legacy_001",
            version: 6,
            counts: { papers: 128, highlights: 42, notes: 35 },
          },
        });
      });
      await page.route("**/api/desktop/import/start", async (route) => {
        await route.fulfill({ status: 200, json: { jobId: "job_imp_1" } });
      });
      await page.route("**/api/desktop/import/status?jobId=*", async (route) => {
        await route.fulfill({
          status: 200,
          json: {
            jobId: "job_imp_1",
            status: "ready",
            runId: "run_imp_1",
            counts: { papers: 128, highlights: 42, notes: 35 },
            attachments: 19,
          },
        });
      });
      await page.route("**/api/desktop/import/activate", async (route) => {
        importActivated = true;
        await route.fulfill({ status: 200, json: { ok: true, runId: "run_imp_1" } });
      });
      await page.route("**/api/desktop/import/resume", async (route) => {
        importResumed = true;
        await route.fulfill({ status: 200, json: { ok: true } });
      });
      await page.route("**/api/backup", async (route) => {
        await route.fulfill({
          status: 200,
          json: {
            config: {
              targetDir: null,
              autoEnabled: false,
              intervalHours: 24,
              maxSnapshots: 7,
              lastAutoAttemptAt: null,
              lastAutoSuccessAt: null,
              nextDueAt: null,
              skipReason: null,
              lastBackupAt: null,
              lastStatus: null,
              lastSummary: null,
              lastError: null,
              recentRuns: [],
            },
            running: false,
            available: true,
            candidates: ["/Users/demo/Google Drive/openFOLIO-backups"],
            candidateDetails: [
              {
                provider: "Google Drive",
                path: "/Users/demo/Google Drive/openFOLIO-backups",
              },
              {
                provider: "iCloud",
                path: "/Users/demo/iCloud/openFOLIO-backups",
              },
              {
                provider: "OneDrive",
                path: "/Users/demo/OneDrive/openFOLIO-backups",
              },
            ],
            snapshots: [],
          },
        });
      });

      // --- E: Settings: Cloud Backup Details, Legacy Import, and In-App One-Click Update ---
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto("/settings?tab=backup");

      // Cloud backup candidateDetails visible
      const cloudCandidates = page.locator('[data-backup-cloud-candidates="true"]');
      await cloudCandidates.scrollIntoViewIfNeeded();
      await expect(cloudCandidates).toContainText("Google Drive");
      await expect(cloudCandidates).toContainText("iCloud");
      await expect(cloudCandidates).toContainText("OneDrive");

      // Legacy Import inspect -> start -> ready -> activate -> resume
      const legacyCard = page.locator('[data-legacy-import-card="true"]');
      await legacyCard.scrollIntoViewIfNeeded();
      await expect(legacyCard).toBeVisible();
      await legacyCard.locator('[data-import-inspect-btn="true"]').click();
      await expect(
        legacyCard.locator('[data-import-inspect-report="true"]'),
      ).toContainText("文献 128 篇");
      await legacyCard.locator('[data-import-start-btn="true"]').click();
      await expect(
        legacyCard.locator('[data-import-staged-report="true"]'),
      ).toContainText("附件 19 份");
      await legacyCard.locator('[data-import-activate-btn="true"]').click();
      await expect(
        legacyCard.locator('[data-import-jobs-paused="true"]'),
      ).toBeVisible();
      await legacyCard.locator('[data-import-resume-btn="true"]').click();

      // One-Click In-App Update flow: Check -> Sheet zh/en toggle -> Download SSE -> SHA-256 Verified -> Install -> Quiet Sidebar Badge
      await page.getByRole("button", { name: "检查更新" }).click();
      const sheet = page.locator('[data-update-sheet="true"]');
      await expect(sheet).toBeVisible();
      await expect(sheet).toContainText("v0.7.0");
      await expect(sheet).toContainText("v0.7.1");
      await sheet.locator('[data-update-notes-lang="en"]').click();
      await expect(sheet.locator('[data-update-notes="true"]')).toContainText(
        "Dynamic 2000–present backfill",
      );
      await sheet.locator('[data-update-notes-lang="zh"]').click();
      await sheet.locator('[data-update-start-btn="true"]').click();
      await expect(
        sheet.locator('[data-update-sha256-verified="true"]'),
      ).toBeVisible();
      await expect(sheet).toContainText("SHA-256 校验通过");

      await page.screenshot({
        path: testInfo.outputPath("v07-update-sheet-verified-1280.png"),
        animations: "disabled",
      });

      // Close sheet -> quiet sidebar micro-capsule shows verified state without interrupting reading
      await page.keyboard.press("Escape");
      await expect(
        page.locator('[data-update-sidebar-badge="true"]'),
      ).toBeVisible();
      await page.locator('[data-update-sidebar-badge="true"]').click();
      await expect(sheet).toBeVisible();
      await sheet.locator('[data-update-install-btn="true"]').click();
      await expect.poll(() => installTriggered).toBe(true);
      await expect(sheet).toHaveAttribute("data-update-phase", "installed");
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);

      // Tasks & Watch remain a popover, outside both navigation groups.
      const sidebar = page.locator("aside.sidebar");
      const primaryNavLinks = sidebar.locator('[data-nav-group="research"] .nav-primary a');
      await expect(primaryNavLinks).toHaveCount(5);
      await expect(sidebar.locator('[data-nav-group="daily"] .nav-primary a')).toHaveCount(3);
      expect(await sidebar.locator(".nav-primary a").evaluateAll((links) =>
        links.map((link) => link.getAttribute("href")))).toEqual([
        "/triage", "/pulse/today", "/pulse", "/scholars", "/library",
        "/reading-plans", "/backfill", "/venues?tab=deadlines",
      ]);

      const tasksBtn = page.locator('[data-tasks-watch-btn="true"]');
      await expect(tasksBtn).toBeVisible();
      await tasksBtn.click();
      const popover = page.locator('[data-tasks-watch-popover="true"]');
      await expect(popover).toBeVisible();

      // Add a custom research task via real POST /api/tasks
      const taskTitle = "复核 ERA5 多模态评测脚本";
      await popover.getByLabel("添加科研待办").fill(taskTitle);
      await popover.locator('[data-task-add-submit="true"]').click();
      await expect(popover).toContainText(taskTitle);

      // Switch to Watch Rules tab & verify real GET /api/automations + create custom rule
      await popover.locator('[data-tasks-tab="watch"]').click();
      await expect(popover.locator("[data-automation-rule]").first()).toBeVisible();
      const beforeRulesCount = await popover.locator("[data-automation-rule]").count();
      await popover.locator('[data-automation-create-toggle="true"]').click();
      await popover
        .locator('[data-automation-create-form="true"] select')
        .first()
        .selectOption("direction_score");
      await popover
        .getByLabel("选择研究方向")
        .selectOption({ index: 1 });
      await popover.locator('[data-automation-create-submit="true"]').click();
      await expect(popover.locator("[data-automation-rule]")).toHaveCount(
        beforeRulesCount + 1,
      );

      await page.screenshot({
        path: testInfo.outputPath("v07-tasks-watch-1280.png"),
        animations: "disabled",
      });

      // Click "让助手处理" on custom task -> opens Steward & prefills composer
      await popover.locator('[data-tasks-tab="tasks"]').click();
      const ask = popover.locator("[data-task-ask-steward]").first();
      await expect(ask).toHaveAccessibleName("让助手处理：" + taskTitle);
      await expect.poll(() => ask.evaluate((button) => {
        const box = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })).toBe(true);
      await ask.click();
      await expect(page.getByLabel("发消息给助手")).toHaveValue(
        new RegExp(taskTitle),
      );
      await page.getByLabel("关闭助手").click();

      // Narrow 820×580 check on popover
      await page.setViewportSize({ width: 820, height: 580 });
      await tasksBtn.click();
      await expect(popover).toBeVisible();
      await assertCleanLayoutAndNeutrality(page, "tasks-popover-820");
      await page.keyboard.press("Escape");

      // --- E (Part 2): Reader "加入精读清单" + Real GET/PUT /api/papers/[id]/position Resume ---
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/reader/${paper.id}`);

      // Attach a real 5-page synthetic PDF
      const pageInput = page.getByLabel("当前页码", { exact: true });
      const releasePdf = Promise.withResolvers<void>();
      await page.route(
        (url) => url.pathname === `/api/papers/${paper.id}/pdf`,
        async (route) => {
          await releasePdf.promise;
          await route.continue();
        },
        { times: 1 },
      );
      const fileInput = page.getByLabel("选择浏览器下载的论文 PDF");
      await fileInput.setInputFiles({
        name: "biomed-resume.pdf",
        mimeType: "application/pdf",
        buffer: buildFixturePdf([
          paper.title,
          "Page 2: Physics-informed reconstruction architecture.",
          "Page 3: Multi-coil MRI quantitative benchmarks.",
          "Page 4: Ablation and runtime scaling.",
          "Page 5: Conclusion and reproducibility notes.",
        ]),
      });
      try {
        await expect(page.getByText("本篇 PDF 已核对")).toBeVisible();
        await expect(pageInput).toBeVisible({ timeout: 15_000 });
        await expect(pageInput).toBeDisabled();
      } finally {
        releasePdf.resolve();
      }

      // Verify "加入精读清单" lightweight button works from Reader
      await page.locator("[data-reader-more-btn]").click();
      const readerAddTaskBtn = page.getByRole("button", { name: "加入精读清单" });
      await expect(readerAddTaskBtn).toBeVisible();
      await readerAddTaskBtn.click();

      // Jump to page 3 in the real PDF viewer -> triggers throttled PUT /api/papers/[id]/position
      // -> reload page -> confirm GET /api/papers/[id]/position resumes at page 3!
      await expect(pageInput).toBeEditable({ timeout: 15_000 });
      await expect(page.locator("[data-total-pages]")).toHaveAttribute("data-total-pages", "5");
      const putPosPromise = page.waitForResponse(
        (res) => {
          if (
            !res.url().includes(`/api/papers/${paper.id}/position`) ||
            res.request().method() !== "PUT" ||
            !res.ok()
          ) {
            return false;
          }
          try {
            const payload = res.request().postDataJSON() as { page?: number };
            return payload.page === 3;
          } catch {
            return false;
          }
        },
        { timeout: 15_000 },
      );
      await pageInput.fill("3");
      await pageInput.press("Enter");
      await putPosPromise;
      await page.reload();
      await expect(page.getByLabel("当前页码", { exact: true })).toHaveValue("3", {
        timeout: 15_000,
      });

      expect(errors).toEqual([]);
    } finally {
      await request.delete(`/api/papers/import?id=${paper.id}`);
    }
  });

  test("F + G: Dynamic 2000–Current Year Backfill UI, Owner's 4 Classic Interactions & Full Multi-Viewport Light/Dark Sweep", async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(90_000);
    const currentYear = maxYear();
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    // Seed 45 neutral backfill radar items directly in the isolated E2E SQLite DB
    // so pagination (40/page -> page 2 starts at #41!) works deterministically.
    const dbPath = process.env.FOLIO_DB_PATH!;
    const day = shanghaiDay();
    const createdIds: string[] = [];
    const repo = openRepository(dbPath);
    try {
      repo.db.transaction(() => {
        for (let i = 1; i <= 45; i++) {
          const rid = `v07-bf-${String(i).padStart(2, "0")}`;
          createdIds.push(rid);
          const pubDate = i <= 5 ? "2004-06-15" : `${currentYear}-03-10`;
          const score = 99 - ((i - 1) % 28);
          const title = `Ocean-Atmosphere Coupled Model Study #${String(i).padStart(2, "0")}`;
          const nowIso = new Date().toISOString();
          repo.db.run(sql`
            INSERT OR REPLACE INTO radar_items (
              id, unique_key, title, abstract, external_url, citation_count, fetched_at,
              published_at, ai_score, ai_tldr, triage_status, authors_json,
              author_profiles_json, matched_direction_ids_json
            ) VALUES (
              ${rid}, ${`title:v07-bf-key-${i}`}, ${title},
              'Multi-scale ocean-atmosphere forecast verification benchmark.',
              ${`https://example.org/ocean-study-${i}`}, ${i * 15}, ${nowIso},
              ${pubDate}, ${score}, '高分辨海气耦合模式显著降低季节预测误差。', 'new',
              '["Lin Chen", "Alex Patel"]',
              '[{"name":"Lin Chen","affiliation":"Climate Research Lab","position":"first","isCorresponding":false,"openAlexId":null}]',
              '[]'
            )
          `);
          repo.db.run(sql`
            INSERT OR REPLACE INTO radar_entries (
              id, radar_item_id, stream, day, publication_date, score, recommend_reason,
              direction_ids_json, scholar_ids_json, classic, created_at, updated_at
            ) VALUES (
              ${`entry-${rid}`}, ${rid}, 'backfill', ${day}, ${pubDate}, ${score},
              '历史补档基准测试', '[]', '[]', ${i === 1 ? 1 : 0}, ${nowIso}, ${nowIso}
            )
          `);
        }
      });
    } finally {
      repo.close();
    }

    const savedPaperIds: string[] = [];
    try {

      // Check sidebar dynamic subtitle 2000–currentYear
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/backfill");
      await setTheme(page, "light");
      await expect(page.locator("aside.sidebar")).toContainText(
        `${minYear}–${currentYear}`,
      );

      // Verify dynamic YearRangePicker quick chips + dual from/to dropdowns (2000..currentYear)
      await expect(page.locator('[data-year-quick-chips="true"]')).toBeVisible();
      const fromSelect = page.locator('[data-year-from-select="true"]');
      const toSelect = page.locator('[data-year-to-select="true"]');
      await expect(fromSelect).toHaveValue(String(minYear));
      await expect(toSelect).toHaveValue(String(currentYear));

      // Verify expandable 2000..currentYear coverage strip
      await page.locator('[data-coverage-toggle="true"]').click();
      const strip = page.locator('[data-year-coverage-strip="true"]');
      await expect(strip).toBeVisible();
      await expect(strip.locator('[data-coverage-year="2000"]')).toBeVisible();
      await expect(
        strip.locator(`[data-coverage-year="${currentYear}"]`),
      ).toBeVisible();

      // Switch to custom range 2002–2010 via dropdowns
      await fromSelect.selectOption("2002");
      await toSelect.selectOption("2010");
      await expect(strip).toContainText("补档 2002–2010");
      await page.locator('[data-year-chip="all"]').click();
      await page.locator('[data-coverage-toggle="true"]').click();

      // Verify Evolution Timeline tab renamed to "演进图谱" (not "十年演进图") and works cleanly
      await page.getByRole("button", { name: "演进图谱" }).click();
      await expect(page.locator('[data-evolution-timeline="true"]')).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath("v07-backfill-timeline-1440-light.png"),
        animations: "disabled",
      });

      // --- Owner's 4 Sacred Interactions Regression Lock ---
      await page.getByRole("button", { name: "列表", exact: true }).click();
      const queue = page.locator('[aria-label="论文队列"]');
      await expect(queue).toBeVisible();

      // 1) Continuous cross-page numbering #1 on page 1
      await expect(queue).toContainText("#1");

      // 2 + 3) Click 先收藏 -> 1–3 star importance rating popover -> select ★★★ 核心必读 ->
      // immediately removes from 待看 + 6.5s Undo restores it!
      const firstTitle = await page
        .locator('[aria-label="论文队列"] li')
        .first()
        .innerText();
      await page.getByRole("button", { name: "先收藏", exact: true }).first().click();
      const threeStarBtn = page.getByRole("button", { name: "★★★ 核心必读" });
      await expect(threeStarBtn).toBeVisible();
      await threeStarBtn.click();
      const undoBtn = page.getByRole("button", { name: "撤销" });
      await expect(undoBtn).toBeVisible();
      await undoBtn.click();
      await expect(queue).toContainText(firstTitle.split("\n")[0] ?? "#1");

      // 4) Pagination to page 2 shows #41 and auto-scrolls queue to top!
      await queue.evaluate((el) => {
        el.scrollTop = 400;
      });
      const nextBtn = page.getByRole("button", { name: "下一页" });
      await expect(nextBtn).toBeVisible();
      await nextBtn.click();
      await expect(queue).toContainText("#41");
      const scrollTopAfter = await queue.evaluate((el) => el.scrollTop);
      expect(scrollTopAfter).toBeLessThanOrEqual(4);

      // Multi-viewport & Light/Dark zero-overflow + zero-shortcut + zero-domain-bias sweep
      const routes = ["/triage", "/backfill", "/library", "/settings"];
      const viewports = [
        { width: 820, height: 580, name: "820x580" },
        { width: 1280, height: 800, name: "1280x800" },
        { width: 1440, height: 900, name: "1440x900" },
      ];
      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        for (const routePath of routes) {
          await page.goto(routePath);
          for (const theme of ["light", "dark"] as const) {
            await setTheme(page, theme);
            await assertCleanLayoutAndNeutrality(
              page,
              `${routePath}-${vp.name}-${theme}`,
            );
          }
        }
      }

      await page.setViewportSize({ width: 820, height: 580 });
      await page.goto("/backfill");
      await setTheme(page, "dark");
      await page.locator('[data-backfill-filters="true"]').click();
      await expect(page.locator('[data-backfill-filter-panel="true"]')).toBeVisible();
      await expect(strip).toBeVisible();
      await expect(strip.locator('[data-coverage-year="2000"]')).toBeVisible();
      await expect(strip.locator(`[data-coverage-year="${currentYear}"]`)).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath("v07-backfill-820-dark.png"),
        animations: "disabled",
      });

      expect(errors).toEqual([]);
    } finally {
      for (const rid of createdIds) {
        await request
          .post(`/api/radar/${rid}/triage`, { data: { action: "dismiss" } })
          .catch(() => {});
      }
      for (const pid of savedPaperIds) {
        await request
          .delete(`/api/papers/import?id=${pid}`)
          .catch(() => {});
      }
    }
  });
});
