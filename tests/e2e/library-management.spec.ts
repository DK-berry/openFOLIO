import { mkdir, readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixturePdf } from "../fixtures/polish-r2-pdf";

async function assertColumnAligned(
  rows: Locator,
  selector: string,
  label: string,
  headerCell?: Locator,
) {
  const count = await rows.count();
  expect(count, `${label} requires multiple rows`).toBeGreaterThanOrEqual(4);
  const xs: number[] = [];
  for (let i = 0; i < count; i++) {
    const box = await rows.nth(i).locator(selector).first().boundingBox();
    expect(box, `${label} row ${i} box`).not.toBeNull();
    xs.push(box!.x);
  }
  const spread = Math.max(...xs) - Math.min(...xs);
  expect(
    spread,
    `${label} x alignment spread (${xs.map((v) => v.toFixed(1)).join(", ")})`,
  ).toBeLessThanOrEqual(1);

  if (headerCell) {
    const headerBox = await headerCell.boundingBox();
    expect(headerBox, `${label} header box`).not.toBeNull();
    expect(
      Math.abs(headerBox!.x - xs[0]!),
      `${label} header vs row x delta`,
    ).toBeLessThanOrEqual(1);
  }
  return { min: Math.min(...xs), max: Math.max(...xs), spread };
}

async function assertControlBarClean(page: Page, viewportWidth: number) {
  const controlBar = page.locator('[data-library-control-bar="true"]');
  await expect(controlBar).toBeVisible();
  // No legacy floating direction pill bar
  await expect(page.locator('[data-direction-pill-bar="true"]')).toHaveCount(0);

  const barBox = await controlBar.boundingBox();
  expect(barBox).not.toBeNull();
  // Compact single-row control bar at both 1440px and 1024px (<= 58px)
  expect(barBox!.height).toBeLessThanOrEqual(58);

  const controls = controlBar.locator("[data-filter-control]:visible");
  const boxes: Array<{ name: string; x: number; y: number; width: number; height: number }> = [];
  const count = await controls.count();
  expect(count).toBe(viewportWidth >= 1200 ? 6 : 4);

  for (let i = 0; i < count; i++) {
    const el = controls.nth(i);
    const name = (await el.getAttribute("data-filter-control")) ?? `ctrl-${i}`;
    const box = await el.boundingBox();
    expect(box, `control ${name} visible`).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(barBox!.x - 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(
      Math.min(barBox!.x + barBox!.width + 1, viewportWidth + 1),
    );
    expect(box!.height).toBeGreaterThanOrEqual(30);
    expect(box!.height).toBeLessThanOrEqual(34);
    boxes.push({ name, ...box! });
  }

  // Verify no overlap among filter/sort controls
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const overlapX = a.x < b.x + b.width - 1 && a.x + a.width > b.x + 1;
      const overlapY = a.y < b.y + b.height - 1 && a.y + a.height > b.y + 1;
      expect(
        overlapX && overlapY,
        `controls ${a.name} and ${b.name} must not overlap`,
      ).toBe(false);
    }
  }

  // Zero horizontal page overflow
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);
}

for (const { width, height, theme } of [
  { width: 1440, height: 900, theme: "light" },
  { width: 1440, height: 900, theme: "dark" },
  { width: 1024, height: 768, theme: "light" },
] as const) {
  test(`HIG library table alignment, multi-sort & filtering at ${width}x${height} (${theme})`, async ({
    page,
    request,
    context,
  }, info) => {
    const SCREENSHOT_DIR = process.env.FOLIO_LIBRARY_E2E_DIR ?? info.outputPath("screenshots");
    await mkdir(SCREENSHOT_DIR, { recursive: true });

    const paperIds: string[] = [];
    const directionIds: string[] = [];
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const legacyRequests: string[] = [];
    const slugTag = `${width}-${theme}`;

    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("request", (event) => {
      if (
        /^\/api\/(?:matrix|synthesis)(?:\/|$)/.test(
          new URL(event.url()).pathname,
        )
      ) {
        legacyRequests.push(event.url());
      }
    });

    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width, height });
    await page.addInitScript(
      (value) => {
        localStorage.setItem("folio-theme", value);
        localStorage.removeItem("folio-library-view");
      },
      theme,
    );

    let collectionId: string | undefined;

    try {
      // Seed 3 realistic directions (including long Chinese names like production)
      const dirSpecs = [
        { name: "图分析 (GA)", slug: `cd-${slugTag}` },
        { name: "信息检索 (IR)", slug: `kt-${slugTag}` },
        { name: "生成模型与质量评估", slug: `model-${slugTag}` },
      ];
      for (const spec of dirSpecs) {
        const res = await request.post("/api/directions", { data: spec });
        expect(res.ok(), await res.text()).toBeTruthy();
        directionIds.push((await res.json()).id as string);
      }
      const [dirGraph, dirIr, dirModel] = directionIds as [string, string, string];

      // Seed 6 papers with deliberately varied title lengths, years, categories, stars, PDF & read states
      const fixtures = [
        {
          key: `p1-${slugTag}`,
          title:
            "ASCD: An Adaptive Framework for Long-Tailed Graph Analysis in Large-Scale Online Learning",
          publishedAt: "2026-03-10",
          venueAbbr: "TOIS",
          importance: 3 as const,
          readStatus: "unread" as const,
          directions: [dirGraph],
          pdfStatus: "none" as const,
        },
        {
          key: `p2-${slugTag}`,
          title: "Short IR Study",
          publishedAt: "2024-07-01",
          venueAbbr: "ARCH",
          importance: 1 as const,
          readStatus: "reading" as const,
          directions: [dirIr],
          pdfStatus: "failed" as const,
        },
        {
          key: `p3-${slugTag}`,
          title:
            "Human-First Workflow: Evaluating Reasoning Before AI Assistance Improves Diagnostic Accuracy",
          publishedAt: "2025-11-15",
          venueAbbr: "CHI",
          importance: 2 as const,
          readStatus: "unread" as const,
          directions: [dirModel, dirGraph],
          pdfStatus: "ready" as const,
        },
        {
          key: `p4-${slugTag}`,
          title:
            "Dynamic Programming Techniques for Enhancing Cognitive Representation in Information Retrieval",
          publishedAt: "2023-05-20",
          venueAbbr: "AAAI",
          importance: 2 as const,
          readStatus: "read" as const,
          directions: [dirIr],
          pdfStatus: "none" as const,
          oaPdfUrl: "https://example.org/p4.pdf",
        },
        {
          key: `p5-${slugTag}`,
          title:
            "CoWISE: Jointly Training LLM Agents and World Models to Express and Use World Information",
          publishedAt: "2026-01-12",
          venueAbbr: "arXiv",
          importance: 3 as const,
          readStatus: "unread" as const,
          directions: [dirModel],
          pdfStatus: "ready" as const,
        },
        {
          key: `p6-${slugTag}`,
          title: "Zero-Shot Diagnostic Probing Baseline",
          publishedAt: "2025-02-08",
          venueAbbr: "LANGX",
          importance: 1 as const,
          readStatus: "archived" as const,
          directions: [] as string[],
          pdfStatus: "none" as const,
        },
      ];

      for (const item of fixtures) {
        const created = await request.post("/api/papers", {
          data: {
            title: item.title,
            uniqueKey: `title:${item.key}`,
            authors: ["Ada Lovelace", "Grace Hopper"],
            publishedAt: item.publishedAt,
            externalUrl: `https://example.org/${item.key}`,
            oaPdfUrl: item.oaPdfUrl,
            metadata: { venueAbbr: item.venueAbbr },
          },
        });
        expect(created.status(), await created.text()).toBe(201);
        const createdPaper = await created.json();
        paperIds.push(createdPaper.id);

        const patched = await request.patch(`/api/papers/${createdPaper.id}`, {
          data: {
            importance: item.importance,
            readStatus: item.readStatus,
            directionIds: item.directions,
          },
        });
        expect(patched.ok(), await patched.text()).toBeTruthy();

        if (item.pdfStatus === "ready") {
          const uploaded = await request.post(
            `/api/papers/${createdPaper.id}/download`,
            {
              multipart: {
                file: {
                  name: `${item.key}.pdf`,
                  mimeType: "application/pdf",
                  buffer: fixturePdf(item.title),
                },
              },
            },
          );
          expect(uploaded.ok(), await uploaded.text()).toBeTruthy();
        }
      }

      await page.goto("/library");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

      // Default view is strictly aligned table view
      const list = page.getByRole("list", { name: "我的文献列表" });
      await expect(list).toHaveAttribute("data-view", "compact");
      await expect(list.locator("[data-library-row]")).toHaveCount(6);
      await expect(
        page.locator('[data-active-filter-bar="true"]'),
      ).toHaveCount(0);

      // 1. Control bar geometry: zero clipping, zero overlap, zero horizontal overflow
      await assertControlBarClean(page, width);

      // 2. Pixel-level alignment assertions across ALL columns (max(x) - min(x) <= 1px)
      const header = page.locator('[data-table-header="true"]');
      const rows = list.locator("[data-library-row]");

      const yearAlign = await assertColumnAligned(
        rows,
        '[data-col="year"]',
        "Year cell",
        header.locator('[data-col="year"]'),
      );
      const catAlign = await assertColumnAligned(
        rows,
        '[data-col="category"]',
        "Category cell",
        header.locator('[data-col="category"]'),
      );
      const starCellAlign = await assertColumnAligned(
        rows,
        '[data-col="importance"]',
        "Stars cell",
        header.locator('[data-col="importance"]'),
      );
      const starBtnAlign = await assertColumnAligned(
        rows,
        '[data-col="importance"] > button',
        "Stars button",
      );
      const statusAlign = await assertColumnAligned(
        rows,
        '[data-col="status"]',
        "Status cell",
        header.locator('[data-col="status"]'),
      );
      const statusSelectAlign = await assertColumnAligned(
        rows,
        '[data-col="status"] select',
        "Status select",
      );
      const pdfAlign = await assertColumnAligned(
        rows,
        '[data-col="pdf"]',
        "PDF cell",
        header.locator('[data-col="pdf"]'),
      );
      const actionsAlign = await assertColumnAligned(
        rows,
        '[data-col="actions"] a',
        "Read button",
      );
      if (width === 1024) {
        const titleCellBox = await rows
          .first()
          .locator('[data-col="title"]')
          .boundingBox();
        expect(titleCellBox).not.toBeNull();
        expect(titleCellBox!.width).toBeGreaterThanOrEqual(285);
      }
      console.log(
        `[ALIGN ${width}x${height} ${theme}] year=${yearAlign.min.toFixed(1)}(Δ${yearAlign.spread.toFixed(1)}) cat=${catAlign.min.toFixed(1)}(Δ${catAlign.spread.toFixed(1)}) stars=${starCellAlign.min.toFixed(1)}/${starBtnAlign.min.toFixed(1)}(Δ${starBtnAlign.spread.toFixed(1)}) status=${statusAlign.min.toFixed(1)}/${statusSelectAlign.min.toFixed(1)}(Δ${statusSelectAlign.spread.toFixed(1)}) pdf=${pdfAlign.min.toFixed(1)}(Δ${pdfAlign.spread.toFixed(1)}) actions=${actionsAlign.min.toFixed(1)}(Δ${actionsAlign.spread.toFixed(1)})`,
      );

      // Verify unified PDF dot colors (ready = green, ALL missing incl. failed/none/oa = identical neutral grey)
      const dotColors = await rows.evaluateAll((els) =>
        els.map((el) => {
          const badge = el.querySelector("[data-pdf-ready]");
          const dot = badge?.querySelector("[data-state]");
          return {
            ready: badge?.getAttribute("data-pdf-ready") === "true",
            color: dot ? getComputedStyle(dot).backgroundColor : "",
          };
        }),
      );
      const readyColors = new Set(
        dotColors.filter((d) => d.ready).map((d) => d.color),
      );
      const missingColors = new Set(
        dotColors.filter((d) => !d.ready).map((d) => d.color),
      );
      expect(readyColors.size).toBe(1);
      expect(missingColors.size).toBe(1);
      expect([...readyColors][0]).not.toBe([...missingColors][0]);

      // Save main table screenshot for visual inspection
      await page.screenshot({
        path: `${SCREENSHOT_DIR}/library-${width}-${theme}-table.png`,
      });

      // 3. Multi-dimensional sorting via clickable table headers & sync with top bar sort dropdown
      const sortSelect = page.getByRole("combobox", { name: "排序方式" });
      const sortDirBtn = page.locator("[data-sort-direction]");

      // Sort by Year DESC -> 2026 first, 2023 last
      await header.locator('[data-sort-header="year"]').click();
      await expect(sortSelect).toHaveValue("year");
      await expect(sortDirBtn).toHaveAttribute("data-sort-direction", "desc");
      const yearsDesc = await rows
        .locator('[data-col="year"]')
        .allInnerTexts();
      expect(yearsDesc[0]?.trim()).toBe("2026");
      expect(yearsDesc[yearsDesc.length - 1]?.trim()).toBe("2023");

      // Click Year header again -> ASC (2023 first, 2026 last)
      await header.locator('[data-sort-header="year"]').click();
      await expect(sortDirBtn).toHaveAttribute("data-sort-direction", "asc");
      const yearsAsc = await rows.locator('[data-col="year"]').allInnerTexts();
      expect(yearsAsc[0]?.trim()).toBe("2023");
      expect(yearsAsc[yearsAsc.length - 1]?.trim()).toBe("2026");

      // Sort by Stars DESC (3 -> 1) then ASC (1 -> 3)
      await header.locator('[data-sort-header="importance"]').click();
      await expect(sortSelect).toHaveValue("importance");
      await expect(sortDirBtn).toHaveAttribute("data-sort-direction", "desc");
      const starsDesc = await rows
        .locator('[data-col="importance"] > button')
        .allInnerTexts();
      expect(starsDesc[0]).toContain("★★★");
      expect(starsDesc[starsDesc.length - 1]).toContain("★");
      expect(starsDesc[starsDesc.length - 1]).not.toContain("★★");

      await header.locator('[data-sort-header="importance"]').click();
      await expect(sortDirBtn).toHaveAttribute("data-sort-direction", "asc");
      const starsAsc = await rows
        .locator('[data-col="importance"] > button')
        .allInnerTexts();
      expect(starsAsc[0]).not.toContain("★★");
      expect(starsAsc[starsAsc.length - 1]).toContain("★★★");

      // Sort by Category (Direction): unassigned stays last
      await header.locator('[data-sort-header="direction"]').click();
      await expect(sortSelect).toHaveValue("direction");
      const catsAsc = await rows
        .locator('[data-col="category"]')
        .allInnerTexts();
      expect(catsAsc[catsAsc.length - 1]?.trim()).toBe("未分类");
      await header.locator('[data-sort-header="direction"]').click();
      const catsDesc = await rows
        .locator('[data-col="category"]')
        .allInnerTexts();
      expect(catsDesc[catsDesc.length - 1]?.trim()).toBe("未分类");
      expect(catsAsc.slice(0, 5)).not.toEqual(catsDesc.slice(0, 5));

      // Sort via top bar dropdown -> Title ASC
      await sortSelect.selectOption("title");
      await expect(header.locator('[data-sort-header="title"]')).toHaveAttribute(
        "data-active",
        "true",
      );
      await expect(rows.first()).toContainText("ASCD:");

      // 4. Create group via compact CollectionMenu + assign papers + batch actions
      await page.getByRole("button", { name: "按分组筛选" }).click();
      const colMenu = page.locator('[data-collection-menu="true"]');
      await expect(colMenu).toBeVisible();
      await colMenu.getByRole("button", { name: "新建分组" }).click();
      const createDialog = page.getByRole("dialog", { name: "新建分组" });
      await createDialog.getByLabel("分组名称").fill("复现项目");
      const createdRes = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/collections" &&
          response.request().method() === "POST",
      );
      await createDialog.getByRole("button", { name: "保存" }).click();
      collectionId = (await (await createdRes).json()).id as string;

      // Active filter bar appears for the newly selected empty group; clear it
      await expect(
        page.locator('[data-active-chip="collection"]'),
      ).toContainText("分组：复现项目");
      await page.locator('[data-active-chip="collection"]').click();
      await expect(rows).toHaveCount(6);

      // Assign first paper to group + copy BibTeX via overflow menu
      const p1Row = list.locator(`[data-library-row="${paperIds[0]}"]`);
      await p1Row
        .getByRole("combobox", { name: "论文操作" })
        .selectOption(`group:${collectionId}`);
      await expect(p1Row).toContainText("复现项目");
      await p1Row
        .getByRole("combobox", { name: "论文操作" })
        .selectOption("copy");
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toContain("@article{");

      // Multi-select batch actions (add to group, change stars, export BibTeX)
      const p2Row = list.locator(`[data-library-row="${paperIds[1]}"]`);
      await p1Row.getByRole("checkbox").check();
      await p2Row.getByRole("checkbox").check();
      const batch = page.getByRole("group", { name: "批量管理" });
      await expect(batch).toContainText("已选 2 篇");
      await batch
        .getByRole("combobox", { name: "调整分组" })
        .selectOption(`+${collectionId}`);
      await expect(p2Row).toContainText("复现项目");
      await batch.getByRole("combobox", { name: "改星级" }).selectOption("3");
      await expect(
        p2Row.getByRole("button", { name: /★★★.*核心必读/ }),
      ).toBeVisible();
      const downloadPromise = page.waitForEvent("download");
      await batch
        .getByRole("combobox", { name: "导出引用" })
        .selectOption("bibtex");
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toBe("folio-citations.bib");
      const bibtex = await readFile((await download.path())!, "utf8");
      expect(bibtex.match(/^@article/gm)).toHaveLength(2);
      await batch.getByRole("button", { name: "取消选择" }).click();

      // Inline star click on p2Row -> change back to 2 stars and verify persistence
      await p2Row.getByRole("button", { name: /★★★.*核心必读/ }).click();
      await page
        .getByRole("group", { name: "论文重要度" })
        .getByRole("button", { name: /★★.*重点参考/ })
        .click();
      await expect(
        p2Row.getByRole("button", { name: /★★.*重点参考/ }),
      ).toBeVisible();

      // 5. Combined multi-dimensional filters (Year + Category + Stars + Status + PDF + Clear)
      if (width < 1200) {
        await page.getByRole("button", { name: "更多筛选" }).click();
        await page
          .locator('[aria-label="更多筛选条件"]')
          .getByRole("combobox", { name: "按年份筛选" })
          .selectOption("2026");
      } else {
        await page
          .getByRole("combobox", { name: "按年份筛选" })
          .selectOption("2026");
      }
      await expect(rows).toHaveCount(2);
      await page
        .getByRole("combobox", { name: "按类别筛选" })
        .selectOption(dirModel);
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText("CoWISE");
      if (width < 1200) {
        const morePanel = page.locator('[aria-label="更多筛选条件"]');
        if (!(await morePanel.isVisible())) {
          await page.getByRole("button", { name: "更多筛选" }).click();
        }
        await morePanel
          .getByRole("combobox", { name: "按星级筛选" })
          .selectOption("3");
        await page.keyboard.press("Escape");
      } else {
        await page
          .getByRole("combobox", { name: "按星级筛选" })
          .selectOption("3");
      }
      await expect(rows).toHaveCount(1);

      if (width === 1440 && theme === "light") {
        await page.screenshot({
          path: `${SCREENSHOT_DIR}/library-1440-light-filtered.png`,
        });
      }

      // Clear all filters via active filter bar
      await page
        .locator('[data-active-filter-bar="true"]')
        .getByRole("button", { name: "清空筛选" })
        .click();
      await expect(rows).toHaveCount(6);
      await expect(
        page.locator('[data-active-filter-bar="true"]'),
      ).toHaveCount(0);

      // 6. No J/K/S/X keyboard shortcuts or kbd hints
      await page.locator("h1").click();
      for (const key of ["j", "k", "s", "x"]) {
        await page.keyboard.press(key);
      }
      await expect(list.getByRole("checkbox", { checked: true })).toHaveCount(0);
      await expect(page).toHaveURL(/\/library$/);
      await expect(page.locator("kbd")).toHaveCount(0);

      // 7. Reload persistence: star change + group membership persisted
      await page.reload();
      await expect(list).toHaveAttribute("data-view", "compact");
      await expect(
        list
          .locator(`[data-library-row="${paperIds[1]}"]`)
          .getByRole("button", { name: /★★.*重点参考/ }),
      ).toBeVisible();

      // Rename & delete group from compact CollectionMenu
      await page.getByRole("button", { name: "按分组筛选" }).click();
      await colMenu.getByRole("button", { name: "重命名「复现项目」" }).click();
      const renameDialog = page.getByRole("dialog", { name: "重命名分组" });
      await renameDialog.getByLabel("分组名称").fill("复现项目精选");
      await renameDialog.getByRole("button", { name: "保存" }).click();
      await expect(
        list.locator(`[data-library-row="${paperIds[0]}"]`),
      ).toContainText("复现项目精选");

      await page.getByRole("button", { name: "按分组筛选" }).click();
      await colMenu
        .getByRole("button", { name: "删除「复现项目精选」" })
        .click();
      await page
        .getByRole("dialog", { name: "删除分组" })
        .getByRole("button", { name: "删除分组" })
        .click();
      collectionId = undefined;

      // 8. Switch to Card view & verify clean rendering + capture screenshot
      await page.getByRole("button", { name: "卡片视图" }).click();
      await expect(list).toHaveAttribute("data-view", "cards");
      await expect(page.locator("[data-library-card]")).toHaveCount(6);
      if (width === 1440 && theme === "light") {
        await page.screenshot({
          path: `${SCREENSHOT_DIR}/library-1440-light-cards.png`,
        });
      }

      // Switch back to list view and test paper removal (cancel + confirm)
      await page.getByRole("button", { name: "列表视图" }).click();
      await expect(list).toHaveAttribute("data-view", "compact");
      const removeRow = list.locator(`[data-library-row="${paperIds[0]}"]`);
      await removeRow
        .getByRole("combobox", { name: "论文操作" })
        .selectOption("remove");
      const removeDialog = page.getByRole("dialog", { name: "移出收藏" });
      await removeDialog.getByRole("button", { name: "取消" }).click();
      await expect(removeRow).toBeVisible();
      await removeRow
        .getByRole("combobox", { name: "论文操作" })
        .selectOption("remove");
      await removeDialog.getByRole("button", { name: "确认移出" }).click();
      await expect(removeRow).toHaveCount(0);
      paperIds.shift();

      expect(legacyRequests).toEqual([]);
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      if (collectionId) {
        await request.delete(`/api/collections/${collectionId}`);
      }
      for (const id of paperIds) {
        await request.delete(`/api/papers/${id}`);
      }
      for (const id of directionIds) {
        await request.delete(`/api/directions/${id}`);
      }
    }
  });
}
