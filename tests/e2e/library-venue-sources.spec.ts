import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("review retains an untracked venue and the year and journal of an imported reference", async ({ page, request }) => {
  const seed = await request.post("/api/radar", { data: {
    title: "River survey " + randomUUID(), uniqueKey: "title:" + randomUUID(),
    authors: [], venueFullName: "Earth and Space Forum", publishedAt: "2022-01-01",
    externalUrl: "https://example.org/earth", aiScore: 99,
  } });
  expect(seed.status()).toBe(201);
  const { id } = await seed.json();
  const save = await request.post("/api/radar/" + id + "/triage", { data: { action: "save" } });
  const { paper } = await save.json();
  let referenceId: string | undefined;
  try {
    const active = page.locator("[data-active-slide=true]");
    await page.goto("/triage");
    await page.locator("[data-feed-source-library]").click();
    await expect(active).toHaveAttribute("data-paper-id", "lib:" + paper.id);
    await expect(active).toContainText("Earth and Space Forum");
    await expect(active).toContainText("2022-01-01");
    expect((await (await request.get("/api/papers/" + paper.id)).json()).metadata).toEqual(paper.metadata);

    const title = "Network of references " + randomUUID();
    await page.route("**/api/papers/" + paper.id + "/related", (route) => route.fulfill({
      json: { paperId: paper.id, earlierWorks: [
        { title, authors: ["A. Researcher"], venue: "地理学报", year: 2015, url: "https://example.org/references" },
      ] },
    }));
    await page.goto("/library");
    await page.getByRole("button", { name: "卡片视图" }).click();
    await page.locator('[data-open-related="' + paper.id + '"]').click();
    const result = page.waitForResponse((r) => r.url().endsWith("/api/papers/import") && r.request().method() === "POST");
    await page.getByRole("button", { name: "导入文献库" }).click();
    referenceId = (await (await result).json()).paper.id;
    await page.goto("/triage");
    await page.locator("[data-feed-source-library]").click();
    await expect(active).toHaveAttribute("data-paper-id", "lib:" + referenceId);
    await expect(active).toContainText("地理学报");
    await expect(active).toContainText("2015");
    await expect(active).not.toContainText("2015-01-01");
  } finally {
    if (referenceId) await request.delete("/api/papers/" + referenceId);
    await request.delete("/api/papers/" + paper.id);
    await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
  }
});

test("reviewing a year never pre-fills an invented day and undo restores year precision", async ({ page, request }) => {
  const add = await request.post("/api/papers/search", {
    data: { title: "Annual analysis " + randomUUID(), year: 2017, downloadOaPdf: false },
  });
  const { paper } = await add.json();
  try {
    await page.goto("/library");
    await page.locator('[data-library-row="' + paper.id + '"]').getByLabel("论文操作").selectOption("review");
    const field = page.getByRole("region", { name: "发表日期" });
    const year = field.getByText("2017", { exact: true });
    await expect(year).toBeVisible();
    await field.getByRole("button", { name: "修订" }).click();
    const edit = field.getByRole("textbox");
    await expect(edit).toHaveValue("");
    await expect(edit).toHaveAttribute("placeholder", "2017-MM-DD");
    await edit.fill("2017-01-01");
    await field.getByRole("button", { name: "保存" }).click();
    await expect(field.getByText("2017-01-01", { exact: true })).toBeVisible();
    await field.getByRole("button", { name: /撤销/ }).click();
    await expect(year).toBeVisible();
  } finally {
    await request.delete("/api/papers/" + paper.id);
  }
});
