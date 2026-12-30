import { expect, test } from "@playwright/test";

test("offers the formal download for an Elsevier DOI from radar and reader", async ({
  page,
  request,
}) => {
  const doi = "10.1016/j.example.reader-cta";
  const title = "A Downloadable Institutional Example";
  const created = await request.post("/api/radar", {
    data: {
      title,
      doi,
      uniqueKey: `doi:${doi}`,
      authors: [],
      externalUrl: `https://doi.org/${doi}`,
      aiScore: 99,
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  let paperId: string | undefined;
  const attempts: Array<{ path: string; body: unknown }> = [];
  await page.route("**/api/papers/*/download", (route) => {
    attempts.push({
      path: new URL(route.request().url()).pathname,
      body: route.request().postDataJSON(),
    });
    return route.fulfill({
      status: 400,
      json: {
        error: { code: "INVALID_INPUT", message: "未获取到这篇论文的 PDF" },
      },
    });
  });
  try {
    await page.goto("/triage");
    const slide = page.locator('[data-active-slide="true"]');
    await expect(slide.getByRole("heading", { name: title })).toBeVisible();
    await expect(slide.getByText("可尝试获取 PDF")).toBeVisible();
    await slide.getByRole("button", { name: "下载 PDF 并阅读" }).click();
    await expect(page).toHaveURL(/\/reader\/[^/]+$/);
    paperId = new URL(page.url()).pathname.split("/").at(-1);
    await page.locator("[data-reader-more-btn]").click();
    await page.getByRole("menu").getByRole("button", { name: "获取 PDF", exact: true }).click();
    await expect
      .poll(() => attempts)
      .toEqual([
        { path: `/api/papers/${paperId}/download`, body: {} },
        { path: `/api/papers/${paperId}/download`, body: {} },
      ]);
  } finally {
    if (paperId) await request.delete(`/api/papers/import?id=${paperId}`);
    await request.post(`/api/radar/${id}/triage`, {
      data: { action: "dismiss" },
    });
  }
});

function buildMiniPdf(text: string): Buffer {
  const escaped = text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
  const stream = `BT\n/F1 13 Tf\n50 720 Td\n(${escaped}) Tj\nET\n`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n",
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += obj;
  }
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

test("default TikTok-style swipe feed, story anatomy, actions, responsive QA, and list mode toggle", async ({
  request,
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  let venueId: string | null = null;
  let directionId: string | null = null;
  const createdRadarIds: string[] = [];
  let savedPaperId: string | null = null;
  let uploadedPaperId: string | null = null;

  async function seedRadarItem(payload: Record<string, unknown>) {
    const res = await request.post("/api/radar", { data: payload });
    expect(res.status()).toBe(201);
    const created = await res.json();
    createdRadarIds.push(created.id);
    return created as { id: string; title: string; externalUrl: string };
  }

  try {
    const venue = await (
      await request.post("/api/venues", {
        data: {
          abbr: "M&D",
          fullName: "Open Research Series 8",
          kind: "journal",
          rankSystem: "cas",
          rankValue: "中科院一区",
          connectorType: "openalex",
          homeUrl: "https://example.org/ce",
        },
      })
    ).json();
    venueId = venue.id;

    const direction = await (
      await request.post("/api/directions", {
        data: {
          slug: "model-comparison",
          name: "测量与复现性",
          keywords: ["generative ai", "problem solving", "reasoning"],
        },
      })
    ).json();
    directionId = direction.id;
    const paper1 = await seedRadarItem({
      venueId: venue.id,
      uniqueKey: "title:swipe-story-1",
      title:
        "Measuring Retrieval Accuracy and Ranking Stability in Multilingual Search Logs",
      authors: ["Wei Chen", "Sample Author Two", "S. Patel", "L. Zhang"],
      publishedAt: "2026-03-14",
      abstract:
        "Search engines can improve average accuracy while losing recall for rare queries. We introduce a comparison model combining request latency, retrieval depth, and independent relevance judgments across three multilingual text collections. We repeat each measurement on a separate index and report the confidence interval for every collection.",
      externalUrl: "https://example.org/paper-1",
      oaPdfUrl: "https://example.org/paper-1.pdf",
      aiScore: 95,
      aiTldr:
        "分开检验热门查询与长尾查询的召回率\n做法：在动态图模型中联合建模查询耗时、检索深度与独立相关性判断，在三个公开多语种语料库上对比词项检索基线。\n发现：长尾查询的预测准确率提升 8.4%，且能提前两轮发现因索引变化导致的召回率下降。",
      aiTransferNote:
        "可直接迁移到检索系统复现实验，用独立验证集与交叉复核评估测量一致性。",
      matchedDirectionIds: [direction.id],
    });

    const paper2 = await seedRadarItem({
      venueId: venue.id,
      uniqueKey: "title:swipe-story-2",
      title: "Tracing Query Rewriting Steps Across Open-Ended Problem Solving",
      authors: ["Hana Sato", "David Kim", "R. Liu"],
      publishedAt: "2026-02-20",
      abstract:
        "Evaluating only final answers misses the exact step where conceptual breakdowns emerge. We pair step-level problem-solving logs with annotator labels to detect early reasoning drift.",
      externalUrl: "https://example.org/paper-2",
      aiScore: 74,
      aiTldr:
        "用步骤级日志定位查询改写的首个错误拐点\n做法：结合检索过程日志与人工相关性标注，训练步骤级过程奖励模型识别语义漂移。\n发现：相比仅看最终答案，步骤级诊断对新查询改写错误的召回率提高 19.2%。",
      aiTransferNote:
        "适合作为你文档索引模块的过程诊断基线，用来对比端到端与分步标注的误差来源。",
      matchedDirectionIds: [direction.id],
    });

    await seedRadarItem({
      venueId: venue.id,
      uniqueKey: "title:swipe-low-3",
      title: "Campus Energy Forecasting with Seasonal Baselines",
      authors: ["Alex Rivera"],
      publishedAt: "2026-01-12",
      abstract: "A brief comparison of seasonal forecasting baselines.",
      externalUrl: "https://example.org/paper-3",
      aiScore: 42,
      aiTldr: "论文关注“校园能耗预测”。",
      aiTransferNote: "与当前研究无直接关联",
      matchedDirectionIds: [],
    });

    // 1. Desktop 1440x900 visual QA & default Swipe Feed check
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/triage");

    // Zero kbd / shortcuts anywhere and NO manual 刷新前沿 button
    await expect(page.locator("kbd")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /刷新前沿/ }),
    ).toHaveCount(0);

    // Default view mode is 刷流
    await expect(
      page.getByRole("button", { name: "刷流", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-swipe-feed="true"]')).toBeVisible();
    await expect(page.locator('[data-feed-counter="true"]')).toHaveText("1 / 2");

    // Verify V4 scholarly paper card anatomy on Slide 1 (Original English Title as primary hero)
    const activeSlide = page.locator('[data-active-slide="true"]');
    await expect(activeSlide).toContainText("M&D");
    await expect(activeSlide.locator('[data-venue-badge="true"]').locator("..")).toHaveAttribute("title", "Open Research Series 8");
    await expect(activeSlide).toContainText("中科院一区");
    await expect(activeSlide).toContainText("2026-03-14");
    await expect(activeSlide).toContainText("测量与复现性");
    await expect(activeSlide.locator('[data-venue-bar="true"]')).not.toContainText(/\b95\b/);
    await expect(activeSlide).toContainText("免费全文");
    await expect(
      activeSlide.getByRole("heading", {
        level: 2,
        name: paper1.title,
      }),
    ).toBeVisible();
    await expect(
      activeSlide.getByRole("button", { name: /Wei Chen/ }),
    ).toBeVisible();
    await expect(activeSlide).toContainText("一句话看懂");
    await expect(activeSlide).toContainText("分开检验热门查询与长尾查询的召回率");
    await expect(activeSlide).toContainText("对你的启发");

    // English abstract is directly visible and expands/collapses cleanly
    await expect(
      activeSlide.getByText("comparison model combining request latency"),
    ).toBeVisible();
    const abstractBtn = activeSlide.getByRole("button", {
      name: "展开完整摘要",
    });
    await expect(abstractBtn).toHaveAttribute("aria-expanded", "false");
    await abstractBtn.click();
    await expect(
      activeSlide.getByRole("button", { name: "收起摘要" }),
    ).toHaveAttribute("aria-expanded", "true");
    await activeSlide.getByRole("button", { name: "收起摘要" }).click();

    // Verify storyCard has a valid non-"none" boxShadow (fixed invalid light-dark() shadow)
    const cardShadow = await activeSlide
      .locator('[data-story-card="true"]')
      .evaluate((el) => getComputedStyle(el).boxShadow);
    expect(cardShadow).not.toBe("none");

    // Capture 1440x900 desktop screenshot (light mode)
    await page.screenshot({
      path: testInfo.outputPath("swipe-1440x900.png"),
      animations: "disabled",
    });

    // Check 1280x800 viewport fits cleanly with zero horizontal overflow & single-row toolbar
    await page.setViewportSize({ width: 1280, height: 800 });
    const desktopMetrics = await page.evaluate(() => {
      const header = document.querySelector("header.toolbar");
      const slide = document.querySelector('[data-active-slide="true"]');
      const card = slide?.querySelector("article");
      const slideRect = slide?.getBoundingClientRect();
      const cardRect = card?.getBoundingClientRect();
      return {
        docOverflow: document.documentElement.scrollWidth > innerWidth,
        headerHeight: header?.getBoundingClientRect().height ?? 0,
        cardFitsInsideSlide:
          Boolean(slideRect && cardRect) &&
          cardRect!.top >= slideRect!.top - 1 &&
          cardRect!.bottom <= slideRect!.bottom + 1,
      };
    });
    expect(desktopMetrics.docOverflow).toBe(false);
    expect(desktopMetrics.headerHeight).toBeLessThanOrEqual(64);
    expect(desktopMetrics.cardFitsInsideSlide).toBe(true);

    await page.screenshot({
      path: testInfo.outputPath("swipe-1280x800.png"),
      animations: "disabled",
    });

    // 2. Test "问这篇" dispatches folio:ask-paper CustomEvent cleanly
    await page.evaluate(() => {
      window.addEventListener(
        "folio:ask-paper",
        (ev) => {
          const custom = ev as CustomEvent;
          (window as unknown as Record<string, unknown>).__askedPaper =
            custom.detail;
        },
        { once: true },
      );
    });
    await activeSlide.getByRole("button", { name: "问这篇" }).click();
    const askedDetail = await page.evaluate(
      () => (window as unknown as Record<string, unknown>).__askedPaper,
    );
    expect(askedDetail).toMatchObject({
      id: paper1.id,
      title: paper1.title,
      venue: "M&D",
      year: "2026",
      externalUrl: paper1.externalUrl,
    });
    // folio:ask-paper opens Folio 助手 with the focused paper banner; close it before continuing swipe actions
    await expect(
      page.getByRole("region", { name: "正在讨论这篇论文" }),
    ).toBeVisible();
    await page.getByLabel("关闭助手").click();
    await expect(page.locator("aside.inspector")).toHaveCount(0);

    // 3. Test "收藏" saves + Undo removes + re-save persists in /library and advances to Paper 2
    await activeSlide.getByRole("button", { name: "先收藏" }).click();
    await page
      .getByRole("button", { name: "★★ 重点参考", exact: true })
      .click();
    await expect(
      page.getByText("已收藏 · ★★ 重点参考，已移出待看"),
    ).toBeVisible();
    await page.getByRole("button", { name: "撤销" }).click();
    await expect(page.getByText("已撤销")).toBeVisible();
    await expect(
      page.locator('[data-active-slide="true"]').getByRole("heading", {
        level: 2,
        name: paper1.title,
      }),
    ).toBeVisible();
    expect(await (await request.get("/api/papers")).json()).toHaveLength(0);

    // 4. Test desktop ↓ / ↑ navigation buttons across Slide 1 <-> Slide 2
    await page.getByRole("button", { name: "下一篇" }).click();
    await expect(page.locator('[data-feed-counter="true"]')).toHaveText("2 / 2");
    await expect(
      page.locator('[data-active-slide="true"]').getByRole("heading", {
        level: 2,
        name: paper2.title,
      }),
    ).toBeVisible();
    await expect(activeSlide.locator('[data-venue-bar="true"]')).not.toContainText(/\b74\b/);
    await expect(activeSlide.getByRole("button", { name: "上传 PDF 并阅读" })).toBeVisible();

    await page.getByRole("button", { name: "上一篇" }).click();
    await expect(page.locator('[data-feed-counter="true"]')).toHaveText("1 / 2");

    // The counter changes at the midpoint. Wait for the actual snap before
    // opening the rating popover, which dismisses on any outside scroll.
    await expect.poll(() => activeSlide.evaluate((el) => el.parentElement!.scrollTop)).toBe(0);

    // Save Paper 1 permanently -> advances smoothly to Paper 2 (1 / 1)
    const saveResp = page.waitForResponse(
      (r) => r.url().endsWith("/triage") && r.request().method() === "POST",
    );
    await page
      .locator('[data-active-slide="true"]')
      .getByRole("button", { name: "先收藏" })
      .click();
    await page
      .getByRole("button", { name: "★★ 重点参考", exact: true })
      .click();
    const saveJson = await (await saveResp).json();
    savedPaperId = saveJson.undoPaperId ?? null;
    await expect(
      page.locator('[data-active-slide="true"]').getByRole("heading", {
        level: 2,
        name: paper2.title,
      }),
    ).toBeVisible();

    // Scrolling a bottom action into view must not snap the feed to its
    // neighbor and leave the action inert. Reproduce start alignment directly.
    const dismiss = activeSlide.getByRole("button", { name: "不感兴趣" });
    expect(await dismiss.evaluate((button) => {
      button.scrollIntoView({ block: "start", behavior: "instant" });
      const track = button.closest("[data-swipe-slide]")!.parentElement!.getBoundingClientRect();
      const bounds = button.getBoundingClientRect();
      return bounds.top >= track.top && bounds.bottom <= track.bottom;
    })).toBe(true);
    await expect(activeSlide).toHaveAttribute("data-paper-id", paper2.id);

    // 5. Test "不感兴趣" dismisses + auto-advances to Completion Slide + Undo restores
    await page
      .locator('[data-active-slide="true"]')
      .getByRole("button", { name: "不感兴趣" })
      .click();
    await expect(page.locator('[data-completion-slide="true"]')).toHaveAttribute(
      "data-active-slide",
      "true",
      { timeout: 5_000 },
    );
    await expect(page.getByText("已移到「不看了」")).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "当前高相关精选已看完" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "已自动过滤 1 篇低相关论文 · 展开查看",
      }),
    ).toBeVisible();

    await page.screenshot({
      path: testInfo.outputPath("swipe-completion-1280x800.png"),
      animations: "disabled",
    });

    // Undo restores Paper 2 and focuses it
    await page.getByRole("button", { name: "撤销" }).click();
    await expect(page.getByText("已撤销")).toBeVisible();
    await expect(
      page.locator('[data-active-slide="true"]').getByRole("heading", {
        level: 2,
        name: paper2.title,
      }),
    ).toBeVisible();
    await expect(page.locator('[data-feed-counter="true"]')).toHaveText("1 / 1");

    // 6. Mobile 390x844 responsive check (light & dark, zero horizontal overflow & card fits cleanly)
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByLabel("展开导航栏")).toBeVisible();
    await expect(
      page.locator('[data-active-slide="true"]').getByRole("heading", {
        level: 2,
        name: paper2.title,
      }),
    ).toBeVisible();
    const mobileMetrics = await page.evaluate(() => {
      const slide = document.querySelector('[data-active-slide="true"]');
      const stage = slide?.firstElementChild;
      const slideRect = slide?.getBoundingClientRect();
      const stageRect = stage?.getBoundingClientRect();
      return {
        docOverflow: document.documentElement.scrollWidth > innerWidth,
        stageFitsInsideSlide:
          Boolean(slideRect && stageRect) &&
          stageRect!.top >= slideRect!.top - 1 &&
          stageRect!.bottom <= slideRect!.bottom + 1,
      };
    });
    expect(mobileMetrics.docOverflow).toBe(false);
    expect(mobileMetrics.stageFitsInsideSlide).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("swipe-mobile-390x844-light.png"),
      animations: "disabled",
    });

    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({
      path: testInfo.outputPath("swipe-mobile-390x844-dark.png"),
      animations: "disabled",
    });

    // Back to desktop light mode
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
    await expect(
      page.locator('[data-active-slide="true"]').getByRole("heading", {
        level: 2,
        name: paper2.title,
      }),
    ).toBeVisible();

    // 7. Test 1-click "传 PDF 读" upload -> opens /reader/{id}
    await page.getByLabel("选择本地 PDF 并阅读").setInputFiles({
      name: "tracing-reasoning.pdf",
      mimeType: "application/pdf",
      buffer: buildMiniPdf("Tracing Query Rewriting through Feedback Signals"),
    });
    await expect(page).toHaveURL(/\/reader\/.+/, { timeout: 15_000 });
    uploadedPaperId = new URL(page.url()).pathname.split("/reader/")[1]!;
    await expect(page.locator('[data-pdf-page="1"]')).toContainText(
      "Tracing Query Rewriting",
      { timeout: 15_000 },
    );

    // 8. Reader preserves validated source back link -> returns cleanly to /triage, then open /library
    const backLink = page.getByRole("link", { name: "待审阅" });
    await expect(backLink).toBeVisible();
    await backLink.click();
    await expect(page).toHaveURL(/\/triage$/);

    await page.getByRole("link", { name: /我的文献/ }).click();
    await expect(page).toHaveURL(/library$/);
    await expect(page.getByText(paper1.title)).toBeVisible();
    await expect(page.getByText(paper2.title)).toBeVisible();

    // 9. Switch back to /triage: check 已收藏 tab in 刷流 mode (filled crimson heart + 去精读), then 列表 toggle + localStorage persistence
    await page.getByRole("link", { name: /待审阅/ }).click();
    await expect(page).toHaveURL(/triage$/);

    await page.getByRole("button", { name: "已收藏", exact: true }).click();
    await expect(page.locator('[data-swipe-feed="true"]')).toBeVisible();
    await expect(
      page
        .locator('[data-active-slide="true"]')
        .getByRole("button", { name: "已收藏 ★★" }),
    ).toBeVisible();
    await expect(
      page
        .locator('[data-active-slide="true"]')
        .getByRole("button", { name: "打开阅读器" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "列表", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "列表", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");

    // Reload and verify 列表 mode persisted in localStorage
    await page.reload();
    await expect(
      page.getByRole("button", { name: "列表", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");

    // Check 已收藏 tab in list mode shows both saved papers & filter popover works
    await page.getByRole("button", { name: "已收藏", exact: true }).click();
    await expect(page.locator('[data-triage-queue="true"] li')).toHaveCount(2);

    // List cards show the crisp story headline instead of flattened 做法/发现 text
    const listQueue = page.locator('[data-triage-queue="true"]');
    await expect(listQueue).toContainText("分开检验热门查询与长尾查询的召回率");
    await expect(listQueue).toContainText("用步骤级日志定位查询改写的首个错误拐点");
    await expect(listQueue).not.toContainText("做法：");
    await expect(listQueue).not.toContainText("发现：");

    // Detail decision card renders V4 "一句话看懂" and "对你的启发" cleanly
    await listQueue.getByText(paper1.title, { exact: true }).click();
    const decisionCard = page.getByRole("region", { name: "论文要点" });
    await expect(decisionCard).toContainText("一句话看懂");
    await expect(decisionCard).toContainText("分开检验热门查询与长尾查询的召回率");
    await expect(decisionCard).toContainText("对你的启发");
    await expect(decisionCard).toContainText("可直接迁移到检索系统复现实验");
    await expect(decisionCard).not.toContainText("做法：");
    await expect(decisionCard).not.toContainText("发现：");

    await page.getByRole("button", { name: "筛选" }).click();
    await page.getByRole("button", { name: "测量与复现性" }).click();
    await page.getByRole("button", { name: "仅高相关必看（80 分以上）" }).click();
    await expect(page.locator('[data-triage-queue="true"] li')).toHaveCount(1);
    await page.getByRole("button", { name: "筛选", exact: true }).click();
    await page.getByRole("button", { name: "重置筛选" }).click();
    await expect(page.locator('[data-triage-queue="true"] li')).toHaveCount(2);

    // Search works in list mode
    await page.getByLabel("搜索论文").fill("Tracing");
    await expect(page.locator('[data-triage-queue="true"] li')).toHaveCount(1);
    await page.getByLabel("搜索论文").fill("");

    // Switch back to 刷流 mode
    await page.getByRole("button", { name: "刷流", exact: true }).click();
    await expect(page.locator('[data-swipe-feed="true"]')).toBeVisible();
    // Unmount the live feed before removing its PDF. Discovery starts as
    // soon as swipe mode returns and may still be loading the attachment.
    await page.goto("about:blank");
  } finally {
    // Clean up shared in-memory workspace even on mid-test failure
    const paperIdsToDelete = new Set<string>();
    if (uploadedPaperId) paperIdsToDelete.add(uploadedPaperId);
    if (savedPaperId) paperIdsToDelete.add(savedPaperId);
    try {
      const papersRes = await request.get("/api/papers");
      if (papersRes.ok()) {
        const allPapers = (await papersRes.json()) as Array<{
          id: string;
          radarItemId?: string | null;
        }>;
        for (const p of allPapers) {
          if (p.radarItemId && createdRadarIds.includes(p.radarItemId)) {
            paperIdsToDelete.add(p.id);
          }
        }
      }
    } catch {
      // Best-effort discovery of leaked papers
    }
    for (const id of paperIdsToDelete) {
      await request.delete(`/api/papers/import?id=${id}`).catch(() => {});
    }
    for (const id of createdRadarIds) {
      await request
        .post(`/api/radar/${id}/triage`, {
          data: { action: "dismiss" },
        })
        .catch(() => {});
    }
    if (directionId) {
      await request.delete("/api/directions/" + directionId).catch(() => {});
    }
    if (venueId) {
      await request.delete("/api/venues/" + venueId).catch(() => {});
    }
    await request.delete("/api/steward/chat").catch(() => {});
  }
  expect(errors).toEqual([]);
});
