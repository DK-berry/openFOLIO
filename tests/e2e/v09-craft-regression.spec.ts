import { expect, test, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";

test.use({ deviceScaleFactor: 2 });

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((next) => {
    window.dispatchEvent(
      new CustomEvent("folio:set-theme", { detail: { theme: next } }),
    );
  }, theme);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function assertIronLaws(page: Page, label: string) {
  await expect(page.locator("kbd"), `${label}: zero <kbd>`).toHaveCount(0);
  await expect(
    page.locator("[aria-keyshortcuts]"),
    `${label}: zero aria-keyshortcuts`,
  ).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, `${label}: zero horizontal overflow`).toBeLessThanOrEqual(2);
}

test.describe("openFOLIO v0.9.0 Apple Design Award Craft 2x Retina Regression", () => {
  test("1) PDF Selection Frosted Capsule (1-click highlight & 1-click Ask AI SSE), Mid-Stream Stop Draft, External p.1 Badge", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    const imported = await request.post("/api/papers/import", {
      data: {
        title: "Sparse Spatiotemporal Attention for High-Resolution Climate Assimilation",
        doi: "10.1000/v09-climate-assimilation",
        lookupRemote: false,
      },
    });
    expect(imported.status()).toBe(201);
    const { paper } = (await imported.json()) as { paper: { id: string } };

    try {
      const pdfBytes = buildFixturePdf([
        "DOI 10.1000/v09-climate-assimilation Sparse Spatiotemporal Attention for Climate Assimilation",
        "Page two ablation results demonstrate thirty percent lower root mean square error across ERA5 benchmarks",
      ]);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/reader/${paper.id}`);
      await page.getByLabel("上传论文 PDF").setInputFiles({
        name: "climate-v09.pdf",
        mimeType: "application/pdf",
        buffer: pdfBytes,
      });
      await setTheme(page, "dark");

      // Wait for page 1 canvas and text layer to render
      const page1 = page.locator('[data-pdf-page="1"]');
      await expect(page1).toBeVisible({ timeout: 20_000 });
      await expect(page1.locator('[class*="textLayer"] span').first()).toBeVisible({
        timeout: 20_000,
      });

      // Verify external p.1 badge sits cleanly ABOVE the PDF page card (0 overlap with DOI / top text)
      const badgeGeo = await page.evaluate(() => {
        const badge = document.querySelector<HTMLElement>('[data-pdf-page-badge="1"]');
        const card = document.querySelector<HTMLElement>('[data-pdf-page="1"] > [class*="pageCard"]');
        if (!badge || !card) return null;
        const b = badge.getBoundingClientRect();
        const c = card.getBoundingClientRect();
        return { badgeBottom: b.bottom, cardTop: c.top, badgeText: badge.textContent?.trim() };
      });
      expect(badgeGeo).not.toBeNull();
      expect(badgeGeo!.badgeText).toBe("p.1");
      expect(
        badgeGeo!.badgeBottom,
        "p.1 badge must remain outside top edge of PDF page card",
      ).toBeLessThanOrEqual(badgeGeo!.cardTop + 1);

      // Verify unified HIG <Select> on reader status control
      const readerSelect = page.locator('[data-hig-select="true"] select').first();
      await expect(readerSelect).toBeVisible();
      const appearance = await readerSelect.evaluate((el) => getComputedStyle(el).appearance);
      expect(appearance).toBe("none");

      // Helper to programmatically select a span in page 1 text layer and trigger mouseup
      async function selectFirstPdfSpan() {
        await page.evaluate(() => {
          const span = document.querySelector<HTMLElement>(
            '[data-pdf-page="1"] [class*="textLayer"] span',
          );
          const card = document.querySelector<HTMLElement>(
            '[data-pdf-page="1"] [class*="pageCard"]',
          );
          if (!span || !card || !span.firstChild) throw new Error("Missing PDF span");
          const range = document.createRange();
          range.selectNodeContents(span);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          card.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        });
      }

      // A) Select text -> single-row frosted selection capsule -> real backdrop-filter blur -> 1-click color bead highlight
      await selectFirstPdfSpan();
      const popover = page.locator('[data-selection-popover="true"]');
      await expect(popover).toBeVisible();
      const popBox = (await popover.boundingBox())!;
      expect(popBox.height, "Selection popover should be compact single-row").toBeLessThanOrEqual(52);
      const popBackdrop = await popover.evaluate(
        (el) => getComputedStyle(el).backdropFilter,
      );
      expect(
        popBackdrop,
        "Selection popover must preserve standard backdrop-filter blur after CSS build",
      ).not.toBe("none");
      expect(popBackdrop).toContain("blur");
      await expect(popover.locator("[data-highlight-bead]")).toHaveCount(4);

      await popover.locator("[data-highlight-bead]").first().click();
      await expect(popover).toHaveCount(0);

      // Verify highlight was created and persisted
      const hlRes = await request.get(`/api/papers/${paper.id}/highlights`);
      const hlData = (await hlRes.json()) as Array<{ id: string }>;
      expect(Array.isArray(hlData) ? hlData.length : 0).toBeGreaterThanOrEqual(1);

      // B) Re-select text -> 1-click "问 AI 这段话" -> real SSE streaming with reset + citation + compact 20px [p.1 ↗]
      const qaRequests: Array<{
        accept: string | null;
        body: { question?: string; selectedText?: string; selectedPage?: number; stream?: boolean };
      }> = [];
      let qaCallCount = 0;

      await page.route(`**/api/papers/${paper.id}/qa`, async (route) => {
        if (route.request().method() !== "POST") {
          await route.continue();
          return;
        }
        qaCallCount += 1;
        qaRequests.push({
          accept: route.request().headers()["accept"] ?? null,
          body: route.request().postDataJSON(),
        });

        if (qaCallCount === 1) {
          const sseBody = [
            `event: meta\ndata: ${JSON.stringify({ type: "meta", mode: "llm", modelLabel: "DeepSeek Chat", startedAt: new Date().toISOString() })}\n\n`,
            `event: delta\ndata: ${JSON.stringify({ type: "delta", text: "草稿占位..." })}\n\n`,
            `event: delta\ndata: ${JSON.stringify({
              type: "delta",
              reset: true,
              text: "该段提出了稀疏时空注意力机制 [p.1]，并在 ERA5 基准上降低了 30% 误差 [p.2]。\n\n| 指标 | 基线 | 本文 |\n| --- | --- | --- |\n| RMSE | 1.00 | 0.70 |",
            })}\n\n`,
            `event: citation\ndata: ${JSON.stringify({ type: "citation", citation: { page: 1, quote: "Sparse Spatiotemporal Attention" } })}\n\n`,
            `event: done\ndata: ${JSON.stringify({
              type: "done",
              turnId: "qa_sse_1",
              result: {
                answer:
                  "该段提出了稀疏时空注意力机制 [p.1]，并在 ERA5 基准上降低了 30% 误差 [p.2]。\n\n| 指标 | 基线 | 本文 |\n| --- | --- | --- |\n| RMSE | 1.00 | 0.70 |",
                citations: [{ page: 1, quote: "Sparse Spatiotemporal Attention" }],
                mode: "llm",
                tokens: 68,
              },
            })}\n\n`,
          ].join("");
          await route.fulfill({
            status: 200,
            headers: {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-store, no-transform",
            },
            body: sseBody,
          });
          return;
        }

        // Second call: simulate an open/slow stream so user can abort mid-stream
        await new Promise((r) => setTimeout(r, 4000));
        await route.abort("aborted").catch(() => {});
      });

      await selectFirstPdfSpan();
      await expect(popover).toBeVisible();
      await popover.locator('[data-selection-ask-ai="true"]').click();

      const qaFeed = page.locator('[data-qa-feed="true"]');
      await expect(qaFeed).toContainText("稀疏时空注意力机制", { timeout: 10_000 });
      await expect(qaFeed.locator("table")).toBeVisible();

      expect(qaRequests[0]?.accept).toContain("text/event-stream");
      expect(qaRequests[0]?.body.stream).toBe(true);
      expect(qaRequests[0]?.body.selectedPage).toBe(1);
      expect((qaRequests[0]?.body.selectedText ?? "").length).toBeGreaterThan(5);

      // Inline [p.1 ↗] citation pill height must be compact (<= 22px)
      const citePillHeight = await qaFeed
        .locator('button:has-text("p.1")')
        .first()
        .evaluate((el) => Math.round(el.getBoundingClientRect().height));
      expect(citePillHeight).toBeLessThanOrEqual(22);

      // C) Mid-stream Stop button preserves partial/connecting draft with clear notice & never writes to DB history
      const qaInput = page.getByLabel("向论文提问");
      await qaInput.fill("总结本文的消融实验设置");
      await page.getByRole("button", { name: "发送追问", exact: true }).click();
      const stopBtn = page.locator('[data-qa-stop-btn="true"]');
      await expect(stopBtn).toBeVisible();
      await stopBtn.click();

      await expect(page.locator('[data-qa-stopped-bar="true"]')).toContainText(
        "已停止生成（未写入问答历史）",
      );
      const persistedQa = await request.get(`/api/papers/${paper.id}/qa`);
      const persistedJson = (await persistedQa.json()) as { turns: Array<{ question: string }> };
      expect(
        persistedJson.turns.some((t) => t.question === "总结本文的消融实验设置"),
      ).toBe(false);

      await assertIronLaws(page, "reader-dark-1440");
      expect(errors).toEqual([]);
    } finally {
      await page.unroute(`**/api/papers/${paper.id}/qa`).catch(() => {});
      await request.delete(`/api/papers/import?id=${paper.id}`);
    }
  });

  test("2) macOS Sequoia 5-Group /settings, Legacy #hash Deep Links, Unused Legacy Copies Cleanup & Update Direct Fallback", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    const cleanupPayloads: Array<{ ids?: string[]; confirm?: boolean }> = [];
    let copiesCleared = false;

    await page.route("**/api/desktop", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 200,
          json: {
            desktop: true,
            onboardingCompleted: true,
            totalPapersCount: 12,
            app: { version: "0.8.0", build: "v09-e2e" },
            selection: { mode: "account", account: "agy" },
            accounts: [
              { id: "agy", installed: true, authorized: true, version: "1.0", modelCount: 4, models: ["gemini-4-neon-high"] },
              { id: "codex", installed: false, authorized: false, version: null, modelCount: 0 },
              { id: "gemini", installed: false, authorized: false, version: null, modelCount: 0 },
              { id: "claude", installed: false, authorized: false, version: null, modelCount: 0 },
            ],
            proxy: { system: null, effective: null, override: "" },
          },
        });
        return;
      }
      await route.fulfill({ status: 200, json: { ok: true } });
    });

    await page.route("**/api/desktop/workspace/status", async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          desktop: true,
          activeSource: "default",
          jobsPaused: false,
          rollbackAvailable: true,
          import: { state: "idle" },
        },
      });
    });

    const ACTIVE_ID = "restored-11111111-1111-4111-8111-111111111111";
    const ROLLBACK_ID = "restored-22222222-2222-4222-8222-222222222222";
    const UNUSED_ID = "restored-33333333-3333-4333-8333-333333333333";

    await page.route("**/api/desktop/import/copies", async (route) => {
      const copies = [
        {
          id: ACTIVE_ID,
          kind: "restored_copy",
          createdAt: "2026-12-01T10:00:00.000Z",
          sizeBytes: 42_000_000,
          protected: true,
          protectReason: "active",
          paperCount: 120,
        },
        {
          id: ROLLBACK_ID,
          kind: "rolled_back",
          createdAt: "2026-12-10T10:00:00.000Z",
          sizeBytes: 38_000_000,
          protected: true,
          protectReason: "rollback_chain",
          paperCount: 118,
        },
        ...(copiesCleared
          ? []
          : [
              {
                id: UNUSED_ID,
                kind: "staged_candidate",
                createdAt: "2026-11-18T08:30:00.000Z",
                sizeBytes: 125_829_120,
                protected: false,
                paperCount: 95,
              },
            ]),
      ];
      await route.fulfill({
        status: 200,
        json: {
          activeLibrary: "/Users/demo/Library/Application Support/openFOLIO/restored-active",
          reclaimableBytes: copiesCleared ? 0 : 125_829_120,
          copies,
        },
      });
    });

    await page.route("**/api/desktop/import/cleanup", async (route) => {
      const body = route.request().postDataJSON() as { ids?: string[]; confirm?: boolean };
      cleanupPayloads.push(body);
      copiesCleared = true;
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          deletedIds: body.ids ?? [],
          skippedIds: [],
          freedBytes: 125_829_120,
        },
      });
    });

    const directFallbackInfo = {
      available: true,
      current: "0.8.0",
      latest: "0.9.0",
      releaseUrl: "https://github.com/DK-berry/openFOLIO/releases/tag/v0.9.0",
      publishedAt: "2026-12-25T09:00:00.000Z",
      runId: "a".repeat(64),
      metadataSource: "direct_fallback",
      fallbackReason: "rate_limited",
      asset: { name: "openFOLIO_0.9.0_arm64.dmg" },
      channel: "community",
    };

    await page.route("**/api/desktop/update/status", async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          phase: "idle",
          info: null,
          event: null,
        },
      });
    });

    await page.route("**/api/desktop/update/check", async (route) => {
      await route.fulfill({
        status: 200,
        json: directFallbackInfo,
      });
    });

    await page.route("**/api/desktop/update/download", async (route) => {
      // Delay slightly while keeping SSE progress with totalBytes=0 so indeterminate bar renders cleanly
      await new Promise((r) => setTimeout(r, 150));
      const sse = [
        `data: ${JSON.stringify({
          type: "progress",
          downloadedBytes: 2_621_440,
          totalBytes: 0,
          percent: 0,
          speedBps: 1_048_576,
          etaSec: 0,
        })}`,
      ].join("\n\n") + "\n\n";
      await route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        body: sse,
      });
    });

    // Seed realistic memory items so /settings#memory deep-link has full scrollable height
    await page.route("**/api/memory", async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        json: {
          autoLearn: true,
          promptPreview: "关注气候动力学与多模态医学影像。",
          suggestions: [],
          items: Array.from({ length: 6 }, (_, i) => ({
            id: `mem_anchor_${i + 1}`,
            revision: 1,
            category: "direction",
            content: `科研偏好条目 ${i + 1}：注重定量消融实验与开源复现。`,
            source: "manual",
            enabled: true,
            createdAt: "2026-12-20T09:00:00.000Z",
            updatedAt: "2026-12-20T09:00:00.000Z",
          })),
        },
      });
    });

    // A) Desktop 1440x900 & 1140x780 Sequoia 5-group pagination, strict 214px sidebar width & height budget
    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1140, height: 780 },
    ]) {
      await page.setViewportSize(vp);
      await page.goto("/settings");
      await expect(page.locator('[data-settings-sequoia="true"]')).toBeVisible();
      await expect(page.locator("[data-settings-tab]")).toHaveCount(5);

      const navBox = (await page
        .locator('[data-settings-anchor-bar="true"]')
        .boundingBox())!;
      expect(
        navBox.width,
        `Sequoia nav width at ${vp.width}x${vp.height} must stay ~214px (not 50% flex:1)`,
      ).toBeGreaterThanOrEqual(200);
      expect(navBox.width).toBeLessThanOrEqual(230);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings");
    for (const groupId of ["appearance", "models", "research", "publishers", "backup"] as const) {
      await page.locator(`[data-settings-tab="${groupId}"]`).click();
      await expect(page.locator('[data-settings-sequoia="true"]')).toHaveAttribute(
        "data-settings-active-group",
        groupId,
      );
      if (groupId === "research") {
        await expect(page.locator("[data-settings-memory] [data-memory-item]")).toHaveCount(6);
        await expect(page.locator("[data-interest-pause-switch]")).toBeVisible();
      }
      const scrollHeight = await page
        .locator('[data-settings-scroll="true"]')
        .evaluate((el) => el.scrollHeight);
      expect(
        scrollHeight,
        `Sequoia group ${groupId} must stay compact (<= 1900px, down from 6000px waterfall)`,
      ).toBeLessThanOrEqual(1900);
      await assertIronLaws(page, `settings-${groupId}-1440`);
    }

    // B) Legacy #hash & ?tab= deep links resolve cleanly + /triage -> /settings#memory truly scrolls #memory into view
    for (const [url, expectedGroup] of [
      ["/settings#models", "models"],
      ["/settings?tab=memory", "research"],
      ["/settings#publishers", "publishers"],
      ["/settings#backup", "backup"],
      ["/settings#sync-health", "appearance"],
    ] as const) {
      await page.goto(url);
      await expect(page.locator('[data-settings-sequoia="true"]')).toHaveAttribute(
        "data-settings-active-group",
        expectedGroup,
      );
    }

    await page.goto("/triage");
    await page.goto("/settings#memory");
    await expect(page.locator('[data-settings-sequoia="true"]')).toHaveAttribute(
      "data-settings-active-group",
      "research",
    );
    await page.waitForTimeout(300);
    const memoryScrollMetrics = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-settings-scroll="true"]');
      const target = document.getElementById("memory");
      if (!scroller || !target) return null;
      const sr = scroller.getBoundingClientRect();
      const tr = target.getBoundingClientRect();
      return {
        scrollTop: scroller.scrollTop,
        offsetFromTop: Math.round(tr.top - sr.top),
      };
    });
    expect(memoryScrollMetrics).not.toBeNull();
    expect(
      memoryScrollMetrics!.scrollTop,
      "/settings#memory must stay scrolled down without snapping back to top",
    ).toBeGreaterThan(100);
    expect(
      memoryScrollMetrics!.offsetFromTop,
      "#memory section must be aligned near top of detail scroller (< 220px)",
    ).toBeLessThan(220);

    // C) Narrow 820x580 collapses cleanly to single-row top segmented pill bar (height <= 64px, zero 264px gap!)
    await page.setViewportSize({ width: 820, height: 580 });
    await page.goto("/settings?tab=appearance");
    const narrowNavBox = (await page
      .locator('[data-settings-anchor-bar="true"]')
      .boundingBox())!;
    expect(
      narrowNavBox.height,
      "820x580 Sequoia nav bar must stay compact single-row (<= 64px, no flex:1 blank gap)",
    ).toBeLessThanOrEqual(64);
    await assertIronLaws(page, "settings-appearance-820");

    // D) Desktop Legacy/Restored Copies inspection & Apple Sheet confirmation cleanup
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings?tab=backup");
    const copiesPanel = page.locator('[data-legacy-copies-panel="true"]');
    await expect(copiesPanel).toBeVisible();
    await expect(
      copiesPanel.locator(`[data-copy-id="${ACTIVE_ID}"] input[type="checkbox"]`),
    ).toBeDisabled();
    await expect(
      copiesPanel.locator(`[data-copy-id="${ROLLBACK_ID}"] input[type="checkbox"]`),
    ).toBeDisabled();
    await expect(copiesPanel.locator('[data-protect-reason="active"]')).toContainText("当前使用中");
    await expect(copiesPanel.locator('[data-protect-reason="rollback_chain"]')).toContainText(
      "回滚链受保护",
    );

    await copiesPanel.locator(`[data-copy-id="${UNUSED_ID}"] input[type="checkbox"]`).check();
    await copiesPanel.locator('[data-legacy-cleanup-btn="true"]').click();
    const confirmBtn = page.locator('[data-legacy-cleanup-confirm="true"]');
    await expect(confirmBtn).toBeVisible();
    await confirmBtn.click();

    await expect.poll(() => cleanupPayloads.length).toBe(1);
    expect(cleanupPayloads[0]).toEqual({ ids: [UNUSED_ID], confirm: true });
    await expect(copiesPanel.locator(`[data-copy-id="${UNUSED_ID}"]`)).toHaveCount(0);

    // E) Update Sheet direct_fallback banner + totalBytes=0 indeterminate progress (ZERO NaN%)
    // Also verify status-hydrated downloading state with totalBytes=0 shows indeterminate bar with zero NaN
    await page.getByRole("button", { name: "检查更新" }).click();
    const sheet = page.locator('[data-update-sheet="true"]');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('[data-update-fallback-banner="true"]')).toContainText("SHA-256");
    await expect(sheet.locator('[data-update-release-link="true"]')).toHaveAttribute(
      "href",
      /github\.com\/DK-berry\/openFOLIO\/releases/,
    );
    // Re-route status to downloading(totalBytes=0) and verify indeterminate bar cleanly renders without NaN
    await page.unroute("**/api/desktop/update/download");
    await page.route("**/api/desktop/update/download", async (route) => {
      // Hold connection open momentarily while progress event is shown via status hydration or direct indeterminate
      await new Promise((r) => setTimeout(r, 1200));
      await route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        body: `data: ${JSON.stringify({
          type: "verified",
          fileName: "openFOLIO_0.9.0_arm64.dmg",
          sha256: "b".repeat(64),
          installToken: "c".repeat(64),
        })}\n\n`,
      });
    });
    await sheet.locator('[data-update-start-btn="true"]').click();
    await expect(sheet.locator('[data-update-indeterminate="true"]')).toBeVisible();
    await expect(sheet).not.toContainText("NaN");
    await expect(sheet).not.toContainText("/ 0");
    await expect(sheet.locator('[data-update-verified-card="true"]')).toBeVisible({ timeout: 5_000 });

    expect(errors).toEqual([]);
  });

  test("3) Steward 2.0 Anti-Hijack Stream Scroll, Code Copy, Paper Links, Sub-Topic Memory Tweak & /venues De-Bloat", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    const imported = await request.post("/api/papers/import", {
      data: {
        title: "Ocean Eddy Parameterization via Differentiable Physics",
        doi: "10.1000/v09-ocean-eddy",
        lookupRemote: false,
      },
    });
    const { paper } = (await imported.json()) as { paper: { id: string } };

    const suggestionDecisions: Array<{ decision?: string; content?: string }> = [];

    try {
      // Mock sub-topic negative feedback memory suggestion via GET /api/memory
      await page.route("**/api/memory", async (route) => {
        if (route.request().method() !== "GET") {
          await route.continue();
          return;
        }
        await route.fulfill({
          status: 200,
          json: {
            autoLearn: true,
            items: [],
            promptPreview: "",
            suggestions: [
              {
                id: "sug_subtopic_1",
                category: "dislike",
                content: "降低「海洋中尺度涡旋纯数值网格调参」类文章权重",
                reason: "近期连续跳过 4 篇同类子主题论文",
                scope: "subtopic",
                parentDirection: "遥感与气候变化",
                sampleCount: 4,
              },
            ],
          },
        });
      });

      await page.route("**/api/memory/suggestions/sug_subtopic_1", async (route) => {
        suggestionDecisions.push(route.request().postDataJSON());
        await route.fulfill({ status: 200, json: { ok: true } });
      });

      // Mock Steward 2.0 streaming response with long paragraphs + code block + internal paper link
      const nowIso = new Date().toISOString();
      const longBody = [
        `已完成分析，核心参考论文为 [Ocean Eddy Parameterization](/reader/${paper.id})。`,
        "",
        "```typescript",
        "export function scoreEddy(rmse: number): number {",
        "  return Math.max(0, 1 - rmse);",
        "}",
        "```",
        "",
        ...Array.from(
          { length: 18 },
          (_, i) =>
            `- 分析要点 ${i + 1}：不同分辨率网格下动量通量守恒特性与稳定性对比结果。`,
        ),
      ].join("\n");

      const modelInfo = {
        provider: "deepseek" as const,
        model: "deepseek-chat",
        label: "DeepSeek Chat",
        providerLabel: "DeepSeek",
        requestedModel: "deepseek-chat",
        actualModel: "deepseek-chat",
        executionMode: "online" as const,
        errorReason: null,
      };
      let historyPayload = {
        messages: [] as Array<Record<string, unknown>>,
        llmConfigured: true,
        turns: [] as Array<Record<string, unknown>>,
      };
      const runUuid = "33333333-3333-4333-8333-333333333333";

      await page.route("**/api/steward/chat**", async (route) => {
        if (route.request().method() === "GET") {
          await route.fulfill({ status: 200, json: historyPayload });
          return;
        }
        const reqBody = route.request().postDataJSON() as { message?: string; turnId?: string };
        const turnId = reqBody.turnId ?? "turn_v09_1";
        const userMessage = {
          id: "m_v09_u1",
          conversationId: "conv-v09",
          role: "user",
          content: reqBody.message ?? "",
          toolName: null,
          toolInput: null,
          toolResult: null,
          createdAt: nowIso,
        };
        const assistantMessage = {
          id: "m_v09_a1",
          conversationId: "conv-v09",
          role: "assistant",
          content: longBody,
          toolName: null,
          toolInput: null,
          toolResult: null,
          createdAt: nowIso,
          modelInfo,
        };
        const turn = {
          userMessage,
          assistantMessage,
          toolCalls: [],
          mutated: false,
          uiActions: [],
          mutatedResources: [],
          modelInfo,
          toolTrace: [],
          steps: [{ id: "answer", title: "整理分析", status: "done" }],
          artifactIds: [],
          toolActivities: [],
        };
        historyPayload = {
          messages: [userMessage, assistantMessage],
          llmConfigured: true,
          turns: [{ runId: runUuid, turnId, turn }],
        };
        const sse =
          [
            `data: ${JSON.stringify({ type: "meta", turnId, modelInfo })}`,
            `data: ${JSON.stringify({ type: "delta", text: longBody.slice(0, 420) })}`,
            `data: ${JSON.stringify({ type: "delta", text: longBody.slice(420) })}`,
            `data: ${JSON.stringify({ type: "done", turn })}`,
          ].join("\n\n") + "\n\n";
        await route.fulfill({
          status: 200,
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "X-Folio-Run-Id": runUuid,
          },
          body: sse,
        });
      });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/library");
      // Owner iron law: NEVER restore Matrix or Synthesis tabs on /library
      await expect(page.getByRole("tab", { name: /对比矩阵|证据综合/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /对比矩阵|证据综合/ })).toHaveCount(0);

      // Open Steward drawer -> verify code block header/copy, internal /reader/:id link, and non-hijack scroll pill
      await page.getByRole("button", { name: "助手" }).click();
      await expect(page.locator("aside.inspector")).toBeVisible();
      await page.getByLabel("发消息给助手").fill("总结分化物理海洋涡旋研究");
      await page.getByRole("button", { name: "发送消息", exact: true }).click();

      const inspector = page.locator("aside.inspector");
      await expect(inspector.locator(`[data-reader-inline-link="${paper.id}"]`)).toBeVisible({
        timeout: 10_000,
      });
      await expect(inspector.getByText("typescript")).toBeVisible();
      await expect(inspector.getByRole("button", { name: "复制代码" })).toBeVisible();

      // Scroll up manually in Steward messages -> floating "回到最新回复" pill appears without yanking back
      const scroller = inspector.getByRole("log", { name: "助手对话" });
      await scroller.evaluate((el) => {
        el.scrollTop = 0;
        el.dispatchEvent(new WheelEvent("wheel", { deltaY: -240, bubbles: true }));
        el.dispatchEvent(new Event("scroll", { bubbles: true }));
      });
      const backToBottom = inspector.locator('[data-steward-scroll-bottom="true"]');
      await expect(backToBottom).toBeVisible();
      await backToBottom.click();
      await expect(backToBottom).toHaveCount(0);

      // Sub-topic memory suggestion: shows subtopic phrasing + no nested double 「「 quotes + parentDirection protection + inline "微调"
      await page.goto("/settings?tab=research");
      const sugCard = page.locator('[data-memory-suggestion="sug_subtopic_1"]');
      await expect(sugCard).toBeVisible();
      await expect(sugCard).toContainText("建议降低子主题权重");
      await expect(sugCard).not.toContainText("「降低「");
      await expect(sugCard.locator('[data-subtopic-protection-note="true"]')).toContainText(
        "遥感与气候变化",
      );
      await sugCard.locator('[data-tweak-suggestion="sug_subtopic_1"]').click();
      const tweakInput = sugCard.locator("input");
      await tweakInput.fill("仅降低纯数值网格调参论文的推送优先级");
      await sugCard.locator('[data-confirm-edited-suggestion="sug_subtopic_1"]').click();

      await expect.poll(() => suggestionDecisions.length).toBe(1);
      expect(suggestionDecisions[0]).toEqual({
        decision: "accept",
        content: "仅降低纯数值网格调参论文的推送优先级",
      });

      // /venues compact de-bloat & unified HIG <Select> across routes
      await page.setViewportSize({ width: 1140, height: 780 });
      await page.goto("/venues?tab=deadlines");
      const deadlinesControlHeight = await page
        .locator('[class*="controlCard"]')
        .first()
        .evaluate((el) => Math.round(el.getBoundingClientRect().height));
      expect(deadlinesControlHeight).toBeLessThanOrEqual(112);
      const deadlineSelectCount = await page.locator('[data-hig-select="true"] select').count();
      expect(deadlineSelectCount).toBeGreaterThanOrEqual(2);
      await assertIronLaws(page, "venues-deadlines-1140");

      await page.setViewportSize({ width: 820, height: 580 });
      for (const routePath of ["/triage", "/backfill", "/library", "/venues", "/insights", "/pulse", "/settings"]) {
        await page.goto(routePath);
        await assertIronLaws(page, `${routePath}-820-light`);
        await setTheme(page, "dark");
        await assertIronLaws(page, `${routePath}-820-dark`);
        await setTheme(page, "light");
      }

      expect(errors).toEqual([]);
    } finally {
      await request.delete(`/api/papers/import?id=${paper.id}`);
    }
  });
});
