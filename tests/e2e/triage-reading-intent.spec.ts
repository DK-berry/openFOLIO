import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";

for (const scenario of ["stay", "next", "newer", "list", "return", "draft", "saved", "upload", "upload-next"] as const) {
  test("delayed inbox download respects reader intent: " + scenario, async ({ page, request }) => {
    const upload = scenario === "upload" || scenario === "upload-next";
    const stay = scenario === "stay" || scenario === "upload";
    const next = scenario === "next" || scenario === "upload-next";
    const items: string[] = [];
    const papers: string[] = [];
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<string>();
    const download = "**/api/papers/*/download";
    const file = (title: string) => ({
      name: title + ".pdf", mimeType: "application/pdf", buffer: buildFixturePdf([title, "Page two"]),
    });
    let transfers = 0;
    await page.route(download, async (route) => {
      const first = ++transfers === 1;
      const path = new URL(route.request().url()).pathname;
      const id = path.split("/")[3];
      papers.push(id);
      started.resolve(id);
      if (first) await release.promise;
      if (upload) return route.continue();
      if (scenario === "saved") return route.fulfill({ status: 502, json: {} });
      const response = await request.post(path, { multipart: { file: file(first ? "Source A" : "Subsequent request") } });
      await route.fulfill({ response });
    });
    try {
      for (const score of [100, 98, 96]) {
        const r = await request.post("/api/radar", { data: {
          title: "Delayed article " + score + " " + randomUUID(),
          authors: [], uniqueKey: "title:" + randomUUID(), aiScore: score,
          externalUrl: upload ? "https://example.org/papers/" + score :
            "https://arxiv.org/abs/1706." + String(score).padStart(5, "0"),
        } });
        expect(r.status()).toBe(201);
        items.push((await r.json()).id);
      }
      const imported = await request.post("/api/papers/import", {
        multipart: { title: "Article B " + randomUUID(), file: file("Source B") },
      });
      const { paper } = await imported.json();
      papers.push(paper.id);
      if (upload) await page.setViewportSize({ width: 375, height: 750 });
      await page.goto("/triage");
      if (scenario === "list") await page.getByRole("button", { name: "列表", exact: true }).click();
      const slide = scenario === "list" ? page.locator("main") : page.locator('[data-active-slide="true"]');
      await expect(slide).toContainText("Delayed article 100");
      if (upload) {
        const chooser = page.waitForEvent("filechooser");
        await slide.getByRole("button", { name: "上传 PDF 并阅读" }).click();
        await (await chooser).setFiles(file("Source A"));
        await expect(slide).toHaveAttribute("data-paper-id", items[1]);
      } else {
        await slide.getByRole("button", { name: "下载 PDF 并阅读" }).evaluate((el: HTMLButtonElement, double) => {
          el.click();
          if (double) el.click();
        }, scenario === "stay");
      }
      const id = await started.promise;
      const result = page.waitForResponse((r) => r.url().endsWith("/" + id + "/download"));
      let target = "/triage";
      const editor = page.getByLabel("论文笔记", { exact: true });
      if (scenario === "list") {
        await page.locator("[data-queue-id]").filter({ hasText: "Delayed article 96" }).click();
      } else if (next || scenario === "newer") {
        if (upload) {
          await slide.hover({ position: { x: 150, y: 60 } });
          await page.mouse.wheel(0, 580);
        } else {
          await page.getByRole("button", { name: "下一篇", exact: true }).click();
        }
        await expect(slide).toContainText("Delayed article 96");
        await expect(slide).toHaveAttribute("data-paper-id", items[2]);
        if (scenario === "newer") {
          await slide.getByRole("button", { name: "下载 PDF 并阅读" }).click();
          await expect(page.locator('[data-pdf-page="1"]')).toContainText("Subsequent request");
          target = "/reader/" + papers.at(-1);
        }
      } else if (!stay) {
        await page.locator('a[href="/library"]:visible').first().click();
        const link = page.locator(`a[href="/reader/${paper.id}"]:visible`).first();
        await expect(link).toBeVisible();
        if (scenario === "return") {
          await page.goBack();
          await expect(slide).toBeVisible();
        } else {
          await link.click();
          target = "/reader/" + paper.id;
          await editor.fill("Only B");
          if (scenario === "saved") await expect(page.getByText("已自动保存", { exact: true })).toBeVisible();
        }
      }
      release.resolve();
      expect((await result).status()).toBe(scenario === "saved" ? 502 : 200);
      if (stay) {
        await expect(page.locator('[data-pdf-page="1"]')).toContainText("Source A");
        await expect(page).toHaveURL("/reader/" + id);
        await page.goBack();
        await expect(slide).toHaveAttribute("data-paper-id", items[1]);
        await expect(slide).toContainText("Delayed article 98");
      } else {
        if (scenario === "saved" || scenario === "draft") {
          await expect(page.getByText("已自动保存", { exact: true })).toBeVisible();
          await expect(editor).toHaveValue("Only B");
          await expect(editor).toBeFocused();
        } else {
          // Allow the download continuation and a subsequent route transition to settle.
          await page.waitForTimeout(600);
        }
        if (next) {
          // Moving past the first card records an addressable return point.
          // A late PDF must leave that card selected, including on reload.
          const position = { source: "radar", item: items[2], view: "overview", slide: "0" };
          await expect(page).toHaveURL("/triage?" + new URLSearchParams(position));
          await expect(slide).toHaveAttribute("data-paper-id", items[2]);
          await page.reload();
          await expect(slide).toHaveAttribute("data-paper-id", items[2]);
          await expect(slide).toContainText("Delayed article 96");
          await expect(page).toHaveURL("/triage?" + new URLSearchParams(position));
        } else {
          await expect(page).toHaveURL(target);
        }
        if (scenario === "newer") {
          await expect(page.locator('[data-pdf-page="1"]')).toContainText("Subsequent request");
        }
        expect((await (await request.get("/api/papers/" + id + "/notes")).json()).note).toBeFalsy();
      }
      expect(transfers).toBe(scenario === "newer" ? 2 : 1);
    } finally {
      release.resolve();
      await page.unrouteAll({ behavior: "wait" });
      for (const id of papers) await request.delete("/api/papers/" + id);
      for (const id of items) await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
    }
  });
}

for (const back of ["browser", "reader"] as const) {
  test("Today review keeps its own search on " + back + " return from a library PDF", async ({ page, request }) => {
    const title = "Estuary measurements " + randomUUID();
    const response = await request.post("/api/papers/import", { multipart: {
      title, file: { name: "field.pdf", mimeType: "application/pdf", buffer: buildFixturePdf([title, "Station two"]) },
    } });
    const { paper } = await response.json();
    try {
      await page.goto("/triage");
      const search = page.getByRole("searchbox", { name: "搜索论文" });
      await search.fill("regular query");
      const saved = page.getByRole("button", { name: "已收藏", exact: true });
      await saved.click();
      await expect(saved).toHaveAttribute("aria-pressed", "true");
      await page.goto("/triage?from=today");
      await expect(search).toHaveValue("");
      const source = page.locator("[data-feed-source-library]");
      await source.click();
      const active = page.locator('[data-active-slide="true"]');
      await expect(active).toHaveAttribute("data-paper-id", "lib:" + paper.id);
      const filtered = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/radar" &&
        r.headers()["x-folio-query"] === "Estuary");
      await search.fill("Estuary");
      await filtered;
      await active.getByRole("button", { name: "打开阅读器" }).click();
      await expect(page).toHaveURL("/reader/" + paper.id);
      await expect(page.locator('[data-pdf-page="1"]')).toContainText("Estuary measurements");
      if (back === "browser") await page.goBack();
      else await page.getByRole("link", { name: "返回待审阅", exact: true }).click();
      await expect(search).toHaveValue("Estuary");
      await expect(source).toHaveAttribute("aria-pressed", "true");
      await expect(active).toHaveAttribute("data-paper-id", "lib:" + paper.id);
      await expect(active).toContainText(title);
      expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
        from: "today", source: "library", item: "lib:" + paper.id, view: "overview", slide: "0",
      });
      await page.goto("/triage?from=today");
      await expect(search).toHaveValue("");
      await expect(source).toHaveAttribute("aria-pressed", "false");
      await page.goto("/triage");
      await expect(search).toHaveValue("regular query");
      await expect(saved).toHaveAttribute("aria-pressed", "true");
    } finally {
      await request.delete("/api/papers/" + paper.id);
    }
  });
}
