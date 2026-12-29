import { expect, test } from "@playwright/test";

import { buildFixturePdf } from "../fixtures/reader-pdf";
import { waitForSelectionToolbar } from "./reader-selection";

test("hands one article from the regular browser to a verified PDF attachment", async ({
  page,
  request,
  context,
}) => {
  const title = "Example Methods for Measurement Reliability";
  const doi = "10.1000/reader-handoff";
  const imported = await request.post("/api/papers/import", {
    data: { title, doi, lookupRemote: false },
  });
  expect(imported.status()).toBe(201);
  const { paper } = await imported.json();
  try {
    await page.goto(`/reader/${paper.id}`);
    await page.getByText("通过机构下载本篇").click();
    await expect(
      page.getByText("机构访问状态以校方页面显示为准，本篇 PDF 尚未核对。"),
    ).toBeVisible();
    const portal = "https://library.example.test/resources?database=sample";
    await context.route(portal, (route) =>
      route.fulfill({ body: "Public institution portal" }),
    );
    await page.getByLabel("学校图书馆公开资源入口").fill(portal);
    const [tab] = await Promise.all([
      context.waitForEvent("page"),
      page.getByRole("button", { name: "打开机构入口" }).click(),
    ]);
    await expect(tab.getByText("Public institution portal")).toBeVisible();
    await tab.close();
    await expect(page.getByText(doi, { exact: true })).toBeVisible();

    const file = page.getByLabel("选择浏览器下载的论文 PDF");
    await file.setInputFiles({
      name: "wrong.pdf",
      mimeType: "application/pdf",
      buffer: buildFixturePdf(["Wrong paper", "References"]),
    });
    await expect(
      page.getByText(
        "无法确认下载的 PDF 属于这篇论文。请核对文件后在阅读器中选择「上传本地 PDF」。",
      ),
    ).toBeVisible();
    await file.setInputFiles({
      name: "article.pdf",
      mimeType: "application/pdf",
      buffer: buildFixturePdf([title, "An example paper."]),
    });
    await expect(page.getByText("本篇 PDF 已核对")).toBeVisible();
  } finally {
    await request.delete(`/api/papers/import?id=${paper.id}`);
  }
});

test("read a three-zone PDF, navigate bookmarks and search, save crops and notes, and export", async ({
  context,
  page,
  request,
}, testInfo) => {
  test.setTimeout(60_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  const fixturePdf = buildFixturePdf([
    "Measurement Reliability under Controlled Conditions. We compare repeated measurements across settings with a synthetic benchmark.",
    "Experiments and Ablations. Repeated measurements show that the method agrees with the reference on the synthetic benchmark.",
    "Methods and architecture.",
    "Research evaluation.",
    "Participants and sample.",
    "Validity and replication.",
    "Appendix: reproducibility checklist.",
  ]);

  let importedPaperId: string | null = null;

  try {
    // 1. Open Library & add a paper with local PDF upload
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/library");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "我的文献",
    );
    await expect(page.locator("kbd")).toHaveCount(0);
    await page.getByRole("button", { name: "添加论文" }).first().click();

    const dialog = page.getByRole("dialog", { name: "添加论文" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "上传本地 PDF" }).click();

    await dialog.getByLabel("选择本地 PDF 文件").setInputFiles({
      name: "sample-reliability.pdf",
      mimeType: "application/pdf",
      buffer: fixturePdf,
    });
    await dialog.getByText("补充信息（一般不用填）").click();
    await dialog
      .getByLabel("论文标题")
      .fill("Measurement Reliability in an Example Benchmark");
    await dialog.getByLabel("论文作者").fill("Sample Author One, Sample Author Two");

    const importRespPromise = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/papers/import") &&
        r.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "先保存" }).click();
    const importResp = await importRespPromise;
    expect(importResp.status()).toBe(201);
    const importJson = await importResp.json();
    importedPaperId = importJson.paper.id;
    expect(importJson.parsedPagesCount).toBe(7);

    // 2. Verify Library list shows the imported paper with PDF Ready status
    const importedRow = page.locator(`[data-library-row="${importedPaperId}"]`);
    await expect(importedRow).toBeVisible();
    await expect(
      importedRow.getByRole("link", {
        name: "Measurement Reliability in an Example Benchmark",
      }),
    ).toBeVisible();
    await expect(importedRow.getByText("已有 PDF")).toBeVisible();
    await expect(
      importedRow.locator('[title="PDF 已就绪 · 7 页"]'),
    ).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("library.png") });

    // 3. Open immersive Reader
    await page
      .getByRole("link", { name: "精读", exact: true })
      .and(page.locator(`a[href="/reader/${importedPaperId}"]`))
      .click();
    await expect(page).toHaveURL(new RegExp(`/reader/${importedPaperId}$`));
    await expect(page.locator("kbd")).toHaveCount(0);

    // Verify PDF.js renders both pages + selectable TextLayer
    const page1 = page.locator('[data-pdf-page="1"]');
    const page2 = page.locator('[data-pdf-page="2"]');
    await expect(page.getByRole("tab", { name: "结构化笔记" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("button", { name: "左栏" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(page1).toBeVisible();
    await expect(page2).toBeVisible();
    await expect(page1).toContainText("Measurement Reliability", {
      timeout: 15_000,
    });
    await expect(page2).toContainText("Repeated measurements", {
      timeout: 15_000,
    });

    // Verify auto fit-width renders cleanly without horizontal overflow on 1280x800
    const overflowInfo = await page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>(
        '[aria-label="PDF 阅读区"]',
      );
      if (!pane) return null;
      return {
        scrollWidth: pane.scrollWidth,
        clientWidth: pane.clientWidth,
      };
    });
    expect(overflowInfo).not.toBeNull();
    expect(overflowInfo!.scrollWidth).toBeLessThanOrEqual(
      overflowInfo!.clientWidth + 2,
    );

    // Verify live toolbar page indicator tracks scrolling to page 2 via IntersectionObserver
    await expect(page.getByLabel("当前页码")).toHaveValue("1");
    await page2.scrollIntoViewIfNeeded();
    await expect(page.getByLabel("当前页码")).toHaveValue("2", {
      timeout: 5_000,
    });
    await page1.scrollIntoViewIfNeeded();
    await expect(page.getByLabel("当前页码")).toHaveValue("1", {
      timeout: 5_000,
    });

    await expect(page.getByLabel("阅读状态").locator("option")).toHaveText([
      "未读",
      "精读中",
      "已读",
      "归档",
    ]);
    await page.getByLabel("阅读状态").selectOption("reading");
    await expect(page.getByLabel("阅读状态")).toHaveValue("reading");

    await page.getByRole("button", { name: "左栏" }).click();
    const drawer = page.getByRole("complementary", { name: "PDF 导航与标注" });
    await expect(drawer).toBeVisible();
    await drawer.getByRole("tab", { name: "目录" }).click();
    // Verify monotonic outline indentation: nested child ("Experiments") is strictly right of top-level parent ("Introduction")
    const introBox = await drawer
      .getByRole("button", { name: "Introduction" })
      .boundingBox();
    const expBox = await drawer
      .getByRole("button", { name: "Experiments" })
      .boundingBox();
    expect(introBox).not.toBeNull();
    expect(expBox).not.toBeNull();
    expect(expBox!.x).toBeGreaterThanOrEqual(introBox!.x + 12);
    await drawer.getByRole("button", { name: "收起子目录" }).click();
    await expect(
      drawer.getByRole("button", { name: "Experiments" }),
    ).toHaveCount(0);
    await drawer.getByRole("button", { name: "展开子目录" }).click();
    await drawer.getByRole("button", { name: "Experiments" }).click();
    await expect(page.getByLabel("当前页码")).toHaveValue("2");
    await expect(
      drawer.getByRole("button", { name: "Experiments" }),
    ).toHaveAttribute("aria-current", "location");

    await drawer.getByRole("tab", { name: "缩略图" }).click();
    await expect(
      drawer
        .getByRole("button", { name: "第 1 页", exact: true })
        .locator("canvas"),
    ).toBeVisible();
    await expect(
      drawer
        .getByRole("button", { name: "第 7 页", exact: true })
        .locator("canvas"),
    ).toHaveCount(0);
    await drawer.getByRole("tab", { name: "全文搜索" }).click();
    await drawer.getByRole("searchbox").fill("reproducibility checklist");
    await expect(drawer.getByText("第 1 / 1 处")).toBeVisible();
    const page7 = page.locator('[data-pdf-page="7"]');
    await expect(page7.locator("canvas")).toHaveCount(0);
    await drawer
      .getByRole("button", { name: /第 7 页.*reproducibility checklist/ })
      .click();
    await expect(page.getByLabel("当前页码")).toHaveValue("7");
    await expect(page7.locator('[data-rect-pulse="exact"]')).toBeVisible();
    await expect(page7).toContainText("reproducibility checklist");
    await expect(page1.locator("canvas")).toHaveCount(0);
    await drawer.getByRole("searchbox").clear();
    await drawer.getByRole("tab", { name: "目录" }).click();
    await drawer.getByRole("button", { name: "Introduction" }).click();
    await expect(page1).toContainText("Measurement Reliability");

    // 4. Generate structured AI summary & inspect research insights
    await page.getByRole("tab", { name: "AI 精读助手" }).click();
    await page
      .getByRole("button", { name: "生成 AI 摘要", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "一句话结论" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "精读建议" })).toBeVisible();

    await page.getByRole("tab", { name: "对研究的启发" }).click();
    await expect(page.getByRole("heading", { name: "迁移锚点" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "边界条件与验证实验" })).toBeVisible();

    // 5. Create a highlight via real text selection in Page 1's PDF.js TextLayer
    const selectFirstSpan = () =>
      page.evaluate(() => {
        const span = document.querySelector('[data-pdf-page="1"] [class*="textLayer"] span');
        if (!span || !span.firstChild) {
          throw new Error("PDF.js TextLayer span not found on page 1");
        }
        const range = document.createRange();
        range.selectNodeContents(span);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        const pageCard = document.querySelector('[data-pdf-page="1"]');
        pageCard?.firstElementChild?.dispatchEvent(
          new MouseEvent("mouseup", { bubbles: true, cancelable: true }),
        );
      });

    await selectFirstSpan();
    const popover = page.locator('[data-selection-popover="true"]');
    await expect(popover).toBeVisible();
    // 1-click highlight bead immediately saves highlight and remembers color ("方法设计")
    await waitForSelectionToolbar(page);
    await popover.getByRole("button", { name: /方法设计/ }).click();
    await expect(popover).toHaveCount(0);
    await expect(
      page.locator('[data-pdf-page="1"] [aria-label^="查看高亮："]').first(),
    ).toBeVisible();

    // Re-select and click "摘录到笔记" (uses remembered color "方法设计")
    await selectFirstSpan();
    await expect(popover).toBeVisible();
    await waitForSelectionToolbar(page);
    await popover
      .getByRole("button", { name: "摘录到笔记", exact: true })
      .click();
    await expect(page.getByLabel("论文笔记")).toHaveValue(/p\.1 · 方法设计/);
    const quoteCard = page.getByRole("article").filter({ hasText: "方法设计" });
    await quoteCard.getByRole("button", { name: "[p.1 ↗]" }).click();
    await expect(
      page1.locator('[data-rect-pulse="exact"]').first(),
    ).toBeVisible();

    // 6. Ask a Q&A question and click [p.2] citation jump chip
    await page.getByRole("tab", { name: "AI 精读助手" }).click();
    await page.getByRole("tab", { name: "问论文" }).click();
    await page
      .getByLabel("向论文提问")
      .fill("What do repeated measurement experiments show?");
    await page.getByRole("button", { name: "发送追问" }).click();

    const citeJump = page.locator('button[title="跳转到第 2 页"]').first();
    await expect(citeJump).toBeVisible();
    await citeJump.click();
    await expect(page.getByText("已定位到第 2 页")).toBeVisible();

    await page.screenshot({ path: testInfo.outputPath("reader.png") });

    // 7. Crop from the HiDPI canvas, then use the note and annotation index to jump back.
    await page.getByRole("button", { name: "上一页", exact: true }).click();
    await expect(page.getByLabel("当前页码")).toHaveValue("1");
    await expect(page1.locator('[data-rect-pulse="page"]')).toBeVisible();
    await page.getByRole("button", { name: "框选截图" }).click();
    await expect(
      page.getByRole("button", { name: "框选截图" }),
    ).toHaveAttribute("aria-pressed", "true");
    const bounds = (await page1.boundingBox())!;
    await page.mouse.move(bounds.x + 65, bounds.y + 100);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 186, bounds.y + 175, { steps: 6 });
    await page.mouse.up();
    const insert = page.getByRole("button", { name: "插入笔记", exact: true });
    await expect(insert).toBeVisible();
    await expect(page.locator('[data-popover-mode="crop"]')).toBeInViewport({
      ratio: 1,
    });
    const upload = page.waitForResponse(
      (response) =>
        response.url().endsWith("/highlights/area") &&
        response.request().method() === "POST",
    );
    await waitForSelectionToolbar(page);
    await insert.click();
    const clipResponse = await upload;
    expect(clipResponse.status()).toBe(201);
    const clip = await clipResponse.json();
    expect(clip.kind).toBe("area");
    const clipCard = page.getByRole("article").filter({ hasText: "图表剪藏" });
    await expect(clipCard.getByRole("img")).toBeVisible();
    await clipCard.getByRole("button", { name: "[p.1 ↗]" }).click();
    const pulse = page1.locator('[data-rect-pulse="exact"]');
    await expect(pulse).toBeVisible();
    const [clipRect] = clip.rects;
    const pulseRect = await pulse.evaluate((element) => ({
      x: Number.parseFloat(element.style.left) / 100,
      y: Number.parseFloat(element.style.top) / 100,
      width: Number.parseFloat(element.style.width) / 100,
      height: Number.parseFloat(element.style.height) / 100,
    }));
    for (const key of ["x", "y", "width", "height"] as const)
      expect(pulseRect[key]).toBeCloseTo(clipRect[key]);
    await expect(pulse).toHaveCount(0, { timeout: 3500 });
    await clipCard.getByRole("img").click();
    await expect(
      page.getByRole("button", { name: "适应宽度" }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(pulse).toBeVisible();
    await page.getByRole("button", { name: "适应宽度" }).click();
    await drawer.getByRole("tab", { name: "标注索引" }).click();
    await drawer.getByRole("button", { name: "图表剪藏", exact: true }).click();
    await expect(drawer.getByRole("img")).toBeVisible();
    await drawer.getByRole("button", { name: "[p.1 ↗]" }).click();
    await expect(pulse).toBeVisible();

    // 8. Append a template, autosave, reload, and verify all export formats.
    await page.getByRole("button", { name: "精读三问" }).click();
    await expect(page.getByLabel("论文笔记")).toHaveValue(
      /clip:.*研究背景与痛点/s,
    );
    await page.getByRole("button", { name: "把划线和摘要汇总到笔记" }).click();
    const editor = page.getByLabel("论文笔记");
    await expect(editor).toHaveValue(/汇总：AI 摘要/);
    await expect(editor).toHaveValue(/汇总：PDF 高亮与批注/);

    await editor.fill(
      (await editor.inputValue()) +
        "\n\n## 我的行动项\n- 复现测量一致性指标\n",
    );
    await expect(page.getByText("已自动保存")).toBeVisible();
    await page.reload();
    // Citation preview leaves the saved panel unchanged. Wait for position
    // restoration before opening the notes that were saved during preview.
    await expect(page1).toBeVisible();
    await page.getByRole("tab", { name: "结构化笔记" }).click();
    await expect(page.getByLabel("论文笔记")).toBeVisible();
    await expect(page.getByLabel("论文笔记")).toHaveValue(
      /复现测量一致性指标/,
    );
    await expect(page.getByLabel("论文笔记")).toHaveValue(/精读三问/);
    await page.locator("[data-reader-more-btn]").click();
    const downloading = page.waitForEvent("download");
    await page.getByRole("link", { name: "导出 Obsidian .md" }).click();
    expect((await downloading).suggestedFilename()).toMatch(/\.md$/);
    const obsidian = await request.get(
      `/api/papers/${importedPaperId}/export?format=obsidian`,
    );
    expect(obsidian.ok()).toBe(true);
    expect(await obsidian.text()).toContain("## 图表与公式剪藏");
    await expect(page.locator("kbd")).toHaveCount(0);

    // Verify exports via API
    const mdExport = await request.get(
      `/api/papers/${importedPaperId}/export?format=md`,
    );
    expect(mdExport.status()).toBe(200);
    const mdText = await mdExport.text();
    expect(mdText).toContain("Measurement Reliability in an Example Benchmark");
    expect(mdText).toContain("复现测量一致性指标");
    expect(mdText).toContain("PDF 高亮与批注");

    const bibExport = await request.get(
      `/api/papers/${importedPaperId}/export?format=bib`,
    );
    expect(bibExport.status()).toBe(200);
    const bibText = await bibExport.text();
    expect(bibText).toContain("Measurement Reliability in an Example Benchmark");
    expect(bibText).toContain("Sample Author One and Sample Author Two");

    await page.locator("[data-reader-more-btn]").click();
    await page
      .getByRole("button", { name: "复制 BibTeX", exact: true })
      .click();
    await expect(page.getByText("BibTeX 已复制")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      bibText,
    );

    expect(errors, "Browser console and uncaught page errors").toEqual([]);
  } finally {
    // Keep shared :memory: E2E server clean for triage.spec.ts & workspace.spec.ts
    if (importedPaperId) {
      const row = await request.get(
        `/api/papers/${importedPaperId}/highlights`,
      );
      if (row.ok()) {
        for (const highlight of await row.json()) {
          await request.delete(
            `/api/papers/${importedPaperId}/highlights/${highlight.id}`,
          );
        }
      }
      await request.delete(`/api/papers/import?id=${importedPaperId}`);
    }
  }
});
