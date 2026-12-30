import { join } from "node:path";
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { waitForSelectionToolbar } from "./reader-selection";

const drawing = (number: number, caption: string) => [
  "q 0.90 0.95 1 rg 0.18 0.36 0.61 RG 1.2 w 125 595 95 48 re B",
  "0.91 0.97 0.92 rg 0.15 0.45 0.35 RG 290 595 90 48 re B",
  "0.96 0.93 1 rg 0.46 0.31 0.68 RG 445 595 75 48 re B",
  "0.14 0.19 0.29 RG 0.14 0.19 0.29 rg",
  "220 619 m 284 619 l S 290 619 m 283 623 l 283 615 l h f",
  "380 619 m 439 619 l S 445 619 m 438 623 l 438 615 l h f Q",
  "BT /F1 10 Tf 304 648 Td (x, ... + j, 3) Tj ET",
  "BT /F1 10 Tf 121 570 Td (Figure " + number + ": " + caption + ") Tj ET",
].join("\n");

async function upload(request: APIRequestContext, title: string, buffer: Buffer) {
  const response = await request.post("/api/papers/import", { multipart: {
    title, file: { name: "flow.pdf", mimeType: "application/pdf", buffer },
  } });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).paper.id as string;
}

async function shot(page: Page, name: string) {
  if (process.env.CAPTURE_FIX_SHOTS)
    await page.screenshot({ path: join(process.env.CAPTURE_FIX_SHOTS, name + ".png"), animations: "disabled" });
}

test("library list opens real rows and browser back restores the selected figure", async ({ page, request }) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const study = await upload(request, "A watershed survey", buildFixturePdf(
    ["A watershed survey", "River samples"], undefined, {
      1: drawing(1, "Initial water sampling in several locations at different elevations."),
      2: drawing(2, "Water Filtration System for a seasonally changing river."),
    },
  ));
  const other = await upload(request, "Coastal records", buildFixturePdf(["Ocean levels", "Tidal observations"]));
  try {
    await page.goto("/triage");
    const library = page.locator("[data-feed-source-library]");
    await library.click();
    const active = page.locator("[data-active-slide=true]");
    const list = page.locator("[data-library-feed-list]");
    const listButton = page.getByRole("button", { name: "列表", exact: true });
    await expect(active).toHaveAttribute("data-paper-id", "lib:" + other);
    await listButton.click();
    await expect(active).toHaveCount(0);
    await expect(list.locator("[data-library-row]")).toHaveCount(2);
    const row = list.locator('[data-library-row="' + study + '"]');
    await expect(row).toContainText("已有 PDF");
    await expect(row.locator("[data-interest-explain-toggle]")).toBeVisible();
    await shot(page, "library-list");
    const write = page.waitForResponse((r) => r.url().endsWith("/api/desk") && r.request().method() === "PATCH");
    await row.locator("[data-put-aside]").click();
    expect((await (await write).json()).items).toContainEqual(expect.objectContaining({ paperId: study }));
    await row.getByRole("button", { name: /watershed/ }).click();
    await expect(list).toHaveCount(0);
    await expect(active).toHaveAttribute("data-paper-id", "lib:" + study);
    await active.locator('[data-perspective-tab="model"]').click();
    const deck = active.locator("[data-horizontal-deck]");
    await expect(deck).toHaveAttribute("data-deck-total", "2");
    await deck.locator("[data-deck-next]").click();
    await expect(deck).toHaveAttribute("data-deck-index", "1");
    await deck.locator("[data-region-jump-btn]").click();
    await expect(page.locator("[data-region-reader][open]")).toContainText("Water Filtration");
    expect(new URL(page.url()).pathname).toBe("/reader/" + study);
    await page.goBack();
    await expect(library).toHaveAttribute("aria-pressed", "true");
    await expect(active).toHaveAttribute("data-paper-id", "lib:" + study);
    await expect(active).toHaveAttribute("data-active-perspective", "model");
    await expect(deck).toHaveAttribute("data-deck-index", "1");
    await expect(deck).toHaveAttribute("data-deck-total", "2");
    await expect(deck).toContainText("Water Filtration");
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
      source: "library", item: "lib:" + study, view: "model", slide: "1",
    });
    await shot(page, "library-return");
    await listButton.click();
    await row.getByRole("button", { name: "去精读" }).click();
    await expect(page).toHaveURL("/reader/" + study);
    await page.goBack();
    await expect(row).toBeVisible();
    await library.click();
    await expect(library).toHaveAttribute("aria-pressed", "false");
    await page.goto("/triage");
    await expect(library).toHaveAttribute("aria-pressed", "false");
  } finally {
    for (const id of [study, other]) await request.delete("/api/papers/" + id);
  }
});

test("tight and loose area crops search with an editable caption phrase", async ({ page, request }) => {
  test.setTimeout(60_000);
  const study = await upload(request, "Hydrology", buildFixturePdf(["River flow", "Field guide"], undefined, {
    1: drawing(1, "Water Filtration System for a seasonally changing river."),
  }));
  const companion = "Water Filtration System in mountain regions";
  const other = await upload(request, companion, buildFixturePdf([companion, "Water filtration system design."]));
  try {
    await page.goto("/reader/" + study);
    const canvas = page.locator('[data-pdf-page="1"] canvas').first();
    await expect(canvas).toBeVisible();
    const dialog = page.locator("[data-discover-dialog][open]");
    for (const top of [633, 659]) {
      await page.getByRole("button", { name: "框选截图" }).click();
      const box = (await canvas.boundingBox())!;
      await page.mouse.move(box.x + box.width * 295 / 612, box.y + box.height * (1 - top / 792));
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 374 / 612, box.y + box.height * (1 - 598 / 792), { steps: 8 });
      await page.mouse.up();
      await waitForSelectionToolbar(page);
      await page.locator("[data-selection-popover]").getByRole("button", { name: "探索" }).click();
      await expect(dialog.locator("[data-query-origin=captionQuery]")).toBeVisible();
      await expect(dialog.getByRole("searchbox")).toHaveValue("Water Filtration System");
      await expect(dialog.locator("[data-discover-hit]").filter({ hasText: companion }).first()).toBeVisible();
      await shot(page, "crop-" + top);
      await dialog.getByRole("searchbox").fill("seasonal change");
      await expect(dialog.getByRole("searchbox")).toHaveValue("seasonal change");
      await dialog.getByRole("button", { name: "关闭", exact: true }).click();
      await expect(dialog).toHaveCount(0);
    }
  } finally {
    for (const id of [study, other]) await request.delete("/api/papers/" + id);
  }
});

for (const [back, query] of [["reader", ""], ["browser", "BERT"]] as const) {
  test("Today list retains the selected saved row on repeated reload after " + back + " return", async ({ page, request }) => {
    const ids: string[] = [];
    const papers: string[] = [];
    try {
      for (const [i, title] of ["BERT estuary", "BERT census", "ViT observations"].entries()) {
        const added = await request.post("/api/radar", { data: {
          title, authors: [], uniqueKey: "title:" + crypto.randomUUID(), aiScore: 95 + i,
          externalUrl: "https://example.org/records/" + crypto.randomUUID(),
        } });
        expect(added.status()).toBe(201);
        const { id } = await added.json();
        ids.push(id);
        if (i === 2) break;
        const saved = await request.post("/api/radar/" + id + "/triage", { data: { action: "save" } });
        const { paper } = await saved.json();
        papers.push(paper.id);
        const uploaded = await request.post("/api/papers/" + paper.id + "/download", { multipart: {
          file: { name: "study.pdf", mimeType: "application/pdf", buffer: buildFixturePdf([title, "Page two"]) },
        } });
        expect(uploaded.ok()).toBeTruthy();
      }
      await page.route("**/api/radar/today", (route) => route.fulfill({
        json: { day: "2026-08-02", next: { title: "ViT observations", arrivedToday: true }, dailyTitle: null },
      }));
      await page.goto("/triage");
      const search = page.getByRole("searchbox", { name: "搜索论文" });
      await search.fill("Binary");
      const today = async () => {
        await page.getByRole("link", { name: "今日", exact: true }).click();
        await page.getByRole("main").getByRole("link", { name: /今日入库/ }).click();
        await expect(page.getByRole("button", { name: "待看", exact: true })).toHaveAttribute("aria-pressed", "true");
        await expect(search).toHaveValue("");
        await expect(page.locator("main")).toContainText("ViT observations");
      };
      await today();
      const list = page.getByRole("button", { name: "列表", exact: true });
      await list.click();
      const saved = page.getByRole("button", { name: "已收藏", exact: true });
      await saved.click();
      if (query) {
        const filtered = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/radar" &&
          r.headers()["x-folio-query"] === query);
        await search.fill(query);
        await filtered;
      }
      const row = page.locator('[data-queue-id="' + ids[0] + '"]');
      await row.click();
      await expect(row).toHaveAttribute("aria-current", "true");
      await page.getByRole("button", { name: "打开阅读器" }).click();
      await expect(page.locator('[data-pdf-page="1"]')).toContainText("BERT estuary");
      if (back === "browser") await page.goBack();
      else await page.getByRole("link", { name: "返回待审阅", exact: true }).click();
      for (let reload = 0; reload <= 2; reload++) {
        if (reload) await page.reload();
        await expect(saved).toHaveAttribute("aria-pressed", "true");
        await expect(search).toHaveValue(query);
        await expect(row).toHaveAttribute("aria-current", "true");
        await expect(page.locator("[data-detail-body]")).toContainText("BERT estuary");
        expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
          from: "today", source: "radar", item: ids[0], view: "overview", slide: "0",
        });
        await shot(page, "today-list-" + back + "-" + reload);
      }
      await request.post("/api/radar/" + ids[0] + "/triage", { data: { action: "dismiss" } });
      await page.reload();
      await expect(page.locator('[data-queue-id][aria-current="true"]')).toHaveAttribute("data-queue-id", ids[1]);
      await expect(page).toHaveURL(new RegExp("item=" + ids[1]));
      await today();
      await page.goto("/triage");
      await expect(search).toHaveValue("Binary");
    } finally {
      for (const id of papers) await request.delete("/api/papers/" + id);
      for (const id of ids) await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
    }
  });

  test("Today library restores model slide two on repeated reload after " + back + " return", async ({ page, request }) => {
    const id = await upload(request, "BERT watershed survey", buildFixturePdf(
      ["BERT watershed survey", "River samples"], undefined, {
        1: drawing(1, "Initial water sampling in several locations at different elevations."),
        2: drawing(2, "Water Filtration System for a seasonally changing river."),
      },
    ));
    try {
      await page.goto("/triage?from=today");
      await page.locator("[data-feed-source-library]").click();
      const visual = page.locator("[data-library-feed-bar] button").last();
      await visual.click();
      const search = page.getByRole("searchbox", { name: "搜索论文" });
      if (query) {
        const filtered = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/radar" &&
          r.headers()["x-folio-query"] === query);
        await search.fill(query);
        await filtered;
      }
      const active = page.locator("[data-active-slide=true]");
      await active.locator('[data-perspective-tab="model"]').click();
      const deck = active.locator("[data-horizontal-deck]");
      await expect(deck).toHaveAttribute("data-deck-total", "2");
      await deck.locator("[data-deck-next]").click();
      await expect(deck).toHaveAttribute("data-deck-index", "1");
      await active.getByRole("button", { name: "打开阅读器", exact: true }).click();
      await expect(page).toHaveURL("/reader/" + id);
      if (back === "browser") await page.goBack();
      else await page.getByRole("link", { name: "返回待审阅", exact: true }).click();
      for (let reload = 0; reload <= 2; reload++) {
        if (reload) await page.reload();
        await expect(visual).toHaveAttribute("aria-pressed", "true");
        await expect(search).toHaveValue(query);
        await expect(active).toHaveAttribute("data-paper-id", "lib:" + id);
        await expect(active).toHaveAttribute("data-active-perspective", "model");
        await expect(deck).toHaveAttribute("data-deck-index", "1");
        await expect(deck).toContainText("Water Filtration");
        expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
          from: "today", source: "library", filter: "visual", item: "lib:" + id, view: "model", slide: "1",
        });
        await shot(page, "today-model-" + back + "-" + reload);
      }
      await page.goto(page.url().replace("slide=1", "slide=0"));
      await expect(search).toHaveValue("");
      await expect(deck).toHaveAttribute("data-deck-index", "0");
      await expect(deck).toContainText("Initial water");
    } finally {
      await request.delete("/api/papers/" + id);
    }
  });
}

async function withLinkedQueue(request: APIRequestContext, check: (ids: string[]) => Promise<void>) {
  const ids: string[] = [];
  let paper = "";
  try {
    for (const [i, title] of ["BERT archive", "Binary LIGO", "Image ViT"].entries()) {
      const response = await request.post("/api/radar", { data: {
        title, authors: [], uniqueKey: "title:" + crypto.randomUUID(), aiScore: 95 + i,
        externalUrl: "https://example.org/records/" + crypto.randomUUID(),
      } });
      expect(response.status()).toBe(201);
      ids.push((await response.json()).id);
    }
    const saved = await request.post("/api/radar/" + ids[0] + "/triage", { data: { action: "save" } });
    paper = (await saved.json()).paper.id;
    await check(ids);
  } finally {
    if (paper) await request.delete("/api/papers/" + paper);
    for (const id of ids)
      await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
  }
}

const triageLink = (item: string, today = false) =>
  "/triage?" + (today ? "from=today&" : "") + new URLSearchParams({ source: "radar", item, view: "overview", slide: "0" });

for (const layout of ["swipe", "list"]) {
  test("Explicit target beats the ordinary query in " + layout, async ({ page, request }) => {
    await withLinkedQueue(request, async ([, ligo, vit]) => {
      const search = page.getByRole("searchbox", { name: "搜索论文" });
      const active = (id: string) => page.locator(layout === "list"
        ? `[data-queue-id="${id}"][aria-current=true]` : `[data-active-slide=true][data-paper-id="${id}"]`);
      await page.goto("/triage");
      if (layout === "list") await page.getByRole("button", { name: "列表", exact: true }).click();
      await search.fill("Image");
      await expect(page.locator("main")).not.toContainText("Binary LIGO");
      await expect(active(vit)).toBeVisible();
      await page.goto(triageLink(ligo));
      for (let i = 0; i < 2; i++) {
        if (i) await page.reload();
        await expect(active(ligo)).toBeVisible();
        await expect(page).toHaveURL(triageLink(ligo));
        await expect(search).toHaveValue("");
        await shot(page, "target-" + layout + "-" + i);
      }
      await page.locator('a[href="/triage"]:visible').first().click();
      await expect(page).toHaveURL("/triage");
      await expect(search).toHaveValue("Image");
      await expect(active(vit)).toBeVisible();
      await shot(page, "ordinary-sidebar-" + layout);
      await page.goto("/triage");
      await expect(search).toHaveValue("Image");
      await expect(active(vit)).toBeVisible();
    });
  });
}

test("Explicit target opens the saved paper in another tab and a new context", async ({ page, request, browser }) => {
  await withLinkedQueue(request, async ([bert]) => {
    await page.goto("/triage?from=today");
    await page.getByRole("button", { name: "列表", exact: true }).click();
    await page.getByRole("button", { name: "已收藏", exact: true }).click();
    await expect(page.locator('[data-queue-id][aria-current=true]')).toHaveAttribute("data-queue-id", bert);
    const link = new URL(triageLink(bert, true), page.url()).href;
    for (const tab of [await page.context().newPage(), await browser.newPage()]) {
      try {
        await tab.goto(link);
        for (let i = 0; i < 2; i++) {
          if (i) await tab.reload();
          await expect(tab.getByRole("button", { name: "已收藏", exact: true })).toHaveAttribute("aria-pressed", "true");
          await expect(tab.locator('[data-queue-id][aria-current=true],[data-active-slide=true]')).toContainText("BERT archive");
          await expect(tab).toHaveURL(link);
          await expect(tab.getByRole("searchbox", { name: "搜索论文" })).toHaveValue("");
        }
        await shot(tab, tab.context() === page.context() ? "target-tab" : "target-context");
      } finally { await tab.close(); }
    }
  });
});

test("Explicit target survives twenty newer Today records", async ({ page, request }) => {
  await withLinkedQueue(request, async ([bert, ligo, vit]) => {
    const row = (id: string) => page.locator(`[data-queue-id="${id}"]`);
    await page.route("**/api/radar/today", (route) => route.fulfill({
      json: { day: "2026-08-02", next: { title: "Image ViT", arrivedToday: true }, dailyTitle: null },
    }));
    await page.goto("/triage?from=today");
    await page.getByRole("button", { name: "列表", exact: true }).click();
    await page.getByRole("button", { name: "已收藏", exact: true }).click();
    await expect(row(bert)).toHaveAttribute("aria-current", "true");
    await row(bert).click();
    // Going to the reader creates a shareable address even when this was the first row.
    await page.getByRole("button", { name: "打开阅读器" }).click();
    await expect(page).toHaveURL(/\/reader\//);
    await page.goBack();
    await expect(row(bert)).toHaveAttribute("aria-current", "true");
    const start = await page.evaluate(() => ({ token: history.state.folioToday }));
    expect(start.token).toBeTruthy();
    for (let visit = 1; visit <= 20; ++visit) {
      await page.getByRole("link", { name: "今日", exact: true }).click();
      await page.getByRole("main").getByRole("link", { name: /今日入库/ }).click();
      if (visit === 1) await page.getByRole("button", { name: "刷流", exact: true }).click();
      await expect(page.locator("[data-active-slide=true]")).toHaveAttribute("data-paper-id", vit);
      await page.getByRole("button", { name: "下一篇", exact: true }).click();
      await expect(page).toHaveURL(triageLink(ligo, true));
      if (visit < 19) continue;
      const tokens = await page.evaluate(() => JSON.parse(sessionStorage.getItem("openfolio:today-entries")!)
        .map((entry: { token: string }) => entry.token));
      expect(tokens.length).toBe(20);
      expect(tokens.includes(start.token)).toBe(visit === 19);
    }
    await page.evaluate(() => history.go(-40));
    await expect(page).toHaveURL(triageLink(bert, true));
    await expect(page.locator("[data-active-slide=true]")).toHaveAttribute("data-paper-id", bert);
    await page.reload();
    await expect(page.locator("[data-active-slide=true]")).toHaveAttribute("data-paper-id", bert);
    await shot(page, "target-eviction");
  });
});

test("Explicit target does not silently select a different article when missing", async ({ page, request }) => {
  await withLinkedQueue(request, async () => {
    const link = triageLink(crypto.randomUUID());
    await page.goto(link);
    await expect(page.getByRole("status").filter({ hasText: "无法定位指定论文" })).toBeVisible();
    await expect(page.locator("[data-active-slide=true]")).toHaveCount(0);
    await expect(page).toHaveURL(link);
    await shot(page, "target-missing");
    await page.getByRole("button", { name: "查看当前队列" }).click();
    await expect(page.locator("[data-active-slide=true]")).toContainText("Image ViT");
  });
});

test("PDF subset with zero matches keeps counts and offers to clear filters", async ({ page, request }) => {
  const study = await upload(request, "Attention in a river", buildFixturePdf(["Attention", "River"]));
  const other = await upload(request, "Ocean records", buildFixturePdf(["Ocean", "Levels"]));
  try {
    await page.goto("/triage?from=today");
    await page.locator("[data-feed-source-library]").click();
    const visual = page.locator("[data-library-feed-bar] button").last();
    await visual.click();
    const search = page.getByRole("searchbox", { name: "搜索论文" });
    await search.fill("Attention");
    await expect(page.locator("[data-active-slide=true]")).toHaveAttribute("data-paper-id", "lib:" + study);
    await expect(page).toHaveURL(/item=lib%3A/);
    await request.delete("/api/papers/" + study);
    for (let i = 0; i < 2; i++) {
      await page.reload();
      await expect(visual).toHaveAttribute("aria-pressed", "true");
      await expect(visual).toContainText("(1)");
      await expect(search).toHaveValue("Attention");
      await expect(page.getByText("没有符合条件的论文")).toBeVisible();
      await expect(page.getByText("文库暂无可回刷论文")).toHaveCount(0);
      await shot(page, "pdf-empty-filter-" + i);
    }
    await page.getByRole("button", { name: "清空筛选", exact: true }).click();
    await expect(search).toHaveValue("");
    await expect(page.locator("[data-active-slide=true]")).toHaveAttribute("data-paper-id", "lib:" + other);
    await expect(page).not.toHaveURL(new RegExp(study));
    await shot(page, "pdf-clear-filter");
  } finally {
    for (const id of [study, other]) await request.delete("/api/papers/" + id);
  }
});

test("A truncated scan never presents the first figure as a requested second figure", async ({ page, request }) => {
  const study = await upload(request, "Watershed analysis", buildFixturePdf(
    ["Title", "Introduction", "Initial survey", "Filtration"], undefined, {
      3: drawing(1, "Initial water sampling in several locations at different elevations."),
      4: drawing(2, "Water Filtration System for a seasonally changing river."),
    },
  ));
  try {
    // Simulate exhaustion of the scan budget just after inspecting page 3.
    await page.addInitScript(() => {
      const now = performance.now.bind(performance);
      const originalFetch = window.fetch;
      let offset = 0;
      performance.now = () => now() + offset;
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        const body = args[1]?.body;
        if (response.url.endsWith("/api/reader/regions") && typeof body === "string" && JSON.parse(body).page === 3)
          offset = 5000;
        return response;
      };
    });
    const pages: number[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/reader/regions")) pages.push(r.postDataJSON().page);
    });
    const link = "/triage?" + new URLSearchParams({ source: "library", item: "lib:" + study, view: "model", slide: "1" });
    await page.goto(link);
    const active = page.locator("[data-active-slide=true]");
    const deck = active.locator("[data-horizontal-deck]");
    const resume = active.getByRole("button", { name: "继续定位", exact: true });
    await expect(resume).toBeVisible();
    await expect(deck).toHaveCount(0);
    await expect(page).toHaveURL(link);
    expect(pages).toEqual([1, 2, 3]);
    await shot(page, "scan-paused");
    await resume.click();
    await expect(deck).toHaveAttribute("data-deck-index", "1");
    await expect(deck).toHaveAttribute("data-deck-page", "4");
    await expect(deck.locator("[data-region-caption]")).toContainText("Water Filtration");
    await expect(deck.locator("[data-region-jump-image] img")).toHaveJSProperty("complete", true);
    expect(await deck.locator("[data-region-jump-image] img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    expect(pages).toEqual([1, 2, 3, 4]);
    await expect(page).toHaveURL(link);
    await shot(page, "scan-resumed");
  } finally {
    await request.delete("/api/papers/" + study);
  }
});
for (const back of ["top", "browser", "top after reload", "browser after reload"]) {
  test("A saved paper removed while reading gives notice on " + back + " return", async ({ page, request }) => {
    const records: string[] = [];
    const papers: string[] = [];
    try {
      for (const title of ["BERT archive", "Residual connections"]) {
        const added = await request.post("/api/radar", { data: {
          title, authors: [], uniqueKey: "title:" + crypto.randomUUID(), aiScore: 96,
          externalUrl: "https://example.org/records/" + crypto.randomUUID(),
        } });
        expect(added.status()).toBe(201);
        const { id } = await added.json();
        records.push(id);
        const saved = await request.post("/api/radar/" + id + "/triage", { data: { action: "save" } });
        const { paper } = await saved.json();
        papers.push(paper.id);
        const uploaded = await request.post("/api/papers/" + paper.id + "/download", { multipart: {
          file: { name: "study.pdf", mimeType: "application/pdf", buffer: buildFixturePdf([title, "Page two"]) },
        } });
        expect(uploaded.ok()).toBeTruthy();
      }
      await page.goto("/triage?from=today");
      await page.getByRole("button", { name: "列表", exact: true }).click();
      const saved = page.getByRole("button", { name: "已收藏", exact: true });
      await saved.click();
      await page.locator('[data-queue-id="' + records[0] + '"]').click();
      await page.getByRole("button", { name: "打开阅读器" }).click();
      await expect(page.locator('[data-pdf-page="1"]')).toContainText("BERT archive");
      if (back.endsWith("after reload")) {
        await page.reload();
        await expect(page.locator('[data-pdf-page="1"]')).toContainText("BERT archive");
      }
      await shot(page, "removed-" + back + "-reader");
      const other = await page.context().newPage();
      await other.goto("/library");
      const row = other.locator('[data-library-row="' + papers[0] + '"]');
      await row.getByRole("combobox", { name: "论文操作" }).selectOption("remove");
      await other.getByRole("button", { name: "确认移出" }).click();
      await expect(row).toHaveCount(0);
      await shot(other, "removed-" + back + "-library");
      await other.close();
      expect((await (await request.get("/api/radar/" + records[0])).json()).triageStatus).toBe("new");
      if (back.startsWith("browser")) await page.goBack();
      else await page.getByRole("link", { name: "返回待审阅", exact: true }).click();
      await expect(saved).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("[data-queue-id][aria-current=true]")).toContainText("Residual connections");
      await expect(page.getByText(/指定论文已不在当前队列/)).toBeVisible();
      await expect(page).toHaveURL(triageLink(records[1], true));
      await expect(saved).toContainText("1");
      await expect(page.locator("[data-feed-source-library]")).toContainText("1");
      await expect(page.getByRole("button", { name: "待看", exact: true })).toContainText("1");
      await shot(page, "removed-" + back + "-notice");
    } finally {
      for (const id of papers) await request.delete("/api/papers/" + id);
      for (const id of records) await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
    }
  });
}
