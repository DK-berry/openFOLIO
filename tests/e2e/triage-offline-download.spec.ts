import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";

test("an offline download keeps its saved paper, explains the failure and retries the same PDF", async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 750 });
  const ids: string[] = [];
  const attempts: string[] = [];
  const saved = page.getByRole("button", { name: "已收藏", exact: true });
  const counts = async () => (await (await request.get("/api/radar/counts?stream=latest&groupStatuses=1")).json()).statuses;
  const before = await counts();
  try {
    for (const score of [100, 97]) {
      const doi = "10.1016/j.example." + randomUUID();
      const result = await request.post("/api/radar", { data: {
        title: "Offline survey " + score,
        authors: [], uniqueKey: "doi:" + doi, doi, aiScore: score,
        externalUrl: "https://doi.org/" + doi,
      } });
      expect(result.status()).toBe(201);
      ids.push((await result.json()).id);
    }
    await page.route("**/api/papers/*/download", async (route) => {
      const path = new URL(route.request().url()).pathname;
      attempts.push(path);
      if (attempts.length === 1) return route.abort("internetdisconnected");
      const response = await request.post(path, { multipart: {
        file: { name: "retry.pdf", mimeType: "application/pdf", buffer: buildFixturePdf(["Offline survey 100", "Contents"]) },
      } });
      await route.fulfill({ response });
    });
    await page.goto("/triage");
    const slide = page.locator("[data-active-slide=true]");
    await expect(slide).toHaveAttribute("data-paper-id", ids[0]);
    await slide.getByRole("button", { name: "下载 PDF 并阅读" }).click();
    await expect(page).toHaveURL(/\/reader\//);
    const paper = new URL(page.url()).pathname.split("/").at(-1);
    await expect(page.locator(".toast")).toContainText("论文已收藏，PDF 下载失败");
    const record = async () => (await (await request.get("/api/papers/" + paper)).json());
    expect(await record()).toMatchObject({ title: "Offline survey 100" });
    await page.locator(".toast button").click();
    await page.locator("[data-reader-more-btn]").click();
    await page.getByRole("menu").getByRole("button", { name: "获取 PDF", exact: true }).click();
    await expect.poll(record).toMatchObject({ pdfStatus: "ready" });
    expect(attempts).toEqual(Array(2).fill("/api/papers/" + paper + "/download"));
    await page.goBack();
    await expect(slide).toHaveAttribute("data-paper-id", ids[1]);
    await expect(saved).toContainText(String((before?.saved ?? 0) + 1));
    expect((await counts()).saved).toBe((before?.saved ?? 0) + 1);
    await saved.click();
    await expect(slide).toHaveAttribute("data-paper-id", ids[0]);
    await expect(page.getByText(/论文已收藏，PDF 下载失败/)).toHaveCount(0);
  } finally {
    if (attempts.length) await request.delete("/api/papers/" + attempts[0].split("/")[3]);
    for (const id of ids) await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
  }
});
