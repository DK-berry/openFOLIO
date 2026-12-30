import { expect, test } from "@playwright/test";

test("library review keeps publication precision and translates the paper only on request", async ({ page, request }) => {
  const title = "Seasonal water survey " + crypto.randomUUID();
  const added = await request.post("/api/papers/search", {
    data: {
      title, year: 2017, venueName: "Journal of Lake Surveys",
      abstract: "We sampled ten lakes in spring and summer.", downloadOaPdf: false,
    },
  });
  expect(added.ok()).toBeTruthy();
  const { paper } = await added.json();
  const calls: { path: string; confirmed: boolean }[] = [];
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/translate")) calls.push({ path, confirmed: req.postDataJSON().confirmed });
  });
  try {
    await page.setViewportSize({ width: 820, height: 580 });
    await page.goto("/triage");
    await page.locator("[data-feed-source-library]").click();
    await page.getByRole("searchbox", { name: "搜索论文" }).fill(title);
    const active = page.locator("[data-active-slide=true]");
    await expect(active).toHaveAttribute("data-paper-id", "lib:" + paper.id);
    await expect(active).toContainText("Journal of Lake Surveys");
    await expect(active).toContainText("2017");
    await expect(active).not.toContainText("2017-01-01");
    expect(calls).toEqual([]);
    const path = "/api/papers/" + paper.id + "/translate";
    const response = page.waitForResponse((res) => new URL(res.url()).pathname === path);
    await active.locator("[data-bilingual-toggle]").click();
    expect((await response).status()).toBe(200);
    await expect(active.getByRole("link", { name: "模型设置" })).toHaveAttribute("href", "/settings?tab=models");
    await expect(active).toContainText("We sampled ten lakes");
    expect(calls).toEqual([{ path, confirmed: false }]);

    await page.route("**" + path, (route) => {
      const confirmed = route.request().postDataJSON().confirmed;
      return route.fulfill({ json: {
        mode: confirmed ? "llm" : "confirm", cached: false,
        translationZh: confirmed ? "春夏两季采样。" : "",
      } });
    });
    await active.getByRole("button", { name: "重试翻译" }).click();
    const send = active.getByRole("button", { name: "发送摘要并翻译" });
    await expect(send).toBeVisible();
    expect(calls).toEqual([{ path, confirmed: false }, { path, confirmed: false }]);
    await send.click();
    await expect(active).toContainText("春夏两季采样。");
    expect(calls.at(-1)).toEqual({ path, confirmed: true });
  } finally {
    await request.delete("/api/papers/" + paper.id);
  }
});
