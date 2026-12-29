import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { waitForSelectionToolbar } from "./reader-selection";

const historyApi = "/api/steward/chat";

async function uploadPdf(page: Page, title: string, pages: string[]) {
  const response = await page.request.post("/api/papers/import", {
    multipart: {
      title,
      file: {
        name: "sample.pdf",
        mimeType: "application/pdf",
        buffer: buildFixturePdf(pages),
      },
    },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).paper.id as string;
}

async function setUiLocale(page: Page, preference: "zh-CN" | "en-US") {
  const head = await page.request.head("/api/collections");
  const session = head.headers()["x-library-session"];
  const res = await page.request.put("/api/ui-locale", {
    headers: { "X-Library-Session": session },
    data: { preference },
  });
  expect(res.ok()).toBe(true);
}

test("Steward TurnScrollbar renders turn ticks, hover preview, click-to-jump, and sliding SegmentedCapsule", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await setUiLocale(page, "zh-CN");
  await request.delete(historyApi);
  const head = await request.head("/api/collections");
  const session = head.headers()["x-library-session"];
  const headers = { "X-Library-Session": session };

  const prompts = [
    "第一轮：列出文库里最近收录的论文",
    "第二轮：对比已收录论文的核心实验设定",
    "第三轮：检查当前追踪的学术来源覆盖率",
    "第四轮：总结方法局限与后续研究问题",
    "第五轮：梳理本周建议精读顺序",
    "第六轮：整理成简洁的研究进展摘要",
  ];

  try {
    for (const message of prompts) {
      const res = await request.post(historyApi, {
        headers,
        data: { message, version: 7 },
      });
      expect(res.ok()).toBe(true);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/library");
    const openBtn = page
      .getByRole("button", { name: /^(?:Steward|助手|Folio 助手|openFOLIO 助手)$/ })
      .first();
    if (!(await page.locator("[data-steward-panel]").isVisible())) {
      await openBtn.click();
    }
    const panel = page.locator("[data-steward-panel]");
    await expect(panel).toBeVisible();

    // Sliding SegmentedCapsule switches Steward tabs cleanly
    const modeCapsule = panel.locator("[data-segmented-capsule]").first();
    await expect(modeCapsule.locator("[data-segmented-indicator]")).toBeVisible();
    await panel.locator('[data-steward-tab="work"]').click();
    await expect(panel.locator('[data-steward-tab="work"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await panel.locator('[data-steward-tab="chat"]').click();
    await expect(panel.locator('[data-steward-tab="chat"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // TurnScrollbar renders all 6 turn ticks
    const scrollbar = panel.locator('[data-turn-scrollbar="true"]');
    await expect(scrollbar).toBeVisible();
    const ticks = scrollbar.locator("[data-turn-tick]");
    await expect(ticks).toHaveCount(6);

    // Hovering tick 1 reveals the mini-preview card with prompt text
    await ticks.first().hover();
    const preview = scrollbar.locator('[data-turn-preview="true"]');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText("第 1 轮");
    await expect(preview).toContainText("第一轮：列出文库里最近收录的论文");

    // Scroll to bottom first, then click tick 1 and verify jump back to top
    const stream = panel.getByRole("log", { name: "助手对话" });
    await stream.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const bottomTop = await stream.evaluate((el) => el.scrollTop);
    expect(bottomTop).toBeGreaterThan(20);

    await ticks.first().click();
    await expect
      .poll(() => stream.evaluate((el) => el.scrollTop))
      .toBeLessThan(bottomTop);

    // Verify en-US localization on turn preview
    await setUiLocale(page, "en-US");
    await page.reload();
    if (!(await page.locator("[data-steward-panel]").isVisible())) {
      await page
        .getByRole("button", { name: /Assistant|Steward|助手/i })
        .first()
        .click();
    }
    await expect(panel.locator("[data-turn-tick]").first()).toBeVisible();
    await panel.locator("[data-turn-tick]").first().hover();
    await expect(panel.locator('[data-turn-preview="true"]')).toContainText("Turn 1");
  } finally {
    await setUiLocale(page, "zh-CN");
    await request.delete(historyApi);
  }

  expect(errors).toEqual([]);
});

test("PDF selection toolbar uses two-stage choreography and read-only parallel right pane never triggers selection", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await setUiLocale(page, "zh-CN");
  const leftId = await uploadPdf(page, "Craft Left " + randomUUID(), [
    "Spectral attention reduces quadratic complexity on long graphs.",
    "Additional measurements confirm stable variance across seeds.",
  ]);
  const rightId = await uploadPdf(page, "Craft Right " + randomUUID(), [
    "Read-only comparison copy should never open a selection toolbar.",
  ]);

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/reader/${leftId}`);
    const span = page
      .locator('[data-pdf-page="1"] [class*="textLayer"] span')
      .filter({ hasText: "Spectral attention" })
      .first();
    await expect(span).toBeVisible({ timeout: 20_000 });

    const box = (await span.boundingBox())!;
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + Math.min(200, box.width - 2), box.y + box.height / 2, {
      steps: 10,
    });
    await page.mouse.up();

    const popover = page.locator('[data-selection-popover="true"]');
    await expect(popover).toBeVisible();
    await expect(popover.locator('[data-selection-items="true"]')).toBeVisible();
    await waitForSelectionToolbar(page);

    // SegmentedCapsule controls in reader topbar & inspector
    await page.getByRole("tab", { name: "AI 精读助手" }).click();
    await expect(page.getByRole("tab", { name: "AI 精读助手" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.getByRole("tab", { name: "问论文" }).click();
    await expect(page.getByRole("tab", { name: "问论文" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Open read-only parallel right pane and attempt drag across its canvas
    await page.locator("[data-reader-parallel-btn]").click();
    await page.locator(`[data-parallel-candidate="${rightId}"]`).click();
    const rightPane = page.locator('[data-parallel-right-pane="true"]');
    await expect(rightPane.locator("canvas").first()).toBeVisible({ timeout: 20_000 });

    const canvasBox = (await rightPane.locator("canvas").first().boundingBox())!;
    await page.mouse.move(canvasBox.x + 40, canvasBox.y + 60);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + 220, canvasBox.y + 60, { steps: 8 });
    await page.mouse.up();
    await expect(rightPane.locator("[data-selection-popover]")).toHaveCount(0);
    await expect(page.locator("[data-selection-popover]")).toHaveCount(0);
  } finally {
    await request.delete(`/api/papers/${leftId}`);
    await request.delete(`/api/papers/${rightId}`);
  }

  expect(errors).toEqual([]);
});

test("DeskSheet MagneticSortableList shows ripple avoidance during drag and persists reordered sequence", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await setUiLocale(page, "zh-CN");
  const head = await request.head("/api/collections");
  const session = head.headers()["x-library-session"];
  const headers = { "X-Library-Session": session };

  const createdIds: string[] = [];
  const titles = [
    "Magnetic Item Alpha " + randomUUID().slice(0, 6),
    "Magnetic Item Beta " + randomUUID().slice(0, 6),
    "Magnetic Item Gamma " + randomUUID().slice(0, 6),
  ];

  try {
    for (const title of titles) {
      const res = await request.post("/api/papers/import", {
        data: { title, externalUrl: "https://example.org/" + encodeURIComponent(title) },
      });
      expect(res.status()).toBe(201);
      const paperId = (await res.json()).paper.id as string;
      createdIds.push(paperId);
      const snap = await (await request.get("/api/desk", { headers })).json();
      const patch = await request.patch("/api/desk", {
        headers,
        data: { revision: snap.revision, change: { action: "add", source: { paperId } } },
      });
      expect(patch.ok()).toBe(true);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/library");
    await page.getByRole("button", { name: "手边", exact: true }).click();
    const list = page.locator('[data-magnetic-sortable="true"]');
    await expect(list).toBeVisible();

    const rows = page.locator("[data-desk-id]");
    await expect(rows).toHaveCount(3);
    const firstId = await rows.nth(0).getAttribute("data-desk-id");
    const thirdId = await rows.nth(2).getAttribute("data-desk-id");
    expect(firstId).toBeTruthy();
    expect(thirdId).toBeTruthy();

    // Drag first item downward past the third item's midpoint
    const handle = page.locator(`[data-drag-handle="${firstId}"]`);
    const handleBox = (await handle.boundingBox())!;
    const thirdBox = (await rows.nth(2).boundingBox())!;

    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      handleBox.x + handleBox.width / 2,
      thirdBox.y + thirdBox.height * 0.78,
      { steps: 14 },
    );

    // Mid-drag assertions: insertion line & exact ripple layer displacement (10px * 0.7^n)
    await expect(page.locator("[data-magnetic-insertion-line]")).toBeVisible();
    const adjacentAbove = page.locator('[data-magnetic-distance="0"]').first();
    await expect(adjacentAbove).toHaveAttribute("data-magnetic-shift", "-10");
    const nextLayerAbove = page.locator('[data-magnetic-distance="1"]').first();
    await expect(nextLayerAbove).toHaveAttribute("data-magnetic-shift", "-7");
    await expect(nextLayerAbove).toHaveAttribute("data-magnetic-delay", "24");

    const moveDone = page.waitForResponse(
      (r) => r.url().endsWith("/api/desk") && r.request().method() === "PATCH",
    );
    await page.mouse.up();
    expect((await moveDone).ok()).toBe(true);

    // First item moved to the end (index 2)
    await expect
      .poll(() => page.locator("[data-desk-id]").nth(2).getAttribute("data-desk-id"))
      .toBe(firstId);
  } finally {
    const snap = await (await request.get("/api/desk", { headers })).json();
    let rev = snap.revision as number;
    for (const item of snap.items as Array<{ id: string }>) {
      const rm = await request.patch("/api/desk", {
        headers,
        data: { revision: rev, change: { action: "remove", id: item.id } },
      });
      if (rm.ok()) rev = (await rm.json()).revision;
    }
    for (const id of createdIds) {
      await request.delete(`/api/papers/${id}`);
    }
  }

  expect(errors).toEqual([]);
});
