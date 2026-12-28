import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";

for (const scenario of ["stay", "next", "newer", "list", "return", "draft", "saved"] as const) {
  test("delayed inbox download respects reader intent: " + scenario, async ({ page, request }) => {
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
      if (scenario === "saved") return route.fulfill({ status: 502, json: {} });
      const response = await request.post(path, { multipart: { file: file(first ? "Source A" : "Subsequent request") } });
      await route.fulfill({ response });
    });
    try {
      for (const score of [100, 98, 96]) {
        const r = await request.post("/api/radar", { data: {
          title: "Delayed article " + score + " " + randomUUID(),
          authors: [], uniqueKey: "title:" + randomUUID(), aiScore: score,
          externalUrl: "https://arxiv.org/abs/1706." + String(score).padStart(5, "0"),
        } });
        expect(r.status()).toBe(201);
        items.push((await r.json()).id);
      }
      const imported = await request.post("/api/papers/import", {
        multipart: { title: "Article B " + randomUUID(), file: file("Source B") },
      });
      const { paper } = await imported.json();
      papers.push(paper.id);
      await page.goto("/triage");
      if (scenario === "list") await page.getByRole("button", { name: "列表", exact: true }).click();
      const slide = scenario === "list" ? page.locator("main") : page.locator('[data-active-slide="true"]');
      await expect(slide).toContainText("Delayed article 100");
      await slide.getByRole("button", { name: "下载 PDF 并阅读" }).evaluate((el: HTMLButtonElement, double) => {
        el.click();
        if (double) el.click();
      }, scenario === "stay");
      const id = await started.promise;
      const result = page.waitForResponse((r) => r.url().endsWith("/" + id + "/download"));
      let target = "/triage";
      const editor = page.getByLabel("论文笔记", { exact: true });
      if (scenario === "list") {
        await page.locator("[data-queue-id]").filter({ hasText: "Delayed article 96" }).click();
      } else if (scenario === "next" || scenario === "newer") {
        await page.getByRole("button", { name: "下一篇", exact: true }).click();
        await expect(slide).toContainText("Delayed article 96");
        if (scenario === "newer") {
          await slide.getByRole("button", { name: "下载 PDF 并阅读" }).click();
          await expect(page.locator('[data-pdf-page="1"]')).toContainText("Subsequent request");
          target = "/reader/" + papers.at(-1);
        }
      } else if (scenario !== "stay") {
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
      if (scenario === "stay") {
        await expect(page.locator('[data-pdf-page="1"]')).toContainText("Source A");
        await expect(page).toHaveURL("/reader/" + id);
      } else {
        if (scenario === "saved" || scenario === "draft") {
          await expect(page.getByText("已自动保存", { exact: true })).toBeVisible();
          await expect(editor).toHaveValue("Only B");
          await expect(editor).toBeFocused();
        } else {
          // Allow the download continuation and a subsequent route transition to settle.
          await page.waitForTimeout(600);
        }
        await expect(page).toHaveURL(target);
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
