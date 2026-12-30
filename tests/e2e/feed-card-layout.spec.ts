import { randomUUID } from "node:crypto";
import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { openRepository } from "@/server/db";
import { buildFixturePdf } from "../fixtures/reader-pdf";

function buildVisualFixturePdf(title: string) {
  const at = (text: string, x: number, y: number) =>
    `BT /F1 10 Tf ${x} ${y} Td (${text}) Tj ET`;
  const diagram = [
    "q 0.90 0.95 1 rg 0.18 0.36 0.61 RG 1.2 w 125 595 95 48 re B",
    "0.91 0.97 0.92 rg 0.15 0.45 0.35 RG 290 595 90 48 re B",
    "0.96 0.93 1 rg 0.46 0.31 0.68 RG 445 595 75 48 re B",
    "0.14 0.19 0.29 RG 0.14 0.19 0.29 rg",
    "220 619 m 284 619 l S 290 619 m 283 623 l 283 615 l h f",
    "380 619 m 439 619 l S 445 619 m 438 623 l 438 615 l h f Q",
    at("Sensors", 151, 616),
    at("Fusion", 312, 616),
    at("Output", 466, 616),
    at("Figure 1: Coupled telemetry alignment and calibration schematic.", 121, 570),
  ].join("\n");
  return buildFixturePdf([title, "Calibration measurements"], undefined, {
    1: diagram,
  });
}

function buildTwoFigureFixturePdf(title: string) {
  const at = (text: string, x: number, y: number) =>
    `BT /F1 10 Tf ${x} ${y} Td (${text}) Tj ET`;
  const diagram1 = [
    "q 0.90 0.95 1 rg 0.18 0.36 0.61 RG 1.2 w 125 595 95 48 re B",
    "0.91 0.97 0.92 rg 0.15 0.45 0.35 RG 290 595 90 48 re B",
    "0.14 0.19 0.29 RG 0.14 0.19 0.29 rg",
    "220 619 m 284 619 l S 290 619 m 283 623 l 283 615 l h f Q",
    at("Stage A", 151, 616),
    at("Stage B", 312, 616),
    at("Figure 1: Primary field sensor calibration architecture.", 121, 570),
  ].join("\n");
  const diagram2 = [
    "q 0.96 0.93 1 rg 0.46 0.31 0.68 RG 1.2 w 125 595 110 48 re B",
    "0.91 0.97 0.92 rg 0.15 0.45 0.35 RG 300 595 110 48 re B",
    "0.14 0.19 0.29 RG 0.14 0.19 0.29 rg",
    "235 619 m 294 619 l S 300 619 m 293 623 l 293 615 l h f Q",
    at("Filter", 158, 616),
    at("Drift", 336, 616),
    at("Figure 2: Multi-basin drift correction pipeline.", 121, 570),
  ].join("\n");
  return buildFixturePdf([title, "Drift correction architecture"], undefined, {
    1: diagram1,
    2: diagram2,
  });
}

async function dispatchTouchSwipe(
  cdp: CDPSession,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  steps = 10,
  stepDelayMs = 16,
  pauseBeforeLiftMs = 0,
) {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(x0), y: Math.round(y0), id: 1 }],
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: Math.round(x0 + (x1 - x0) * t),
          y: Math.round(y0 + (y1 - y0) * t),
          id: 1,
        },
      ],
    });
    await new Promise((r) => setTimeout(r, stepDelayMs));
  }
  if (pauseBeforeLiftMs) {
    await new Promise((r) => setTimeout(r, pauseBeforeLiftMs));
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await new Promise((r) => setTimeout(r, 320));
}

test.describe("Post-v0.18.0 redesigned editorial paper card layout & scroll safety", () => {
  test.setTimeout(90_000);

  test("long titles span full width, results surface first without cold-start jargon, short cards stay compact, and scrolling long text does not accidentally switch papers", async ({
    page,
    request,
    context,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await context.addInitScript(() => {
      localStorage.setItem("openfolio:onboarding-dismissed", "1");
    });

    const uid = randomUUID().slice(0, 8);
    const radarIds: string[] = [];
    const importedPaperIds: string[] = [];
    let localeChanged = false;
    let themeChanged = false;
    const venue = await (
      await request.post("/api/venues", {
        data: {
          abbr: "JENV",
          fullName: "Journal of Environmental Measurement Systems",
          kind: "journal",
          rankSystem: "jcr",
          rankValue: "JCR Q1",
          connectorType: "openalex",
          homeUrl: "https://example.org/jenv",
        },
      })
    ).json();

    const dir = await (
      await request.post("/api/directions", {
        data: {
          slug: `card-qa-${uid}`,
          name: "Sensor Diagnostics",
          keywords: ["sensor diagnostic", "calibration"],
        },
      })
    ).json();

    async function seed(payload: Record<string, unknown>) {
      const res = await request.post("/api/radar", { data: payload });
      expect(res.ok(), await res.text()).toBe(true);
      const created = await res.json();
      radarIds.push(created.id);
      return created.id as string;
    }

    try {
      const longStructuredId = await seed({
        venueId: venue.id,
        uniqueKey: `doi:10.1111/jenv-card-${uid}-1`,
        title:
          "Measuring Complex Field Systems Based on Human–Instrument Interaction: An Evidence-Centred Design Approach With Multi-Factor Diagnostic Modeling",
        authors: ["Alex Mercer", "T. Chen", "H. Park", "Q. Patel", "M. Silva", "Jordan Lin"],
        authorProfiles: [
          {
            name: "Alex Mercer",
            affiliation: "Faculty of Earth Sciences, Northern Research University",
            position: "first",
            isCorresponding: false,
          },
          ...["T. Chen", "H. Park", "Q. Patel", "M. Silva"].map((name) => ({
            name, position: "middle" as const, isCorresponding: false,
          })),
          {
            name: "Jordan Lin",
            affiliation: "Instrumentation Evaluation and Measurement Center",
            position: "last",
            isCorresponding: true,
          },
        ],
        publishedAt: "2026-12-23",
        abstract:
          "Background: Interactive digital telemetry has become essential in instrument-rich field stations. Traditional static tests struggle to capture interactive processes.\n\n" +
          "Objectives: This study aims to develop and validate a computerised interactive evaluation system grounded in human-instrument interaction.\n\n" +
          "Methods: Grounded in an iterative task-matrix design, we constructed scenario-based interactive probes mapped to six diagnostic attributes and analysed logs from N = 940 field trials.\n\n" +
          "Results: The interactive system achieved high classification consistency (0.91). While 78.4% of stations passed basic calibration, only 39.2% passed multi-factor drift testing.\n\n" +
          "Conclusions: Combining task-matrix probes with diagnostic modelling turns raw interaction traces into actionable calibration feedback.",
        externalUrl: "https://example.org/jenv-1",
        aiScore: 99,
        matchedDirectionIds: [dir.id],
      });

      const shortId = await seed({
        venueId: venue.id,
        uniqueKey: `doi:10.1111/jenv-card-${uid}-2`,
        title: "A Minimal Field Protocol for Open Station Observation Logs",
        authors: ["Elena Vance", "Marcus Lindqvist"],
        authorProfiles: [
          { name: "Elena Vance", affiliation: "Department of Geodesy", position: "first", isCorresponding: true },
        ],
        publishedAt: "2026-12-20",
        abstract:
          "We outline a lightweight open schema for recording station interaction events across tablet and desktop tools. The protocol focuses on transparent consent and minimal metadata fields.",
        externalUrl: "https://example.org/jenv-2",
        aiScore: 96,
        matchedDirectionIds: [dir.id],
      });

      const longProseId = await seed({
        venueId: venue.id,
        uniqueKey: `doi:10.1111/jenv-card-${uid}-3`,
        title:
          "Longitudinal Cross-Basin Evaluation of Coupled Hydrological Transport Models Under Compound Extreme Precipitation Regimes Across Temperate Watersheds",
        authors: ["Robin Fields", "S. Patel"],
        publishedAt: "2026-12-18",
        abstract:
          "Operational flood forecasting systems frequently treat surface runoff and subsurface routing as loosely coupled modules calibrated on stationary historical records. ".repeat(
            4,
          ) +
          "In this longitudinal study, we assemble twelve years of hourly gauge observations across N = 42 temperate watersheds spanning four elevation zones. ".repeat(
            3,
          ) +
          "Results show that the coupled architecture reduces peak-flow RMSE by 18.4% (p < 0.001) during top-percentile storm clusters while preserving water-balance conservation within 1.2%. " +
          "Ablation analyses further demonstrate that explicit antecedent moisture gating accounts for more than half of the tail-error reduction.",
        externalUrl: "https://example.org/jenv-3",
        aiScore: 94,
        matchedDirectionIds: [dir.id],
      });

      const zhId = await seed({
        venueId: venue.id,
        uniqueKey: `doi:10.1111/jenv-card-${uid}-4`,
        title:
          "面向复杂非平稳多源异构观测时序日志的跨尺度状态诊断建模、因果结构识别与可解释不确定性量化框架研究",
        authors: ["林清源", "张景行"],
        publishedAt: "2026-12-16",
        abstract:
          "背景：多站点在线观测平台持续产生多模态、非平稳的传感轨迹，传统静态诊断模型难以刻画状态迁移。\n\n" +
          "方法：本文提出跨尺度时序状态诊断框架，在 4,620 组站点的完整季度交互日志上进行跨流域验证。\n\n" +
          "结果：在异常漂移预警任务中 AUC 达到 0.912，较基线模型提升 6.8%，校准误差降低 31.5%。\n\n" +
          "结论：引入因果结构先验与区间不确定性输出可显著提升诊断报告对工程运维决策的可解释性与稳健性。",
        externalUrl: "https://example.org/jenv-4",
        aiScore: 92,
        matchedDirectionIds: [dir.id],
      });

      await page.setViewportSize({ width: 1420, height: 860 });
      await page.goto("/triage", { waitUntil: "networkidle" });

      const active = page.locator('[data-active-slide="true"]');
      await expect(active).toHaveAttribute("data-paper-id", longStructuredId);

      // 1. Long English title spans full width (<= 3 lines), zero author affiliation clipping, RESULTS & CONCLUSIONS visible on first screen
      const cardMetrics = await active.evaluate((el) => {
        const title = el.querySelector("h2")!;
        const tr = title.getBoundingClientRect();
        const lh = parseFloat(getComputedStyle(title).lineHeight) || 28;
        const affs = Array.from(el.querySelectorAll('[data-author-pill="true"] span')).filter((s) =>
          s.textContent?.includes("·"),
        );
        const clippedAffs = affs.filter((s) => s.scrollWidth > s.clientWidth + 1).length;
        const explain = el.querySelector('[data-interest-explain-toggle="true"]') as HTMLElement | null;
        return {
          titleLines: Math.max(1, Math.round(tr.height / lh)),
          titleWidth: tr.width,
          clippedAffs,
          explainText: explain ? explain.innerText.replace(/\s+/g, " ").trim() : "",
        };
      });
      expect(cardMetrics.titleWidth).toBeGreaterThan(800);
      expect(cardMetrics.titleLines).toBeLessThanOrEqual(3);
      expect(cardMetrics.clippedAffs).toBe(0);
      expect(cardMetrics.explainText).not.toMatch(/未触发细粒度兴趣加权|冷启动保底/);

      const spotlight = active.locator('[data-findings-spotlight="true"]');
      await expect(spotlight).toBeVisible();
      await expect(spotlight).toContainText("RESULTS");
      await expect(spotlight).toContainText("78.4%");
      await expect(spotlight).toContainText("CONCLUSIONS");

      // On-demand explanation expansion works cleanly without horizontal overflow
      await active.locator('[data-interest-explain-toggle="true"]').click();
      await expect(active.locator('[data-interest-explain-panel="true"]')).toBeVisible();
      expect(
        await active.locator('[data-card-body="true"]').evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      await active.locator('[data-interest-explain-toggle="true"]').click();

      // 2. Short abstract card stays compact, no fabricated findings, no dead whitespace void
      await page.getByRole("button", { name: "下一篇" }).click();
      await expect(active).toHaveAttribute("data-paper-id", shortId);
      await expect(active.locator('[data-findings-spotlight="true"]')).toHaveCount(0);
      const shortCardBox = (await active.locator('[data-story-card="true"]').boundingBox())!;
      expect(shortCardBox.height).toBeLessThan(500);
      expect(shortCardBox.width).toBeLessThanOrEqual(865);

      // 3. Long unstructured prose deduplicates promoted findings AND scrolling to bottom edge does NOT accidentally skip to Paper 4
      await page.getByRole("button", { name: "下一篇" }).click();
      await expect(active).toHaveAttribute("data-paper-id", longProseId);
      await expect(active.locator('[data-findings-spotlight="true"]')).toContainText("18.4%");
      const occurrences = await active.evaluate((el) => {
        const text = el.textContent ?? "";
        return (text.match(/reduces peak-flow RMSE by 18\.4%/g) ?? []).length;
      });
      expect(occurrences).toBe(1);

      // Test scroll-without-accidental-switch inside a genuinely scrollable long card (at laptop height 720px)
      await page.setViewportSize({ width: 1280, height: 720 });
      const cardBody = active.locator('[data-card-body="true"]');
      await expect
        .poll(() =>
          cardBody.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return el.scrollHeight > el.clientHeight + 10 && r.top >= 150 && r.bottom <= 720;
          }),
        )
        .toBe(true);
      await cardBody.hover();
      for (let i = 0; i < 6; i++) {
        await page.mouse.wheel(0, 120);
        await page.waitForTimeout(30);
      }
      await expect(active).toHaveAttribute("data-paper-id", longProseId);
      expect(await cardBody.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

      // After settling > 480ms at the bottom edge, a fresh deliberate scroll advances to Paper 4
      await page.waitForTimeout(520);
      await page.mouse.wheel(0, 140);
      await expect(active).toHaveAttribute("data-paper-id", zhId);

      // 4. Chinese long title wraps in <= 2 lines & surfaces Chinese structured 结果/结论 spotlight
      await page.setViewportSize({ width: 1420, height: 860 });
      await expect(active.locator('[data-findings-spotlight="true"]')).toContainText("0.912");
      const zhTitleLines = await active.locator("h2").evaluate((el) => {
        const lh = parseFloat(getComputedStyle(el).lineHeight) || 28;
        return Math.max(1, Math.round(el.getBoundingClientRect().height / lh));
      });
      expect(zhTitleLines).toBeLessThanOrEqual(2);

      // 5. Visual PDF paper renders asymmetric 2-column Visual Spread on Overview & Model caption above fold,
      // and works cleanly in Library-feed (/triage?source=library) too
      const visualTitle =
        "Coupled Telemetry Alignment and Multi-Sensor Calibration Across Long-Range Field Networks";
      const importedRes = await request.post("/api/papers/import", {
        multipart: {
          title: visualTitle,
          file: {
            name: "telemetry-alignment.pdf",
            mimeType: "application/pdf",
            buffer: buildVisualFixturePdf(visualTitle),
          },
        },
      });
      expect(importedRes.ok(), await importedRes.text()).toBe(true);
      const { paper: visualPaper } = await importedRes.json();
      importedPaperIds.push(visualPaper.id);

      await page.setViewportSize({ width: 1420, height: 860 });
      await page.goto("/triage?source=library", { waitUntil: "networkidle" });
      await expect(active).toContainText(visualTitle);
      await expect(active.locator('[data-has-visual-showcase="true"]')).toBeVisible({
        timeout: 15_000,
      });
      await expect(active.locator('[data-overview-visual-preview="true"]')).toBeVisible();
      await active.locator('[data-perspective-tab="model"]').click();
      await expect(active.locator('[data-horizontal-deck="true"]')).toContainText("Figure 1");
      const capBox = (await active
        .getByText("Figure 1: Coupled telemetry alignment and calibration schematic.")
        .boundingBox())!;
      const bodyBox = (await active.locator('[data-card-body="true"]').boundingBox())!;
      expect(capBox.y + capBox.height).toBeLessThanOrEqual(bodyBox.y + bodyBox.height + 4);

      // 6. Responsive 1680/1280/390, Dark mode, Reduced Motion, and en-US zero Han check
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/triage", { waitUntil: "networkidle" });
      await page.locator('[data-locale-option="en-US"]').click();
      localeChanged = true;
      await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US");
      await expect(active).toHaveAttribute("data-paper-id", longStructuredId);
      expect(await active.innerText()).not.toMatch(/\p{Script=Han}/u);

      // Dark mode sanity check on active card
      await page.locator('[data-theme-option="dark"]').click();
      themeChanged = true;
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await expect(active.locator('[data-findings-spotlight="true"]')).toBeVisible();

      for (const [w, h] of [
        [1680, 1020],
        [1280, 800],
        [820, 580],
        [375, 750],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width: w, height: h });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
        ).toBe(false);
        await expect(active.locator('[data-findings-spotlight="true"]')).toBeVisible();
        if (w <= 820) {
          const authors = active.locator("[data-author-chips]");
          await expect(authors.locator("[data-author-pill]").first()).toHaveAttribute("title", /Alex Mercer.*Northern Research University/);
          await expect(authors.locator("[data-author-pill]").last()).toHaveAttribute("title", /Jordan Lin.*Measurement Center/);
          await expect(authors.getByRole("button", { name: "+4 co-authors" })).toBeVisible();
          expect(await authors.evaluate((el) => el.scrollWidth - el.clientWidth),
            `Featured names and co-author control fit at ${w}x${h}`).toBeLessThanOrEqual(1);
          const compactCheck = await active.evaluate((el) => {
            const body = el.querySelector('[data-card-body="true"]')?.getBoundingClientRect();
            const dock = el.querySelector('[data-feed-action-dock="true"]')?.getBoundingClientRect();
            const tabBar = el.querySelector('[data-perspective-bar="true"]')?.getBoundingClientRect();
            const tabs = Array.from(el.querySelectorAll('[data-perspective-tab]'));
            const tabsInView = tabs.filter((t) => {
              const r = t.getBoundingClientRect();
              return tabBar && r.left >= tabBar.left - 2 && r.right <= tabBar.right + 2;
            }).length;
            return {
              bodyH: body ? Math.round(body.height) : 0,
              dockH: dock ? Math.round(dock.height) : 0,
              tabsInView,
            };
          });
          expect(compactCheck.dockH, `Single-row dock at ${w}x${h}`).toBeLessThanOrEqual(56);
          expect(compactCheck.bodyH, `Readable body room at ${w}x${h}`).toBeGreaterThanOrEqual(150);
          expect(compactCheck.tabsInView, `All 5 EN tabs visible at ${w}x${h}`).toBe(5);

          // Compact More actions popover exposes secondary actions cleanly
          const moreBtn = active.locator('[data-compact-more-actions="true"]');
          await expect(moreBtn).toBeVisible();
          await moreBtn.click();
          const menu = active.locator('[data-compact-overflow-menu="true"]');
          await expect(menu).toBeVisible();
          await expect(menu.getByRole("button", { name: "Add paper to desk" })).toBeVisible();
          await expect(menu.getByRole("button", { name: "Ask" })).toBeVisible();
          await moreBtn.click();
          await expect(menu).not.toBeVisible();
        }
      }

      // Restore desktop viewport: inline secondary actions return & compact More trigger hides
      await page.setViewportSize({ width: 1420, height: 860 });
      await expect(active.locator('[data-compact-more-actions="true"]')).not.toBeVisible();
      await expect(active.getByRole("button", { name: "Add paper to desk" })).toBeVisible();
      // On a real library card, discovery adds badges that can push the last
      // English label off the right edge even when the plain tabs fit.
      await page.setViewportSize({ width: 375, height: 750 });
      await page.goto("/triage?source=library");
      await expect(active.locator('[data-lens-count="model"]')).toBeAttached({ timeout: 15_000 });
      const tabs = active.locator("[data-perspective-bar]");
      await expect(tabs.locator("[data-perspective-tab]")).toHaveCount(5);
      expect(await tabs.evaluate((bar) => bar.scrollWidth - bar.clientWidth)).toBeLessThanOrEqual(1);
      const last = tabs.locator('[data-perspective-tab="inspiration"]');
      await expect(last).toBeInViewport({ ratio: 0.95 });
      await last.click();
      await expect(active).toHaveAttribute("data-active-perspective", "inspiration");
      await page.setViewportSize({ width: 1420, height: 860 });
      await page.locator('[data-theme-option="system"]').click();
      themeChanged = false;
      await page.locator('[data-locale-option="system"]').click();
      localeChanged = false;
      await expect(page.locator("kbd")).toHaveCount(0);
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      if (localeChanged || themeChanged) {
        await page.setViewportSize({ width: 1420, height: 860 }).catch(() => undefined);
        if (themeChanged) {
          await page.locator('[data-theme-option="system"]').click().catch(() => undefined);
        }
        if (localeChanged) {
          await page.locator('[data-locale-option="system"]').click().catch(() => undefined);
        }
      }
      for (const pid of importedPaperIds) {
        await request.delete(`/api/papers/${pid}`).catch(() => undefined);
      }
      if (radarIds.length > 0 && process.env.FOLIO_DB_PATH) {
        const repo = openRepository(process.env.FOLIO_DB_PATH);
        try {
          for (const rid of radarIds) {
            repo.client.prepare("DELETE FROM radar_items WHERE id = ?").run(rid);
          }
        } finally {
          repo.client.close();
        }
      }
      await request.delete(`/api/directions/${dir.id}`).catch(() => undefined);
      await request.delete(`/api/venues/${venue.id}`).catch(() => undefined);
    }
  });

  test("a paused title swipe settles once and the next drag scrolls the new paper", async ({ browser, request, baseURL }) => {
    const ctx = await browser.newContext({
      baseURL, locale: "zh-CN", viewport: { width: 375, height: 750 },
      isMobile: true, hasTouch: true, reducedMotion: "no-preference",
    });
    const ids: string[] = [];
    try {
      for (const n of [3, 2, 1]) {
        const response = await request.post("/api/papers/import", {
          data: {
            title: "Calibration study " + n,
            doi: "10.1000/calibration-" + randomUUID(),
            abstract: "Repeated sensor measurements at identical positions across seasons. ".repeat(n === 2 ? 40 : 1),
            lookupRemote: false,
          },
        });
        expect(response.ok(), await response.text()).toBe(true);
        ids.push((await response.json()).paper.id);
      }
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await page.goto("/triage?source=library");
      const active = page.locator("[data-active-slide=true]");
      await expect(active).toHaveAttribute("data-paper-id", "lib:" + ids[2]);
      const title = (await active.locator("h2").boundingBox())!;
      const x = title.x + title.width / 2;
      // Lift without a fling. Native snap will initially return towards paper 1.
      await dispatchTouchSwipe(cdp, x, title.y + 12, x, title.y - 169, 10, 16, 140);
      await expect(active).toHaveAttribute("data-paper-id", "lib:" + ids[1]);
      await expect.poll(() => active.evaluate((el) =>
        Math.abs(el.getBoundingClientRect().top - el.parentElement!.getBoundingClientRect().top),
      )).toBeLessThanOrEqual(2);
      const body = active.locator("[data-card-body=true]");
      const box = (await body.boundingBox())!;
      await dispatchTouchSwipe(cdp, x, box.y + box.height - 24, x, box.y + 24);
      await expect(active).toHaveAttribute("data-paper-id", "lib:" + ids[1]);
      expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    } finally {
      await ctx.close();
      for (const id of ids) await request.delete("/api/papers/" + id);
    }
  });

  test("real touch scrolling, boundary handoff, small-screen pager visibility, horizontal deck & popover guards, and inert active-slide focus handoff", async ({
    browser,
    request,
    baseURL,
  }) => {
    const uid = randomUUID().slice(0, 8);
    const importedIds: string[] = [];

    const longAbstract =
      "Background: Continuous telemetry across distributed multi-station sensor grids generates heterogeneous long-horizon observations that static summaries fail to capture. ".repeat(
        3,
      ) +
      "\n\nObjectives: Develop an adaptive cross-station calibration framework capable of tracking non-stationary drift across seasonal regimes while maintaining interpretable uncertainty intervals.\n\n" +
      "Methods: We assembled hourly observations from 64 monitoring stations spanning five elevation bands and evaluated a hierarchical state-space estimator under strict out-of-basin temporal holdouts. ".repeat(
        3,
      ) +
      "\n\nResults: Across all held-out watersheds, the coupled estimator lowered peak error by 14.8% while keeping water-balance drift within 0.9% over multi-year runs. ".repeat(
        2,
      ) +
      "\n\nConclusions: Structured state-space calibration turns raw streaming sensor traces into reliable operational diagnostics across diverse terrain conditions.";

    try {
      // Library feed orders newest-first: seed Paper 4 -> Paper 1 so Slide 0 = 2-figure PDF, Slide 1 = long abstract
      const textSeeds = [
        {
          title: `Touch QA ${uid} Paper 4: Final Archive Benchmark Overview`,
          abstract: "Short benchmark summary for archive comparison.",
        },
        {
          title: `Touch QA ${uid} Paper 3: Independent Cross-Basin Validation Protocol`,
          abstract: "Short protocol summary covering cross-basin telemetry logging.",
        },
        {
          title: `Touch QA ${uid} Paper 2: Long-Horizon Multi-Station Telemetry Calibration Under Shifting Seasonal Regimes`,
          abstract: longAbstract,
        },
      ];

      for (let i = 0; i < textSeeds.length; i++) {
        const seedItem = textSeeds[i]!;
        const res = await request.post("/api/papers/import", {
          data: {
            title: seedItem.title,
            doi: `10.1000/touch-qa-${uid}-${i + 1}`,
            abstract: seedItem.abstract,
            lookupRemote: false,
          },
        });
        expect(res.ok(), await res.text()).toBe(true);
        const { paper } = await res.json();
        importedIds.push(paper.id);
        await new Promise((r) => setTimeout(r, 20));
      }

      const paper1Title = `Touch QA ${uid} Paper 1: Primary Sensor Calibration Architecture`;
      const pdfRes = await request.post("/api/papers/import", {
        multipart: {
          title: paper1Title,
          file: {
            name: `touch-qa-${uid}.pdf`,
            mimeType: "application/pdf",
            buffer: buildTwoFigureFixturePdf(paper1Title),
          },
        },
      });
      expect(pdfRes.ok(), await pdfRes.text()).toBe(true);
      const { paper: paper1 } = await pdfRes.json();
      importedIds.push(paper1.id);

      const readFeedState = async (p: Page) =>
        p.evaluate(() => {
          const active = document.querySelector('[data-active-slide="true"]');
          const body = active?.querySelector('[data-card-body="true"]');
          const prevBtn = document.querySelector('button[aria-label="上一篇"]');
          const nextBtn = document.querySelector('button[aria-label="下一篇"]');
          const ae = document.activeElement;
          const aeSlide = ae?.closest("[data-swipe-slide]");
          const inactive = Array.from(
            document.querySelectorAll('[data-active-slide="false"]'),
          );
          return {
            slideIdx: active?.getAttribute("data-swipe-slide"),
            title: active?.querySelector("h2")?.textContent?.trim() ?? "",
            bodyScrollTop: body ? Math.round(body.scrollTop) : 0,
            bodyMaxScroll: body
              ? Math.max(0, Math.round(body.scrollHeight - body.clientHeight))
              : 0,
            prevVisible: Boolean(
              prevBtn &&
                prevBtn.getBoundingClientRect().width > 0 &&
                prevBtn.getBoundingClientRect().height > 0,
            ),
            nextVisible: Boolean(
              nextBtn &&
                nextBtn.getBoundingClientRect().width > 0 &&
                nextBtn.getBoundingClientRect().height > 0,
            ),
            activeTag: ae?.tagName ?? null,
            activeSlideIdx: aeSlide?.getAttribute("data-swipe-slide") ?? null,
            inInactiveSlide: Boolean(
              aeSlide && aeSlide.getAttribute("data-active-slide") === "false",
            ),
            allInactiveInert: inactive.every(
              (el) =>
                el.hasAttribute("inert") ||
                Boolean(el.querySelector(":scope > [inert]")),
            ),
            overflowX: document.documentElement.scrollWidth > window.innerWidth,
          };
        });

      const waitSnapSettled = async (p: Page, expectedIdx: number, label: string) => {
        try {
          await p.waitForFunction(
            (target) => {
              const slide = document.querySelector('[data-active-slide="true"]');
              const track = slide?.parentElement;
              if (!slide || !track) return false;
              const idx = Number(slide.getAttribute("data-swipe-slide") || -1);
              const step = slide.getBoundingClientRect().height;
              return (
                idx === target &&
                step > 0 &&
                Math.abs(track.scrollTop - target * step) <= 2
              );
            },
            expectedIdx,
            { timeout: 6_000 },
          );
        } catch (err) {
          const diag = await p.evaluate(() => {
            const slide = document.querySelector('[data-active-slide="true"]');
            const track = slide?.parentElement;
            const s0 = document.querySelector('[data-swipe-slide="0"]');
            const s1 = document.querySelector('[data-swipe-slide="1"]');
            return {
              idx: slide?.getAttribute("data-swipe-slide"),
              scrollTop: track?.scrollTop,
              trackClientH: track?.clientHeight,
              trackScrollH: track?.scrollHeight,
              s0Rect: s0?.getBoundingClientRect()?.toJSON?.(),
              s1Rect: s1?.getBoundingClientRect()?.toJSON?.(),
              s0OffsetH: (s0 as HTMLElement | null)?.offsetHeight,
              s1OffsetTop: (s1 as HTMLElement | null)?.offsetTop,
              s1OffsetH: (s1 as HTMLElement | null)?.offsetHeight,
            };
          });
          throw new Error(`waitSnapSettled(${label}, target=${expectedIdx}) failed: ${JSON.stringify(diag)} — ${String(err)}`);
        }
      };

      const touchConfigs = [
        { name: "375x750-reduced", w: 375, h: 750, reduced: true, fullSuite: true },
        { name: "375x750-normal", w: 375, h: 750, reduced: false, fullSuite: false },
        { name: "390x844-reduced", w: 390, h: 844, reduced: true, fullSuite: false },
        { name: "820x580-reduced", w: 820, h: 580, reduced: true, fullSuite: false },
      ] as const;

      for (const cfg of touchConfigs) {
        const ctx = await browser.newContext({
          baseURL,
          locale: "zh-CN",
          hasTouch: true,
          isMobile: cfg.w <= 480,
          viewport: { width: cfg.w, height: cfg.h },
        });
        await ctx.addInitScript(() => {
          localStorage.setItem("openfolio:onboarding-dismissed", "1");
          localStorage.setItem("folio-theme", "light");
        });
        const p = await ctx.newPage();
        const cErrors: string[] = [];
        const pErrors: string[] = [];
        p.on("console", (m) => {
          if (m.type() === "error") cErrors.push(m.text());
        });
        p.on("pageerror", (e) => pErrors.push(e.message));
        await p.emulateMedia({
          reducedMotion: cfg.reduced ? "reduce" : "no-preference",
        });
        const cdp = await ctx.newCDPSession(p);

        try {
          await p.goto("/triage", { waitUntil: "domcontentloaded" });
          await p.locator('[data-feed-source-library="true"]').click();
          await expect(
            p.locator('[data-active-slide="true"] [data-story-card="true"]'),
          ).toBeVisible({ timeout: 15_000 });
          await expect(p.locator("kbd")).toHaveCount(0);

          const st0 = await readFeedState(p);
          expect(st0.prevVisible, `${cfg.name} prev visible`).toBe(true);
          expect(st0.nextVisible, `${cfg.name} next visible`).toBe(true);
          expect(st0.allInactiveInert, `${cfg.name} inactive inert`).toBe(true);
          expect(st0.overflowX, `${cfg.name} no overflowX`).toBe(false);

          // Switch Slide 0 to Model perspective and verify horizontal touch deck swipe stays on Slide 0
          const modelTab = p.locator(
            '[data-active-slide="true"] [data-perspective-tab="model"]',
          );
          await modelTab.click();
          if (cfg.fullSuite) {
            const deck = p.locator(
              '[data-active-slide="true"] [data-horizontal-deck="true"]',
            );
            await expect(deck).toBeVisible({ timeout: 15_000 });
            await expect(deck).toHaveAttribute("data-deck-total", "2");
            const dBox = (await deck.boundingBox())!;
            await dispatchTouchSwipe(
              cdp,
              dBox.x + dBox.width * 0.82,
              dBox.y + dBox.height * 0.45,
              dBox.x + dBox.width * 0.18,
              dBox.y + dBox.height * 0.45,
              8,
              14,
            );
            await expect(deck).toHaveAttribute("data-deck-index", "1");
            expect((await readFeedState(p)).slideIdx).toBe("0");
            // Re-focus Model tab to reproduce QA focus scenario
            await modelTab.focus();
          }

          // Touch-swipe up from Slide 0 title -> Slide 1: focus must leave off-screen Slide 0 and follow Slide 1!
          const titleBox = (await p
            .locator('[data-active-slide="true"] h2')
            .boundingBox())!;
          await dispatchTouchSwipe(
            cdp,
            titleBox.x + titleBox.width / 2,
            titleBox.y + 16,
            titleBox.x + titleBox.width / 2,
            titleBox.y - 165,
            10,
            16,
          );
          await waitSnapSettled(p, 1, `${cfg.name}-title-swipe`);
          const st1 = await readFeedState(p);
          expect(st1.slideIdx, `${cfg.name} advanced to slide 1`).toBe("1");
          expect(st1.inInactiveSlide, `${cfg.name} no inactive focus`).toBe(false);
          expect(st1.activeSlideIdx, `${cfg.name} focus followed slide 1`).toBe("1");
          expect(st1.bodyMaxScroll, `${cfg.name} paper 2 scrollable`).toBeGreaterThan(100);

          // Tab + Enter operate Slide 1, never off-screen Slide 0
          await p.keyboard.press("Tab");
          const stTab = await readFeedState(p);
          expect(stTab.activeSlideIdx).toBe("1");
          await p.keyboard.press("Enter");
          expect((await readFeedState(p)).inInactiveSlide).toBe(false);

          // Scroll inside long Paper 2 body to bottom -> NEVER jumps mid-scroll or on stroke hitting bottom!
          const bBox = (await p
            .locator('[data-active-slide="true"] [data-card-body="true"]')
            .boundingBox())!;
          const cx = bBox.x + bBox.width / 2;
          const yBot = bBox.y + bBox.height - 24;
          const yTop = bBox.y + 24;
          for (let d = 0; d < 10; d++) {
            const cur = await readFeedState(p);
            if (cur.bodyScrollTop >= cur.bodyMaxScroll - 3) break;
            await dispatchTouchSwipe(cdp, cx, yBot, cx, yTop, 10, 16);
            const after = await readFeedState(p);
            expect(
              after.slideIdx,
              `${cfg.name} drag ${d + 1} stayed on slide 1 (before=${JSON.stringify({ top: cur.bodyScrollTop, max: cur.bodyMaxScroll })}, after=${JSON.stringify({ idx: after.slideIdx, top: after.bodyScrollTop, max: after.bodyMaxScroll })})`,
            ).toBe("1");
          }
          const stBottom = await readFeedState(p);
          expect(stBottom.slideIdx).toBe("1");
          expect(stBottom.bodyScrollTop).toBeGreaterThanOrEqual(
            stBottom.bodyMaxScroll - 3,
          );

          // Text selection guard at bottom edge (fullSuite)
          await p.waitForTimeout(300);
          if (cfg.fullSuite) {
            await p.evaluate(() => {
              const para = document.querySelector(
                '[data-active-slide="true"] [data-card-body="true"] p',
              );
              if (para && para.firstChild) {
                const range = document.createRange();
                range.selectNodeContents(para);
                const sel = window.getSelection();
                sel?.removeAllRanges();
                sel?.addRange(range);
              }
            });
            await dispatchTouchSwipe(cdp, cx, yBot, cx, yTop, 8, 16);
            expect((await readFeedState(p)).slideIdx).toBe("1");
            await p.evaluate(() => window.getSelection()?.removeAllRanges());
            await p.waitForTimeout(80);
          }

          // Once settled at bottom, ONE fresh explicit upward touch swipe advances to Slide 2!
          await dispatchTouchSwipe(cdp, cx, yBot, cx, yTop, 10, 16);
          await waitSnapSettled(p, 2, `${cfg.name}-bottom-handoff`);
          expect((await readFeedState(p)).slideIdx, `${cfg.name} bottom handoff`).toBe("2");

          // Visible Prev button works on small screens -> back to Slide 1
          await p.getByRole("button", { name: "上一篇" }).click();
          await waitSnapSettled(p, 1, `${cfg.name}-prev-btn`);
          expect((await readFeedState(p)).slideIdx).toBe("1");

          // Top boundary reverse handoff -> back to Slide 0
          await p.evaluate(() => {
            const b = document.querySelector(
              '[data-active-slide="true"] [data-card-body="true"]',
            );
            if (b) b.scrollTop = 0;
          });
          await p.waitForTimeout(320);
          await dispatchTouchSwipe(cdp, cx, yTop, cx, yBot, 10, 16);
          await waitSnapSettled(p, 0, `${cfg.name}-top-handoff`);
          expect((await readFeedState(p)).slideIdx, `${cfg.name} top handoff`).toBe("0");

          if (cfg.fullSuite) {
            // Open compact More popover -> swiping inside popover must NOT switch slides
            const moreBtn = p.locator(
              '[data-active-slide="true"] [data-compact-more-actions="true"]',
            );
            await moreBtn.click();
            const menu = p.locator(
              '[data-active-slide="true"] [data-compact-overflow-menu="true"]',
            );
            await expect(menu).toBeVisible();
            const mBox = (await menu.boundingBox())!;
            await dispatchTouchSwipe(
              cdp,
              mBox.x + mBox.width / 2,
              mBox.y + mBox.height - 16,
              mBox.x + mBox.width / 2,
              mBox.y + 12,
              8,
              14,
            );
            expect((await readFeedState(p)).slideIdx).toBe("0");
            await moreBtn.click();

            // External Search input preserves focus when query updates slides
            const search = p.getByRole("searchbox");
            await search.click();
            await search.fill(`Touch QA ${uid} Paper 3`);
            await expect(p.locator('[data-active-slide="true"]')).toContainText(
              `Touch QA ${uid} Paper 3`,
            );
            expect((await readFeedState(p)).activeTag).toBe("INPUT");
          }

          expect(cErrors).toEqual([]);
          expect(pErrors).toEqual([]);
        } finally {
          await ctx.close();
        }
      }

      // Desktop 1420x860 reduced-motion check: wheel advance hands focus to Slide 1 & preserves Search focus
      const deskCtx = await browser.newContext({
        baseURL,
        locale: "zh-CN",
        viewport: { width: 1420, height: 860 },
      });
      await deskCtx.addInitScript(() => {
        localStorage.setItem("openfolio:onboarding-dismissed", "1");
        localStorage.setItem("folio-theme", "light");
      });
      const dPage = await deskCtx.newPage();
      try {
        await dPage.emulateMedia({ reducedMotion: "reduce" });
        await dPage.goto("/triage?source=library", { waitUntil: "domcontentloaded" });
        await expect(
          dPage.locator('[data-active-slide="true"] [data-story-card="true"]'),
        ).toBeVisible({ timeout: 15_000 });
        await dPage
          .locator('[data-active-slide="true"] [data-perspective-tab="model"]')
          .click();
        const titleBox = (await dPage
          .locator('[data-active-slide="true"] h2')
          .boundingBox())!;
        await dPage.mouse.move(
          titleBox.x + titleBox.width / 2,
          titleBox.y + titleBox.height / 2,
        );
        await dPage.mouse.wheel(0, 180);
        await waitSnapSettled(dPage, 1, "desktop-wheel");
        const dState = await readFeedState(dPage);
        expect(dState.slideIdx).toBe("1");
        expect(dState.inInactiveSlide).toBe(false);
        expect(dState.activeSlideIdx).toBe("1");
        expect(dState.allInactiveInert).toBe(true);

        const dSearch = dPage.getByRole("searchbox");
        await dSearch.click();
        await dSearch.fill(`Touch QA ${uid} Paper 3`);
        await expect(dPage.locator('[data-active-slide="true"]')).toContainText(
          `Touch QA ${uid} Paper 3`,
        );
        expect((await readFeedState(dPage)).activeTag).toBe("INPUT");
      } finally {
        await deskCtx.close();
      }
    } finally {
      for (const pid of importedIds) {
        await request.delete(`/api/papers/${pid}`).catch(() => undefined);
      }
    }
  });

  test("preserves compound structured headings, verbatim enumerated/anaphoric prose, wrapping narrow-screen authors, top-anchored non-overlapping undo toast, and reachable perspectives at 375x750 and 820x580", async ({
    page,
    request,
    context,
  }) => {
    await context.addInitScript(() => {
      localStorage.setItem("openfolio:onboarding-dismissed", "1");
    });

    const uid = randomUUID().slice(0, 8);
    const radarIds: string[] = [];
    let savedPaperId: string | null = null;
    const venue = await (
      await request.post("/api/venues", {
        data: {
          abbr: "JCLIN",
          fullName: "Journal of Clinical Trial Methodology",
          kind: "journal",
          rankSystem: "jcr",
          rankValue: "JCR Q1",
          connectorType: "openalex",
          homeUrl: "https://example.org/jclin",
        },
      })
    ).json();

    const dir = await (
      await request.post("/api/directions", {
        data: {
          slug: `abs-qa-${uid}`,
          name: "Clinical & Spatial Methods",
          keywords: ["randomized trial", "urban resilience"],
        },
      })
    ).json();

    async function seed(payload: Record<string, unknown>) {
      const res = await request.post("/api/radar", { data: payload });
      expect(res.ok(), await res.text()).toBe(true);
      const created = await res.json();
      radarIds.push(created.id);
      return created.id as string;
    }

    try {
      const jamaId = await seed({
        venueId: venue.id,
        uniqueKey: `doi:10.1001/jama-qa-${uid}`,
        title:
          "Effect of Hydroxychloroquine on Clinical Status at 14 Days in Hospitalized Patients With COVID-19: A Randomized Clinical Trial",
        authors: [
          "Wesley H. Self",
          "Matthew W. Semler",
          "Lindsay M. Leither",
          "Jonathan D. Casey",
          "Todd W. Rice",
        ],
        authorProfiles: [
          {
            name: "Wesley H. Self",
            affiliation: "Department of Emergency Medicine, Vanderbilt University Medical Center",
            position: "first",
            isCorresponding: false,
          },
          {
            name: "Matthew W. Semler",
            affiliation: "Vanderbilt University Medical Center",
            position: "middle",
            isCorresponding: false,
          },
          {
            name: "Lindsay M. Leither",
            affiliation: "Intermountain Medical Center",
            position: "middle",
            isCorresponding: false,
          },
          {
            name: "Jonathan D. Casey",
            affiliation: "Vanderbilt University Medical Center",
            position: "middle",
            isCorresponding: false,
          },
          {
            name: "Todd W. Rice",
            affiliation: "Division of Allergy, Pulmonary, and Critical Care Medicine",
            position: "last",
            isCorresponding: true,
          },
        ],
        publishedAt: "2020-11-09",
        abstract:
          "Importance: Data on the efficacy of hydroxychloroquine for the treatment of coronavirus disease 2019 (COVID-19) are needed. Objective: To determine whether hydroxychloroquine is an efficacious treatment for adults hospitalized with COVID-19. Design, Setting, and Participants: This was a multicenter, blinded, placebo-controlled randomized trial conducted at 34 hospitals in the US. Interventions: Patients were randomly assigned to hydroxychloroquine (n = 242) or placebo (n = 237). Main Outcomes and Measures: The primary outcome was clinical status 14 days after randomization. Results: Among 479 patients who were randomized, 433 (90.4%) completed the primary outcome assessment at 14 days (aOR, 1.02 [95% CI, 0.73 to 1.42]). Conclusions and Relevance: Among adults hospitalized with respiratory illness from COVID-19, treatment with hydroxychloroquine, compared with placebo, did not significantly improve clinical status at day 14. Trial Registration: ClinicalTrials.gov: NCT04332991.",
        externalUrl: "https://example.org/jama-qa",
        aiScore: 99,
        matchedDirectionIds: [dir.id],
      });

      const dlxbId = await seed({
        venueId: venue.id,
        uniqueKey: `doi:10.11821/dlxb-qa-${uid}`,
        title: "东海海岸带县域城市韧性演化及影响因素",
        authors: ["李明", "王华", "赵清"],
        publishedAt: "2024-02-15",
        abstract:
          "东海海岸带作为中国陆海经济发展前沿区域，在高强度开发背景下城市风险显著增加，研究城市韧性可为缓解人类活动和自然灾害冲击提供依据。兼顾韧性能力与资源环境代价，构建“本底—运行—效率”评价体系。结果表明：① 东海海岸带县域城市韧性本底水平不断增长，空间格局相对稳定。② 东海海岸带县域城市韧性系统运行能力稳步提升，表现为上海市&amp;gt;浙江省&amp;gt;福建省的位序格局。③ 东海海岸带县域城市韧性效率先下降后缓慢上升再快速上升。④ 经济发展水平是影响东海海岸带县域城市韧性运行的首要因素。",
        externalUrl: "https://example.org/dlxb-qa",
        aiScore: 97,
        matchedDirectionIds: [dir.id],
      });

      const resnetId = await seed({
        venueId: venue.id,
        uniqueKey: `arxiv:1512.03385-qa-${uid}`,
        title: "Deep Residual Learning for Image Recognition",
        authors: ["Kaiming He", "Xiangyu Zhang", "Shaoqing Ren", "Jian Sun"],
        publishedAt: "2015-12-10",
        abstract:
          "Deeper neural networks are more difficult to train. We present a residual learning framework to ease the training of networks that are substantially deeper than those used previously. We provide comprehensive empirical evidence showing that these residual networks are easier to optimize, and can gain accuracy from considerably increased depth. An ensemble of these residual nets achieves 3.57% error on the ImageNet test set. This result won the 1st place on the ILSVRC 2015 classification task. Solely due to our extremely deep representations, we obtain a 28% relative improvement on the COCO object detection dataset.",
        externalUrl: "https://example.org/resnet-qa",
        aiScore: 95,
        matchedDirectionIds: [dir.id],
      });

      // 1. Desktop 1420x860: verify compound JAMA headings + Trial Registration separated from Conclusions
      await page.setViewportSize({ width: 1420, height: 860 });
      await page.goto("/triage", { waitUntil: "networkidle" });
      const active = page.locator('[data-active-slide="true"]');
      await expect(active).toHaveAttribute("data-paper-id", jamaId);

      const spotlight = active.locator('[data-findings-spotlight="true"]');
      await expect(spotlight).toBeVisible();
      await expect(spotlight).toContainText("RESULTS");
      await expect(spotlight).toContainText("CONCLUSIONS AND RELEVANCE");
      expect(await spotlight.innerText()).not.toContain("NCT04332991");
      expect(await spotlight.innerText()).not.toMatch(/^\s*and Relevance/m);

      const ctxCol = active.locator('[data-abstract-context="true"]');
      await expect(ctxCol).toContainText("DESIGN, SETTING, AND PARTICIPANTS");
      await expect(ctxCol).toContainText("MAIN OUTCOMES AND MEASURES");
      await expect(ctxCol).toContainText("TRIAL REGISTRATION");
      await expect(ctxCol).toContainText("NCT04332991");

      // 2. Acta Geographica Sinica enumerated prose stays verbatim in original order (never starts at ②)
      await page.getByRole("button", { name: "下一篇" }).click();
      await expect(active).toHaveAttribute("data-paper-id", dlxbId);
      await expect(active.locator('[data-findings-spotlight="true"]')).toHaveCount(0);
      const dlxbText = await active.locator('[data-editorial-abstract="true"]').innerText();
      expect(dlxbText).toContain("上海市>浙江省>福建省");
      expect(dlxbText.indexOf("①")).toBeLessThan(dlxbText.indexOf("②"));
      const firstDlxbPara = await active
        .locator('[data-editorial-abstract="true"] p')
        .first()
        .innerText();
      expect(firstDlxbPara.trim().startsWith("②")).toBe(false);

      // 3. ResNet prose with backward demonstratives stays verbatim in original order
      await page.getByRole("button", { name: "下一篇" }).click();
      await expect(active).toHaveAttribute("data-paper-id", resnetId);
      await expect(active.locator('[data-findings-spotlight="true"]')).toHaveCount(0);
      const firstResnetPara = await active
        .locator('[data-editorial-abstract="true"] p')
        .first()
        .innerText();
      expect(firstResnetPara).toContain("Deeper neural networks are more difficult to train.");

      // Return to Slide 0 (JAMA, multi-author with affiliations) to test 375x750 & 820x580 polish
      await page.getByRole("button", { name: "上一篇" }).click();
      await expect(active).toHaveAttribute("data-paper-id", dlxbId);
      await page.getByRole("button", { name: "上一篇" }).click();
      await expect(active).toHaveAttribute("data-paper-id", jamaId);

      for (const [w, h] of [
        [375, 750],
        [820, 580],
      ] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(150);

        // Multi-author chips wrap cleanly without right-edge clipping, and +N coauthors is visible
        const authorMetrics = await active.evaluate((el) => {
          const row = el.querySelector('[data-author-chips="true"]');
          const rRect = row?.getBoundingClientRect();
          const chips = Array.from(el.querySelectorAll('[data-author-pill="true"]'));
          const clipped = chips.filter((c) => {
            const cr = c.getBoundingClientRect();
            return !rRect || cr.right > rRect.right + 2 || c.scrollWidth > c.clientWidth + 2;
          }).length;
          const moreBtn = Array.from(el.querySelectorAll('[data-author-chips="true"] button')).find(
            (b) => /\+\d+/.test(b.textContent ?? ""),
          );
          const moreRect = moreBtn?.getBoundingClientRect();
          const moreVisible = Boolean(
            moreRect && rRect && moreRect.width > 0 && moreRect.right <= rRect.right + 2,
          );
          const tabBar = el.querySelector('[data-perspective-bar="true"]')?.getBoundingClientRect();
          const tabs = Array.from(el.querySelectorAll('[data-perspective-tab]'));
          const tabsInView = tabs.filter((t) => {
            const tr = t.getBoundingClientRect();
            return tabBar && tr.left >= tabBar.left - 2 && tr.right <= tabBar.right + 2;
          }).length;
          return {
            clipped,
            moreVisible,
            tabsInView,
            overflowX: document.documentElement.scrollWidth > window.innerWidth,
          };
        });
        expect(authorMetrics.clipped, `Zero clipped author names at ${w}x${h}`).toBe(0);
        expect(authorMetrics.moreVisible, `+N coauthors visible at ${w}x${h}`).toBe(true);
        expect(authorMetrics.tabsInView, `All 5 perspectives reachable at ${w}x${h}`).toBe(5);
        expect(authorMetrics.overflowX, `Zero overflowX at ${w}x${h}`).toBe(false);

        // Save + Undo toast must sit cleanly above card body (never obscuring body text or dock)
        await active.getByRole("button", { name: "先收藏" }).click();
        const saveResp = page.waitForResponse(
          (r) => r.url().endsWith("/triage") && r.request().method() === "POST",
        );
        await page.getByRole("button", { name: "★★ 重点参考", exact: true }).click();
        const saveJson = await (await saveResp).json();
        savedPaperId = saveJson.undoPaperId ?? null;

        const toastRegion = page
          .locator('[role="status"].toast-region')
          .filter({ has: page.getByRole("button", { name: "撤销" }) });
        await expect(toastRegion).toBeVisible();
        const overlap = await page.evaluate(() => {
          const toast = Array.from(
            document.querySelectorAll('[role="status"].toast-region'),
          ).find((el) => el.textContent?.includes("撤销"));
          const body = document.querySelector(
            '[data-active-slide="true"] [data-card-body="true"]',
          );
          const dock = document.querySelector(
            '[data-active-slide="true"] [data-feed-action-dock="true"]',
          );
          const tr = toast?.getBoundingClientRect();
          const br = body?.getBoundingClientRect();
          const dr = dock?.getBoundingClientRect();
          return {
            toastBottom: tr ? Math.round(tr.bottom) : 9999,
            bodyTop: br ? Math.round(br.top) : 0,
            dockTop: dr ? Math.round(dr.top) : 0,
          };
        });
        expect(
          overlap.toastBottom,
          `Undo toast must stay above cardBody at ${w}x${h} (toastBottom=${overlap.toastBottom}, bodyTop=${overlap.bodyTop})`,
        ).toBeLessThanOrEqual(overlap.bodyTop + 2);
        expect(overlap.toastBottom).toBeLessThanOrEqual(overlap.dockTop);

        // Undo restores JAMA paper cleanly
        await toastRegion.getByRole("button", { name: "撤销" }).click();
        await expect(active).toHaveAttribute("data-paper-id", jamaId);
        savedPaperId = null;
      }

      // 375x750 last-paper Completion Slide: Undo toast stays top-anchored and never overlaps completion buttons
      await page.setViewportSize({ width: 375, height: 750 });
      await page.waitForTimeout(100);
      const savedDuringCompletion: string[] = [];
      try {
        for (let step = 0; step < 3; step++) {
          await active.getByRole("button", { name: "先收藏" }).click();
          const saveResp = page.waitForResponse(
            (r) => r.url().endsWith("/triage") && r.request().method() === "POST",
          );
          await page.getByRole("button", { name: "★★ 重点参考", exact: true }).click();
          const saveJson = await (await saveResp).json();
          if (saveJson.undoPaperId) savedDuringCompletion.push(saveJson.undoPaperId);
        }
        await expect(
          page.locator('[data-completion-slide="true"][data-active-slide="true"]'),
        ).toBeVisible();
        const completionToast = page
          .locator('[role="status"].toast-region')
          .filter({ has: page.getByRole("button", { name: "撤销" }) });
        await expect(completionToast).toBeVisible();
        const compOverlap = await page.evaluate(() => {
          const toast = Array.from(
            document.querySelectorAll('[role="status"].toast-region'),
          ).find((el) => el.textContent?.includes("撤销"));
          const comp = document.querySelector('[data-completion-slide="true"]');
          const buttons = comp ? Array.from(comp.querySelectorAll("button, a")) : [];
          const tr = toast?.getBoundingClientRect();
          return {
            toastBottom: tr ? Math.round(tr.bottom) : 9999,
            minButtonTop: buttons.length
              ? Math.min(...buttons.map((b) => Math.round(b.getBoundingClientRect().top)))
              : 0,
            overlappingButtons: buttons.filter((b) => {
              const r = b.getBoundingClientRect();
              return Boolean(tr && tr.bottom > r.top - 2 && tr.top < r.bottom + 2);
            }).length,
          };
        });
        expect(compOverlap.overlappingButtons).toBe(0);
        expect(compOverlap.toastBottom).toBeLessThan(compOverlap.minButtonTop);

        // Clicking Undo from Completion Slide restores the last saved paper cleanly
        await completionToast.getByRole("button", { name: "撤销" }).click();
        await expect(active).toHaveAttribute("data-paper-id", resnetId);
        savedDuringCompletion.pop();
      } finally {
        for (const pid of savedDuringCompletion) {
          await request.delete(`/api/papers/${pid}`).catch(() => undefined);
        }
      }
    } finally {
      if (savedPaperId) {
        await request.delete(`/api/papers/${savedPaperId}`).catch(() => undefined);
      }
      if (radarIds.length > 0 && process.env.FOLIO_DB_PATH) {
        const repo = openRepository(process.env.FOLIO_DB_PATH);
        try {
          for (const rid of radarIds) {
            repo.client.prepare("DELETE FROM radar_items WHERE id = ?").run(rid);
          }
        } finally {
          repo.client.close();
        }
      }
      await request.delete(`/api/directions/${dir.id}`).catch(() => undefined);
      await request.delete(`/api/venues/${venue.id}`).catch(() => undefined);
    }
  });
});
