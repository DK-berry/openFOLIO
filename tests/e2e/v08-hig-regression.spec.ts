import { expect, test, type Page } from "@playwright/test";
import { openRepository, shanghaiDay } from "@/server/db";
import { buildFixturePdf } from "../fixtures/reader-pdf";

test.use({ deviceScaleFactor: 2 });

function rgbLuminance(rgbString: string): number {
  const match = rgbString.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
  if (!match) return 0;
  const [r, g, b] = [
    Number(match[1]) / 255,
    Number(match[2]) / 255,
    Number(match[3]) / 255,
  ].map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function rgbContrast(bg: string, fg: string): number {
  const l1 = rgbLuminance(bg);
  const l2 = rgbLuminance(fg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((next) => {
    window.dispatchEvent(
      new CustomEvent("folio:set-theme", { detail: { theme: next } }),
    );
  }, theme);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function assertZeroShortcutsAndOverflow(page: Page, label: string) {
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

test.describe("openFOLIO v0.8.0 Apple HIG & Power-User 2x Retina Regression", () => {
  test("Cold-start auto-onboarding (onboardingCompleted=false) + Step 2 API key commit + Step 3 error/replaceStarter", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const modelsPutPayloads: Array<{ providerUpdate?: { apiKey?: string } }> = [];
    let profilePatched = false;

    await page.route("**/api/desktop", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 200,
          json: {
            desktop: true,
            onboardingCompleted: false,
            totalPapersCount: 0,
            app: { version: "0.7.0", build: "v08-test" },
            selection: { mode: "account", account: "agy" },
            accounts: [
              { id: "agy", installed: false, authorized: false, version: null, modelCount: 0 },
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

    await page.route("**/api/profile", async (route) => {
      if (route.request().method() === "PATCH") {
        profilePatched = true;
        await route.fulfill({
          status: 200,
          json: {
            id: "local",
            onboardingCompleted: true,
            totalPapersCount: 0,
            markdown: "",
            details: {
              researchLines: [],
              theories: [],
              technologies: [],
              preferences: [],
              exclusions: [],
            },
            updatedAt: new Date().toISOString(),
          },
        });
        return;
      }
      await route.fulfill({
        status: 200,
        json: {
          id: "local",
          onboardingCompleted: false,
          totalPapersCount: 0,
          markdown: "",
          details: {
            researchLines: [],
            theories: [],
            technologies: [],
            preferences: [],
            exclusions: [],
          },
          updatedAt: new Date().toISOString(),
        },
      });
    });

    await page.route("**/api/models", async (route) => {
      if (route.request().method() === "PUT") {
        modelsPutPayloads.push(
          route.request().postDataJSON() as { providerUpdate?: { apiKey?: string } },
        );
      }
      const hasSaved = modelsPutPayloads.length > 0;
      await route.fulfill({
        status: 200,
        json: {
          providers: [
            {
              id: "deepseek",
              label: "DeepSeek",
              configured: hasSaved,
              hasKey: hasSaved,
              maskedKey: hasSaved ? "sk-****test" : null,
              source: hasSaved ? "saved" : "none",
              baseUrl: "https://api.deepseek.com",
              defaultModel: "deepseek-chat",
              availableModels: ["deepseek-chat", "deepseek-reasoner"],
            },
            {
              id: "gemini",
              label: "Google Gemini",
              configured: false,
              hasKey: false,
              maskedKey: null,
              source: "none",
              baseUrl: "https://generativelanguage.googleapis.com",
              defaultModel: "gemini-2.5-flash",
              availableModels: ["gemini-2.5-flash", "gemini-2.5-pro"],
            },
            {
              id: "openai",
              label: "OpenAI GPT",
              configured: false,
              hasKey: false,
              maskedKey: null,
              source: "none",
              baseUrl: "https://api.openai.com/v1",
              defaultModel: "gpt-4o",
              availableModels: ["gpt-4o", "gpt-5"],
            },
          ],
          activeChat: { provider: "deepseek", model: "deepseek-chat", label: "DeepSeek Chat" },
          activeReader: { provider: "deepseek", model: "deepseek-chat", label: "DeepSeek Chat" },
        },
      });
    });

    await page.route("**/api/desktop/recommend", async (route) => {
      const sse = [
        `event: error\ndata: ${JSON.stringify({ message: "模拟网络核验超时" })}`,
      ].join("\n\n") + "\n\n";
      await route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
        body: sse,
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/triage");

    // Auto-opens 3-step onboarding based on onboardingCompleted === false even when venues exist
    const dialog = page.locator('[data-onboarding-modal="true"]');
    await expect(dialog).toBeVisible();

    // Step 1: enter cross-disciplinary topic -> Next
    await dialog.getByLabel("引导研究方向").fill("Climate modeling & biomedical imaging");
    await dialog.getByRole("button", { name: /下一步/ }).click();

    // Step 2: when no CLI is installed, defaults cleanly to API tab; verify no-CLI hint on Account tab & collapsed Base URL on API tab
    await dialog.getByRole("button", { name: "官方账号登录" }).click();
    await expect(dialog.locator('[data-no-cli-hint="true"]')).toBeVisible();
    await dialog.getByRole("button", { name: /API 密钥/ }).click();
    await expect(dialog.locator('[data-onboarding-advanced-url="true"]')).toBeVisible();
    await dialog.locator('input[type="password"]').fill("sk-v08-live-key-check");
    await dialog.getByRole("button", { name: /推荐并并发核验刊会/ }).click();

    // Must commit API key via PUT /api/models before entering Step 3!
    await expect.poll(() => modelsPutPayloads.length).toBeGreaterThan(0);
    expect(modelsPutPayloads[0]?.providerUpdate?.apiKey).toBe(
      "sk-v08-live-key-check",
    );

    // Step 3 error state must show "核验中断", NEVER "已完成" with spinner!
    await expect(dialog).toContainText("核验中断");
    await expect(dialog).not.toContainText("核验已完成");

    // Closing onboarding persists onboardingCompleted: true
    await dialog.getByRole("button", { name: /稍后配置|关闭|跳过/ }).first().click();
    await expect.poll(() => profilePatched).toBe(true);
  });

  test("Layout overlaps (1140px triage eyebrow, card-center wheel, 820px collapsed triage/library/toolbar, 3x9 backfill popover) + dark button WCAG contrast", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const dbPath = process.env.FOLIO_DB_PATH;
    if (!dbPath) throw new Error("FOLIO_DB_PATH required");
    const repo = openRepository(dbPath);
    const today = shanghaiDay();
    const seededRadarIds: string[] = [];
    try {
      const venues = repo.client
        .prepare("SELECT id, full_name FROM venues LIMIT 1")
        .all() as Array<{ id: string; full_name: string }>;
      const dirs = repo.client
        .prepare("SELECT id FROM directions LIMIT 2")
        .all() as Array<{ id: string }>;
      const vid = venues[0]?.id ?? null;
      const dids = dirs.map((d) => d.id);
      const nowIso = new Date().toISOString();
      for (let i = 0; i < 3; i++) {
        const rid = `v08-e2e-radar-${Date.now()}-${i}`;
        seededRadarIds.push(rid);
        repo.client
          .prepare(
            `INSERT INTO radar_items(id, unique_key, title, authors_json, abstract, published_at, doi, external_url, citation_count, venue_id, venue_full_name, venue_tier, ai_score, ai_tldr, ai_transfer_note, matched_direction_ids_json, triage_status, arrival_tag, fetched_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            rid,
            `doi:10.1000/v08.triage.${Date.now()}.${i}`,
            `Cross-Disciplinary Climate and Biomedical Evaluation Study #${i + 1}`,
            JSON.stringify(["Elena Vance", "Marcus Lindqvist"]),
            "A rigorous cross-disciplinary empirical evaluation with reproducible ablations and open benchmarks.",
            today,
            `10.1000/v08.triage.${Date.now()}.${i}`,
            "https://example.org/paper",
            120 + i * 20,
            vid,
            "Nature Climate Change — Special Issue Extended Title",
            "JCR Q1",
            94 - i,
            "提供跨学科基准对比与严格不确定性量化框架。",
            "可直接用于多中心外推评估实验设计。",
            JSON.stringify(dids),
            "new",
            "今日新收录 · 精选",
            nowIso,
          );
        repo.client
          .prepare(
            `INSERT INTO radar_entries(id, radar_item_id, stream, day, publication_date, score, recommend_reason, direction_ids_json, scholar_ids_json, classic, created_at, updated_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            `entry-${rid}`,
            rid,
            "latest",
            today,
            today,
            94 - i,
            "高相关推荐",
            JSON.stringify(dids),
            "[]",
            0,
            nowIso,
            nowIso,
          );
        if (i === 0) {
          repo.client
            .prepare(
              `INSERT INTO radar_entries(id, radar_item_id, stream, day, publication_date, score, recommend_reason, direction_ids_json, scholar_ids_json, classic, created_at, updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              `entry-bf-${rid}`,
              rid,
              "backfill",
              today,
              today,
              94,
              "高相关历史补档",
              JSON.stringify(dids),
              "[]",
              0,
              nowIso,
              nowIso,
            );
        }
      }
    } finally {
      repo.client.close();
    }

    // Seed a library paper so /library 820px table has rows
    const imported = await request.post("/api/papers/import", {
      data: {
        title: "Energy Grid Storage Valuation Under Compound Climate Shocks",
        doi: `10.1000/v08-lib-${Date.now()}`,
        lookupRemote: false,
      },
    });
    expect(imported.status()).toBe(201);
    const { paper } = await imported.json();

    try {
      // 1) /triage at 1140x780: eyebrow zero overlap + card-center wheel advance
      await page.setViewportSize({ width: 1140, height: 780 });
      await page.goto("/triage");
      await setTheme(page, "dark");

      const firstSlide = page.locator('[data-active-slide="true"]').first();
      await expect(firstSlide).toBeVisible();

      // Verify eyebrow left and right rects do not intersect
      const eyebrowCheck = await firstSlide.evaluate((el) => {
        const left = el.querySelector('[class*="eyebrowLeft"]')?.getBoundingClientRect();
        const right = el.querySelector('[class*="eyebrowRight"]')?.getBoundingClientRect();
        if (!left || !right) return { ok: true, gap: 99 };
        return { ok: left.right <= right.left + 1, gap: right.left - left.right };
      });
      expect(eyebrowCheck.ok, `1140px eyebrow overlap gap=${eyebrowCheck.gap}`).toBe(true);

      // Verify card-center wheel scrolls smoothly to slide 2 (overscroll-behavior: auto)
      const cardBox = await firstSlide.locator('[class*="cardBody"]').boundingBox();
      expect(cardBox).not.toBeNull();
      await page.mouse.move(cardBox!.x + cardBox!.width / 2, cardBox!.y + cardBox!.height / 2);
      await page.mouse.wheel(0, 600);
      await expect(page.locator('[class*="counterPill"]')).toContainText(/2\s*\/\s*/);

      // Verify Dark Mode .primary:hover WCAG contrast >= 4.5:1!
      await page.goto("/library");
      await setTheme(page, "dark");
      const addPaperBtn = page.getByRole("button", { name: /添加论文/ }).first();
      await expect(addPaperBtn).toBeVisible();
      await addPaperBtn.hover();
      await page.waitForTimeout(150);
      const colors = await addPaperBtn.evaluate((btn) => {
        const cs = getComputedStyle(btn);
        return { bg: cs.backgroundColor, fg: cs.color };
      });
      expect(
        rgbContrast(colors.bg, colors.fg),
        `dark .primary:hover contrast (${colors.bg} vs ${colors.fg})`,
      ).toBeGreaterThanOrEqual(4.5);

      // 2) /library at 820x580: zero control bar overlap + sticky 精读 visible + anchored 清单 popover
      await page.setViewportSize({ width: 820, height: 580 });
      await page.waitForTimeout(200);
      await assertZeroShortcutsAndOverflow(page, "library-820-dark");
      await expect(page.getByRole("link", { name: "精读" }).first()).toBeVisible();

      // Open 清单 popover at 820x580 and verify it sits cleanly below the trigger (not covering toolbar!)
      const tasksBtn = page.locator('[data-tasks-watch-btn="true"]');
      await tasksBtn.click();
      const popover = page.locator('[data-tasks-watch-popover="true"]');
      await expect(popover).toBeVisible();
      const [btnRect, popRect] = await Promise.all([
        tasksBtn.boundingBox(),
        popover.boundingBox(),
      ]);
      expect(popRect!.y).toBeGreaterThanOrEqual(btnRect!.y + btnRect!.height - 1);
      await page.keyboard.press("Escape");

      // 3) /triage list mode at 820x580 with collapsed sidebar: zero horizontal overflow
      await page.goto("/triage");
      await page.getByRole("button", { name: "收起导航栏" }).click();
      const listBtn = page.getByRole("button", { name: "列表", exact: true });
      await expect(listBtn).toBeVisible();
      await listBtn.click();
      await page.waitForTimeout(200);
      await assertZeroShortcutsAndOverflow(page, "triage-list-820-collapsed");

      // 4) /backfill 27-year Coverage Popover: zero rail collision at 1140x780 + exact 3x9 [9,9,9] grid at 820x580
      await page.setViewportSize({ width: 1140, height: 780 });
      await page.goto("/backfill");
      await setTheme(page, "light");
      const covToggle = page.getByRole("button", { name: /覆盖总览/ });
      await covToggle.click();
      const strip = page.locator('[data-year-coverage-strip="true"]');
      await expect(strip).toBeVisible();
      const posType = await strip.evaluate((el) => getComputedStyle(el).position);
      expect(posType).toBe("absolute");
      const rail = page.locator('[class*="actionRail"]').first();
      if (await rail.isVisible().catch(() => false)) {
        const [stripBox, railBox] = await Promise.all([
          strip.boundingBox(),
          rail.boundingBox(),
        ]);
        expect(stripBox).not.toBeNull();
        expect(railBox).not.toBeNull();
        expect(
          stripBox!.x + stripBox!.width,
          `1140px backfill popover right (${stripBox!.x + stripBox!.width}) must stay left of rail (${railBox!.x})`,
        ).toBeLessThanOrEqual(railBox!.x + 1);
      }
      await assertZeroShortcutsAndOverflow(page, "backfill-popover-1140");

      // Narrow 820x580: coverage popover stays exact 3 rows x 9 tiles ([9,9,9]) with zero orphan tiles
      await page.setViewportSize({ width: 820, height: 580 });
      await page.waitForTimeout(200);
      await expect(strip).toBeVisible();
      const rowCounts = await strip.evaluate((el) => {
        const tiles = Array.from(el.querySelectorAll<HTMLElement>("[data-coverage-year]"));
        const buckets = new Map<number, number>();
        for (const t of tiles) {
          const r = t.getBoundingClientRect();
          const key = Math.round(r.top / 12);
          buckets.set(key, (buckets.get(key) ?? 0) + 1);
        }
        return Array.from(buckets.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([, c]) => c);
      });
      expect(rowCounts, "820x580 backfill 27-year grid must be strictly [9,9,9]").toEqual([
        9, 9, 9,
      ]);
      await assertZeroShortcutsAndOverflow(page, "backfill-popover-820");
      await page.keyboard.press("Escape");
      await expect(strip).toHaveCount(0);

      // 5) /insights 27-year heatmap: auto-scrolled to latest year (2026) while venue label column stays sticky & visible
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto("/insights");
      const venueSection = page.locator('section[aria-labelledby="venue-matrix-title"]');
      await expect(venueSection).toBeVisible();
      await page.waitForTimeout(300);
      const stickyCheck = await venueSection.evaluate((sec) => {
        const wrap = sec.querySelector<HTMLElement>('[data-matrix-scroll-wrap="true"]');
        const scroller = sec.querySelector<HTMLElement>('[class*="matrixScroll"]:not([data-matrix-scroll-wrap])');
        const firstLabel = sec.querySelector<HTMLElement>('[role="rowheader"]');
        const cols = Array.from(sec.querySelectorAll<HTMLElement>('[role="columnheader"]'));
        const latestCol = cols[cols.length - 1];
        if (!wrap || !scroller || !firstLabel || !latestCol) return null;
        const wrapRect = wrap.getBoundingClientRect();
        const labelRect = firstLabel.getBoundingClientRect();
        const latestRect = latestCol.getBoundingClientRect();
        return {
          scrollLeft: scroller.scrollLeft,
          position: getComputedStyle(firstLabel).position,
          labelVisible:
            labelRect.left >= wrapRect.left - 1 &&
            labelRect.right <= wrapRect.right &&
            labelRect.width >= 100,
          latestVisible:
            latestRect.left >= wrapRect.left &&
            latestRect.right <= wrapRect.right + 2,
          latestText: latestCol.textContent?.trim() ?? "",
        };
      });
      expect(stickyCheck).not.toBeNull();
      expect(stickyCheck!.scrollLeft, "/insights heatmap should auto-scroll to latest year").toBeGreaterThan(0);
      expect(stickyCheck!.position).toBe("sticky");
      expect(stickyCheck!.labelVisible, "first venue rowheader must stay sticky & visible").toBe(true);
      expect(stickyCheck!.latestVisible, `latest year (${stickyCheck!.latestText}) must be in viewport`).toBe(true);

      // 6) /settings: Sequoia 5-group nav adapts cleanly at 1440x900 with 380px Steward open + web plaintext API key consent
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/settings#models");
      await expect(page.locator('[data-settings-tab="models"]')).toHaveAttribute(
        "aria-current",
        "page",
      );
      await page.locator("button.agent-toggle").click();
      await page.waitForTimeout(250);
      const navButtons = page.locator("[data-settings-tab]");
      await expect(navButtons).toHaveCount(5);
      // When Steward opens at 1440px, settings container narrows to <840px and collapses to single-row top strip
      const tabRects = await navButtons.evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { top: Math.round(r.top), left: Math.round(r.left) };
        }),
      );
      const uniqueRows = new Set(tabRects.map((r) => Math.round(r.top / 6))).size;
      const isVerticalRail = tabRects.every((r) => Math.abs(r.left - tabRects[0]!.left) <= 4);
      expect(isVerticalRail || uniqueRows === 1).toBe(true);
      await page.locator("button.agent-toggle").click();

      // Verify non-desktop plaintext key consent disables Save until checked and passes allowPlaintextDev: true
      const interceptedPut: Array<Record<string, unknown>> = [];
      await page.route("**/api/models", async (route) => {
        if (route.request().method() === "PUT") {
          interceptedPut.push(route.request().postDataJSON() as Record<string, unknown>);
          await route.fulfill({
            status: 200,
            json: {
              providers: [
                {
                  id: "deepseek",
                  label: "DeepSeek",
                  configured: true,
                  hasKey: true,
                  maskedKey: "sk-****dev",
                  source: "saved",
                  baseUrl: "https://api.deepseek.com",
                  defaultModel: "deepseek-chat",
                  availableModels: ["deepseek-chat"],
                },
              ],
              activeChat: { provider: "deepseek", model: "deepseek-chat", label: "DeepSeek Chat" },
              activeReader: { provider: "deepseek", model: "deepseek-chat", label: "DeepSeek Chat" },
            },
          });
          return;
        }
        await route.continue();
      });
      const deepseekCard = page.locator('[data-model-provider-card="deepseek"]');
      if (await deepseekCard.isVisible().catch(() => false)) {
        await deepseekCard.locator("button").first().click();
        await deepseekCard.getByLabel("DeepSeek API Key").fill("sk-web-dev-consent-test");
        const consent = deepseekCard.locator('[data-plaintext-dev-consent="deepseek"]');
        await expect(consent).toBeVisible();
        const saveBtn = deepseekCard.locator('[data-save-model-btn="deepseek"]');
        await expect(saveBtn).toBeDisabled();
        await consent.locator('input[type="checkbox"]').check();
        await expect(saveBtn).toBeEnabled();
        await saveBtn.click();
        await expect.poll(() => interceptedPut.length).toBeGreaterThan(0);
        expect(interceptedPut[0]?.allowPlaintextDev).toBe(true);
      }
      await page.unroute("**/api/models");
    } finally {
      await request.delete(`/api/papers/import?id=${paper.id}`);
      const cleanup = openRepository(dbPath);
      try {
        for (const rid of seededRadarIds) {
          cleanup.client.prepare("DELETE FROM radar_items WHERE id = ?").run(rid);
        }
      } finally {
        cleanup.client.close();
      }
    }
  });

  test("Reader: 3x consecutive reload zero-drift PDF resume + Markdown table note + Q&A reload persistence & Steward deep routing", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const imported = await request.post("/api/papers/import", {
      data: {
        title: "Zero-Drift PDF Resume & Table Notes Benchmark",
        doi: `10.1000/v08-reader-${Date.now()}`,
        lookupRemote: false,
      },
    });
    expect(imported.status()).toBe(201);
    const { paper } = await imported.json();

    try {
      // Upload real multi-page synthetic PDF via Reader UI upload input
      const pdfBytes = buildFixturePdf([
        "Page 1 Climate Modeling Abstract and Conservation Method",
        "Page 2 Controlled Ablation Table and Tail Error Analysis",
        "Page 3 Global Basin Generalization Across 42 Rivers",
        "Page 4 References and Reproducibility Appendix",
      ]);

      // Save a Markdown table note via API
      const notesUrl = `/api/papers/${paper.id}/notes`;
      const notePut = await request.put(notesUrl, {
        data: {
          libraryScope: (await request.get(notesUrl)).headers()["x-note-library"],
          expectedRevision: 0,
          title: "表格笔记测试",
          markdown:
            "## 消融对比 [P2]\n\n| 模型 | 指标 | 速度 |\n| --- | --- | --- |\n| Baseline | 0.41 | 1x |\n| Proposed | 0.31 | 12x |",
        },
      });
      expect(notePut.ok()).toBe(true);

      // Wait for initial PDF fitScale & GET /position hydration to settle before scrolling
      const initialPosDone = page
        .waitForResponse(
          (res) =>
            res.url().includes(`/api/papers/${paper.id}/position`) &&
            res.request().method() === "GET",
          { timeout: 10_000 },
        )
        .catch(() => null);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/reader/${paper.id}`);
      await page.getByLabel("上传论文 PDF").setInputFiles({
        name: "resume-zero-drift.pdf",
        mimeType: "application/pdf",
        buffer: pdfBytes,
      });
      await expect(page.locator('[data-pdf-page="2"] canvas')).toBeVisible({ timeout: 15_000 });
      await initialPosDone;
      await page.waitForTimeout(350);

      // Verify Markdown table renders inside Notes split/preview & [P2] jump pill works!
      const splitBtn = page.getByRole("button", { name: "分栏/预览", exact: true });
      if ((await splitBtn.getAttribute("aria-pressed")) !== "true") {
        await splitBtn.click();
      }
      await expect(page.locator('[data-reader-markdown-table="true"]')).toBeVisible();
      await expect(page.locator('[data-reader-markdown-table="true"] td', { hasText: "Proposed" })).toBeVisible();
      await expect(page.getByRole("button", { name: "[p.2 ↗]" })).toBeVisible();

      // Scroll cleanly into Page 2 and wait for position save PUT
      const putPosPromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/papers/${paper.id}/position`) &&
          res.request().method() === "PUT" &&
          res.ok(),
        { timeout: 15_000 },
      );
      const scroller = page.locator('[class*="pdfPane"]').first();
      await scroller.evaluate((el) => {
        const p2 = el.querySelector<HTMLElement>('[data-pdf-page="2"]');
        if (p2) {
          const rect = p2.getBoundingClientRect();
          const sRect = el.getBoundingClientRect();
          el.scrollTop = rect.top - sRect.top + el.scrollTop + 120;
        }
      });
      await putPosPromise;
      const baselineTop = await scroller.evaluate((el) => el.scrollTop);
      expect(baselineTop).toBeGreaterThan(200);

      // Reload 3 consecutive times and verify zero-drift scrollTop (deltaTop <= 2px)!
      for (let attempt = 1; attempt <= 3; attempt++) {
        await page.reload();
        await expect(page.locator('[data-pdf-page="2"] canvas')).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(700);
        const restoredTop = await page.locator('[class*="pdfPane"]').first().evaluate((el) => el.scrollTop);
        expect(
          Math.abs(restoredTop - baselineTop),
          `Reload #${attempt} PDF drift (${restoredTop} vs ${baselineTop})`,
        ).toBeLessThanOrEqual(2);
      }

      // Verify Reader Q&A persistence across reload + Clear button
      await page.locator('[role="tab"]', { hasText: "AI 精读" }).click();
      await page.locator('[role="tab"]', { hasText: "问论文" }).click();
      const qaInput = page.getByLabel("向论文提问");
      await qaInput.fill("这篇论文的主要结论是什么？");
      await page.getByRole("button", { name: "发送追问" }).click();
      // The question appears optimistically. Wait for the persisted answer
      // before reloading, otherwise navigation can cancel the stream.
      await expect(page.locator('[data-qa-status="done"]')).toContainText("这篇论文的主要结论是什么？", {
        timeout: 15_000,
      });

      await page.reload();
      await page.locator('[role="tab"]', { hasText: "AI 精读" }).click();
      await page.locator('[role="tab"]', { hasText: "问论文" }).click();
      await expect(page.locator('[data-qa-feed="true"]')).toContainText("这篇论文的主要结论是什么？");
      await page.locator('[data-qa-clear-btn="true"]').click();
      await expect(page.locator('[data-qa-feed="true"]')).toHaveCount(0);

      // Verify Steward sends deep endpoint strictly from /api/models/routing (never overridden by legacy activeChat)
      const capturedStewardBodies: Array<Record<string, unknown>> = [];
      await page.route("**/api/models/routing", async (route) => {
        await route.fulfill({
          status: 200,
          json: {
            version: 2,
            unified: false,
            fast: { channel: "deepseek_api", model: "deepseek-chat" },
            deep: { channel: "gemini_api", model: "gemini-2.5-pro" },
            ready: true,
            missingKeys: [],
          },
        });
      });
      await page.route("**/api/steward/chat**", async (route) => {
        if (route.request().method() === "POST") {
          capturedStewardBodies.push(
            route.request().postDataJSON() as Record<string, unknown>,
          );
          const now = new Date().toISOString();
          const turn = {
            userMessage: { id: "u1", conversationId: "local", role: "user", content: "ok", toolName: null, toolInput: null, toolResult: null, createdAt: now },
            assistantMessage: { id: "a1", conversationId: "local", role: "assistant", content: "收到", toolName: null, toolInput: null, toolResult: null, createdAt: now },
            toolCalls: [],
            mutated: false,
            uiActions: [],
            mutatedResources: [],
          };
          await route.fulfill({
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
            body: `data: ${JSON.stringify({ type: "done", turn })}\n\n`,
          });
          return;
        }
        await route.fulfill({
          status: 200,
          json: { messages: [], llmConfigured: true, turns: [] },
        });
      });

      await page.goto("/library");
      await page.getByRole("button", { name: /助手/ }).click();
      await expect(page.locator('[data-steward-model-btn="true"]')).toContainText("Gemini 2.5 Pro");
      const composer = page.getByLabel("发消息给助手");
      await composer.fill("测试跨商深度路由");
      await page.getByRole("button", { name: "发送消息", exact: true }).click();
      await expect.poll(() => capturedStewardBodies.length).toBeGreaterThan(0);
      expect(capturedStewardBodies[0]?.channel).toBe("gemini_api");
      expect(capturedStewardBodies[0]?.model).toBe("gemini-2.5-pro");
      expect(capturedStewardBodies[0]?.provider).toBeUndefined();
    } finally {
      await request.delete(`/api/papers/import?id=${paper.id}`);
    }
  });
});
