import { expect, test } from "@playwright/test";
import { openRepository } from "@/server/db";
import {
  directions,
  papers,
  radarEntries,
  radarItems,
  venues,
} from "@/server/db/schema";

const dbPath = process.env.FOLIO_DB_PATH;
test.skip(!dbPath, "Requires isolated FOLIO_DB_PATH from playwright.config.ts");

test.beforeAll(() => {
  const repo = openRepository(dbPath!);
  try {
    repo.db.transaction((tx) => {
      tx.insert(directions)
        .values([
          {
            id: "p4-dir-kt",
            slug: "p4-kt",
            name: "信息检索",
            color: "#0066cc",
            weight: 1,
            rubricPrompt: "",
          },
          {
            id: "p4-dir-la",
            slug: "p4-la",
            name: "数据分析",
            color: "#0066cc",
            weight: 1,
            rubricPrompt: "",
          },
        ])
        .onConflictDoNothing()
        .run();

      tx.insert(venues)
        .values([
          {
            id: "p4-lak",
            abbr: "LAK",
            fullName: "Learning Analytics and Knowledge",
            kind: "conference",
            rankSystem: "other",
            rankValue: "LAK 领域顶会",
            connectorType: "dblp",
            connectorConfig: {},
          },
          {
            id: "p4-aied",
            abbr: "AIED",
            fullName: "Artificial Intelligence in Education",
            kind: "conference",
            rankSystem: "other",
            rankValue: "AIED 领域顶会",
            connectorType: "dblp",
            connectorConfig: {},
          },
          {
            id: "p4-edm",
            abbr: "EDM",
            fullName: "Educational Data Mining",
            kind: "conference",
            rankSystem: "other",
            rankValue: "EDM 领域顶会",
            connectorType: "dblp",
            connectorConfig: {},
          },
          {
            id: "p4-jla",
            abbr: "JLA",
            fullName: "Journal of Learning Analytics",
            kind: "journal",
            rankSystem: "other",
            rankValue: "JLA 领域顶刊",
            connectorType: "openalex",
            connectorConfig: {},
          },
        ])
        .onConflictDoNothing()
        .run();

      // Seed co-authored pairs matching the seeded scholar roster to form a dense connected graph
      const coauthorPairs: Array<[string, string, number]> = [
        ["Dragan Gašević", "Rose Luckin", 4],
        ["Dragan Gašević", "Ryan S. Baker", 4],
        ["Dragan Gašević", "Kenneth R. Koedinger", 3],
        ["Rose Luckin", "Ryan S. Baker", 2],
        ["Ryan S. Baker", "Kenneth R. Koedinger", 5],
        ["Qi Liu", "Enhong Chen", 12],
      ];

      // Seed 360 backfill papers (exceeding 340 representative overview cap)
      const venueCycle = [
        { id: "p4-lak", tier: "LAK 领域顶会" },
        { id: "p4-aied", tier: "AIED 领域顶会" },
        { id: "p4-edm", tier: "EDM 领域顶会" },
        { id: "p4-jla", tier: "JLA 领域顶刊" },
      ];
      const coauthorAuthors: string[][] = [];
      for (const [a, b, count] of coauthorPairs) {
        for (let k = 0; k < count; k += 1) {
          coauthorAuthors.push([a, b]);
        }
      }

      const backfillSeed = Array.from({ length: 360 }, (_, idx) => {
        const v = venueCycle[idx % venueCycle.length]!;
        const year = 2015 + (idx % 12);
        const authors =
          idx < coauthorAuthors.length
            ? coauthorAuthors[idx]!
            : [idx % 10 === 0 ? "Dragan Gašević" : "Research Author"];
        return {
          id: `p4-bf-${String(idx).padStart(4, "0")}`,
          title:
            idx === 0
              ? "Deep Information Retrieval Foundations for Classroom Modeling"
              : `Adaptive Learning Analytics Benchmark Study ${idx}`,
          authors,
          externalUrl: `https://example.org/p4-bf-${idx}`,
          venueId: v.id,
          venueTier: v.tier,
          uniqueKey: `title:p4-bf-${idx}`,
          publishedAt: `${year}-06-15`,
          citationCount: idx === 0 ? 1800 : (idx % 90) * 4,
          aiScore: 82 - (idx % 20),
          triageStatus: idx === 1 ? ("saved" as const) : ("new" as const),
          matchedDirectionIds:
            idx % 2 === 0 ? ["p4-dir-kt", "p4-dir-la"] : ["p4-dir-kt"],
        };
      });

      for (let offset = 0; offset < backfillSeed.length; offset += 100) {
        const batch = backfillSeed.slice(offset, offset + 100);
        tx.insert(radarItems).values(batch).onConflictDoNothing().run();
        tx.insert(radarEntries)
          .values(
            batch.map((row, idx) => ({
              radarItemId: row.id,
              stream: "backfill" as const,
              day: "2026-12-20",
              publicationDate: row.publishedAt,
              score: row.aiScore,
              recommendReason: "p4-e2e",
              directionIds: row.matchedDirectionIds,
              scholarIds:
                (offset + idx) % 10 === 0
                  ? ["https://openalex.org/A990001"]
                  : [],
              classic: offset === 0 && idx === 0,
            })),
          )
          .onConflictDoNothing()
          .run();
      }

      // Seed 1 latest triage item with duplicate prefix venueTier ("JLA 领域顶刊")
      tx.insert(radarItems)
        .values({
          id: "p4-triage-jla",
          title: "Longitudinal Self-Regulated Learning Analytics in Higher Education",
          authors: ["Dragan Gašević", "Rose Luckin"],
          externalUrl: "https://example.org/p4-triage-jla",
          venueId: "p4-jla",
          venueTier: "JLA 领域顶刊",
          uniqueKey: "title:p4-triage-jla",
          publishedAt: "2026-03-10",
          abstract:
            "We analyze multimodal trace data across 1,200 search sessions to evaluate query suggestions.",
          citationCount: 14,
          aiScore: 91,
          triageStatus: "new",
          matchedDirectionIds: ["p4-dir-la"],
        })
        .onConflictDoNothing()
        .run();

      tx.insert(radarEntries)
        .values({
          radarItemId: "p4-triage-jla",
          stream: "latest",
          day: "2026-12-20",
          publicationDate: "2026-03-10",
          score: 91,
          recommendReason: "p4-e2e-triage",
          directionIds: ["p4-dir-la"],
          scholarIds: ["https://openalex.org/A990001"],
          classic: false,
        })
        .onConflictDoNothing()
        .run();

      // Seed 1 library paper so RelatedDrawer & ImportModal can be verified
      tx.insert(papers)
        .values({
          id: "p4-lib-paper",
          uniqueKey: "title:p4-lib-paper",
          title: "Counterfactual Ranking Analysis for Adaptive Search Systems",
          authors: ["Qi Liu", "Enhong Chen"],
          abstract:
            "A deterministic graph analysis model validated across four classroom datasets.",
          publishedAt: "2025-05-01",
          externalUrl: "https://example.org/p4-lib-paper",
          doi: "10.1145/3636555.3636999",
          readStatus: "unread",
          importance: 3,
          metadata: { venueTier: "LAK 领域顶会" },
        })
        .onConflictDoNothing()
        .run();
    });
  } finally {
    repo.close();
  }
});

test("verifies all 4 P4-R2 closure fixes in production build with 0 errors and 0 kbd", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  // 1. P0 #5: /backfill 十年演进图 with real /api/backfill/timeline?mode=overview
  const overviewPromise = page.waitForResponse(
    (res) =>
      res.url().includes("/api/backfill/timeline") &&
      res.url().includes("mode=overview") &&
      res.status() === 200,
  );
  await page.goto("/backfill");
  await page.getByRole("button", { name: "十年演进图" }).click();
  await overviewPromise;

  await expect(page.getByText("无法载入数据")).toHaveCount(0);
  const timelineSvg = page.locator('[data-timeline-svg="true"]');
  await expect(timelineSvg).toBeVisible();
  const nodeCount = await page.locator("[data-timeline-node]").count();
  expect(nodeCount).toBe(340);

  const milestone = page.locator('[data-timeline-milestone="2015"]');
  await expect(milestone).toBeVisible();
  await expect(milestone).toContainText("2015 补档起点");

  // Verify 0 overlap between 2015 timeline milestone pill and all scatter dots
  const timelineGeometry = await page.evaluate(() => {
    const pillRect = document
      .querySelector('[data-timeline-milestone="2015"] rect[rx="10"]')
      ?.getBoundingClientRect();
    const dotRects = [
      ...document.querySelectorAll("[data-timeline-node] circle"),
    ].map((el) => el.getBoundingClientRect());
    let overlaps = 0;
    if (pillRect) {
      for (const dot of dotRects) {
        const ox = Math.max(
          0,
          Math.min(pillRect.right, dot.right) - Math.max(pillRect.left, dot.left),
        );
        const oy = Math.max(
          0,
          Math.min(pillRect.bottom, dot.bottom) - Math.max(pillRect.top, dot.top),
        );
        if (ox * oy > 0) overlaps += 1;
      }
    }
    const caption = document.querySelector('[data-evolution-timeline="true"]')?.textContent ?? "";
    const captionEl = [...document.querySelectorAll('[data-evolution-timeline="true"] span')].find(
      (el) => el.textContent?.includes("悬停预览"),
    );
    const captionHeight = captionEl?.getBoundingClientRect().height ?? 999;
    return {
      overlaps,
      hasFollowedLegend: caption.includes("关注学者"),
      hasSavedLegend: caption.includes("已入库"),
      captionHeight,
      kbdCount: document.querySelectorAll("kbd").length,
    };
  });
  expect(timelineGeometry.overlaps).toBe(0);
  expect(timelineGeometry.hasFollowedLegend).toBe(true);
  expect(timelineGeometry.hasSavedLegend).toBe(true);
  expect(timelineGeometry.captionHeight).toBeLessThan(28);
  expect(timelineGeometry.kbdCount).toBe(0);

  // 2. P1 #6: RelatedDrawer & ImportModal backdropFilter === "blur(4px)"
  await page.goto("/library");
  await expect(page.getByText("Counterfactual Ranking Analysis")).toBeVisible();

  // Open ImportModal ("添加论文")
  await page.getByRole("button", { name: "添加论文" }).click();
  const openDialog = page.locator("dialog[open]");
  await expect(openDialog).toBeVisible();
  const dialogBackdropFilter = await openDialog.evaluate(
    (el) => getComputedStyle(el, "::backdrop").backdropFilter,
  );
  expect(dialogBackdropFilter).toBe("blur(4px)");
  await page.keyboard.press("Escape");
  await expect(openDialog).toHaveCount(0);

  // Switch to card view and open RelatedDrawer ("引文脉络")
  await page.getByRole("button", { name: "卡片" }).click();
  await page.route("**/api/papers/p4-lib-paper/related", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        paperId: "p4-lib-paper",
        resolvedOpenAlexId: "W123456",
        references: [],
        citations: [],
        related: [],
      }),
    });
  });
  await page.locator('[data-open-related="p4-lib-paper"]').click();
  const relatedDrawer = page.getByRole("dialog", { name: "引文脉络" });
  await expect(relatedDrawer).toBeVisible();
  const relatedBackdropFilter = await page.evaluate(() => {
    const backdrop = [...document.querySelectorAll("div")].find((el) => {
      const s = getComputedStyle(el);
      return s.position === "fixed" && s.zIndex === "43";
    });
    return backdrop ? getComputedStyle(backdrop).backdropFilter : null;
  });
  expect(relatedBackdropFilter).toBe("blur(4px)");
  await page.keyboard.press("Escape");
  expect(await page.locator("kbd").count()).toBe(0);

  // 3. P2 #5: /scholars 合作图谱 0 overlap between ALL edge weight badges & scholar names
  await page.goto("/scholars?view=graph");
  await expect(page.locator('[data-scholar-graph-svg="true"]')).toBeVisible();
  const graphMetrics = await page.evaluate(() => {
    const badges = [
      ...document.querySelectorAll("[data-graph-edge-badge] rect"),
    ].map((el) => ({
      id: el.closest("[data-graph-edge-badge]")?.getAttribute("data-graph-edge-badge"),
      rect: el.getBoundingClientRect(),
    }));
    const labels = [
      ...document.querySelectorAll("[data-graph-node-label] rect"),
    ].map((el) => ({
      id: el.closest("[data-graph-node-label]")?.getAttribute("data-graph-node-label"),
      text: el.closest("[data-graph-node-label]")?.textContent?.trim(),
      rect: el.getBoundingClientRect(),
    }));
    const collisions: Array<{
      badge: string | null | undefined;
      label: string | undefined;
      ox: number;
      oy: number;
    }> = [];
    for (const b of badges) {
      for (const l of labels) {
        const ox = Math.max(
          0,
          Math.min(b.rect.right, l.rect.right) - Math.max(b.rect.left, l.rect.left),
        );
        const oy = Math.max(
          0,
          Math.min(b.rect.bottom, l.rect.bottom) - Math.max(b.rect.top, l.rect.top),
        );
        if (ox * oy > 0) {
          collisions.push({
            badge: b.id,
            label: l.text,
            ox: Number(ox.toFixed(2)),
            oy: Number(oy.toFixed(2)),
          });
        }
      }
    }
    return {
      badgeCount: badges.length,
      labelCount: labels.length,
      collisions,
      kbdCount: document.querySelectorAll("kbd").length,
    };
  });
  expect(graphMetrics.badgeCount).toBeGreaterThanOrEqual(6);
  expect(graphMetrics.labelCount).toBeGreaterThanOrEqual(6);
  expect(graphMetrics.collisions).toEqual([]);
  expect(graphMetrics.kbdCount).toBe(0);

  // 4. P2 #8: /scholars 刊会发文排行 & /triage 卡片头无重复刊会缩写前缀
  await page.goto("/scholars");
  const venueTable = page.getByRole("table", { name: "刊会发文排行" });
  await expect(venueTable).toBeVisible();
  await expect(venueTable).toContainText("LAK");
  await expect(venueTable).toContainText("AIED");
  await expect(venueTable).toContainText("领域顶会");
  await expect(venueTable).toContainText("领域顶刊");
  const venueTableText = await venueTable.innerText();
  expect(venueTableText).not.toContain("LAK 领域顶会");
  expect(venueTableText).not.toContain("AIED 领域顶会");
  expect(venueTableText).not.toContain("EDM 领域顶会");
  expect(venueTableText).not.toContain("JLA 领域顶刊");
  expect(await page.locator("kbd").count()).toBe(0);

  await page.goto("/triage");
  const storyCard = page.locator('[data-story-card="true"]').first();
  await expect(storyCard).toBeVisible();
  await expect(storyCard).toContainText("JLA · 2026");
  await expect(storyCard).toContainText("领域顶刊");
  const storyHeaderText = await storyCard
    .locator('[data-venue-bar="true"]')
    .innerText();
  expect(storyHeaderText).not.toContain("JLA 领域顶刊");
  expect(await page.locator("kbd").count()).toBe(0);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
