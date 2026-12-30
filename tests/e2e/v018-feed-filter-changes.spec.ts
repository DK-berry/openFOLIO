import { join } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";

const titles = {
  graph: "Semi-Supervised Classification with Graph Convolutional Networks",
  binary: "Observation of Gravitational Waves from a Binary Black Hole Merger",
  bert: "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding",
  vit: "An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale",
  residual: "Deep Residual Learning for Image Recognition",
  attention: "Attention Is All You Need",
  squad: "SQuAD: 100,000+ Questions for Machine Comprehension of Text",
};
type Paper = keyof typeof titles;
const ids = new Map<Paper, string>();
const item = (paper: Paper) => "lib:" + ids.get(paper);
const rows = (page: Page) => page.locator("[data-library-feed-list] [data-library-row]");
const search = (page: Page) => page.getByRole("searchbox", { name: "搜索论文" });
const list = (page: Page) => page.getByRole("button", { name: "列表", exact: true });
const library = (page: Page) => page.locator("[data-feed-source-library]");
const visual = (page: Page) => page.locator("[data-library-feed-bar] button").last();
const active = (page: Page) => page.locator("[data-active-slide=true]");

test.beforeAll(async ({ request }) => {
  for (const key of Object.keys(titles) as Paper[]) {
    const title = titles[key];
    const response = await request.post("/api/papers/import",
      ["graph", "binary", "bert"].includes(key) ? { data: { title, externalUrl: "https://example.org/" + key, lookupRemote: false } } : {
        multipart: { title, file: {
          name: key + ".pdf", mimeType: "application/pdf", buffer: buildFixturePdf([title, "Fixture page two"]),
        } },
      });
    expect(response.ok(), await response.text()).toBeTruthy();
    ids.set(key, (await response.json()).paper.id);
  }
});
test.afterAll(async ({ request }) => {
  for (const id of ids.values()) await request.delete("/api/papers/" + id);
});

async function shot(page: Page, name: string) {
  if (process.env.CAPTURE_FIX_SHOTS)
    await page.screenshot({ path: join(process.env.CAPTURE_FIX_SHOTS, name + ".png"), animations: "disabled" });
}

async function openList(page: Page, today = false) {
  await page.goto(today ? "/triage?from=today" : "/triage");
  await library(page).click();
  await expect(active(page)).toHaveAttribute("data-paper-id", item("squad"));
  if (today) await visual(page).click();
  await list(page).click();
  await expect(rows(page)).toHaveCount(today ? 4 : 7);
}

async function checkList(page: Page, query: string, count: number, paper?: Paper, pdf = false) {
  await expect(library(page)).toHaveAttribute("aria-pressed", "true");
  await expect(visual(page)).toHaveAttribute("aria-pressed", String(pdf));
  await expect(list(page)).toHaveAttribute("aria-pressed", "true");
  await expect(search(page)).toHaveValue(query);
  await expect(rows(page)).toHaveCount(count);
  if (paper) await expect(rows(page).locator("[aria-current=true]")).toContainText(titles[paper]);
  else await expect(page.getByText("没有符合条件的论文")).toBeVisible();
  const params = new URL(page.url()).searchParams;
  expect(params.get("source")).toBe("library");
  expect(params.get("filter")).toBe(pdf ? "visual" : null);
  if (query) expect(decodeURIComponent(page.url())).not.toContain(query);
  if (paper) {
    expect(params.get("item")).toBe(item(paper));
    expect(params.get("view")).toBe("overview");
    expect(params.get("slide")).toBe("0");
  } else {
    for (const key of ["item", "view", "slide"]) expect(params.has(key)).toBe(false);
  }
}

test("A regular list follows the filtered paper without a click, including after clearing", async ({ page }) => {
  await openList(page);
  await expect(rows(page).locator("[aria-current=true]")).toContainText(titles.squad);
  await search(page).fill("Residual");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText(titles.residual);
  await checkList(page, "Residual", 1, "residual");
  await shot(page, "regular-before-refresh");
  await page.reload();
  await checkList(page, "Residual", 1, "residual");
  await shot(page, "regular-reloaded");
  await search(page).clear();
  await checkList(page, "", 7, "residual");
  await page.reload();
  await checkList(page, "", 7, "residual");
  await rows(page).filter({ hasText: titles.attention }).getByRole("button", { name: /Attention/ }).click();
  await expect(active(page)).toHaveAttribute("data-paper-id", item("attention"));
  await page.reload();
  await expect(active(page)).toContainText(titles.attention);
  expect(new URL(page.url()).searchParams.get("item")).toBe(item("attention"));
});

test("PDF-only list drops an excluded paper even after changing perspective", async ({ page }) => {
  await openList(page);
  await rows(page).getByRole("button", { name: /Graph Convolutional/ }).click();
  await expect(active(page)).toHaveAttribute("data-paper-id", item("graph"));
  await active(page).locator('[data-perspective-tab="model"]').click();
  await expect(page).toHaveURL(/view=model/);
  await list(page).click();
  await visual(page).click();
  await expect(rows(page)).toHaveCount(4);
  await checkList(page, "", 4, "squad", true);
  await shot(page, "subset-before-refresh");
  await page.reload();
  await checkList(page, "", 4, "squad", true);
  await shot(page, "subset-reloaded");
  await page.locator("[data-library-feed-bar] button").first().click();
  await checkList(page, "", 7, "squad");
});

for (const [back, query] of [["top", "Residual"], ["browser", "韧性"]]) {
  test("Today PDF list retains later edits on " + back + " return and consecutive reloads", async ({ page }) => {
    await page.goto("/triage");
    await search(page).fill("Binary");
    await openList(page, true);
    await search(page).fill("Attention");
    await expect(rows(page)).toHaveCount(1);
    await rows(page).getByRole("button", { name: "去精读" }).click();
    await expect(page).toHaveURL("/reader/" + ids.get("attention"));
    await expect(page.locator('[data-pdf-page="1"]')).toContainText(titles.attention);
    if (back === "top") await page.getByRole("link", { name: "返回待审阅", exact: true }).click();
    else await page.goBack();
    await checkList(page, "Attention", 1, "attention", true);
    await search(page).fill(query);
    await expect(rows(page)).toHaveCount(back === "top" ? 1 : 0);
    await checkList(page, query, back === "top" ? 1 : 0, back === "top" ? "residual" : undefined, true);
    await shot(page, back + "-before-refresh");
    for (let i = 1; i <= 2; ++i) {
      await page.reload();
      await checkList(page, query, back === "top" ? 1 : 0, back === "top" ? "residual" : undefined, true);
      expect(new URL(page.url()).searchParams.get("from")).toBe("today");
      await shot(page, back + "-reloaded-" + i);
    }
    await search(page).fill("Residual");
    await checkList(page, "Residual", 1, "residual", true);
    await page.goto("/triage");
    await expect(search(page)).toHaveValue("Binary");
    await page.goBack();
    await checkList(page, "Residual", 1, "residual", true);
    await page.goForward();
    await expect(search(page)).toHaveValue("Binary");
  });
}

test("An explicit link wins on entry, then accepts private edits and leaves ordinary search intact", async ({ page }) => {
  await page.goto("/triage");
  await list(page).click();
  await search(page).fill("Binary");
  const link = "/triage?" + new URLSearchParams({ source: "library", item: item("attention"), view: "model", slide: "1" });
  await page.goto(link);
  await expect(rows(page).locator("[aria-current=true]")).toContainText(titles.attention);
  await expect(search(page)).toHaveValue("");
  expect(new URL(page.url()).searchParams.get("slide")).toBe("1");
  await search(page).fill("Residual");
  await expect(rows(page)).toHaveCount(1);
  await checkList(page, "Residual", 1, "residual");
  await shot(page, "direct-before-refresh");
  await page.reload();
  await checkList(page, "Residual", 1, "residual");
  await shot(page, "direct-reloaded");
  const tab = await page.context().newPage();
  await tab.goto(page.url());
  await expect(tab.locator("[aria-current=true], [data-active-slide=true]").filter({ hasText: titles.residual })).toBeVisible();
  await expect(search(tab)).toHaveValue("");
  await tab.close();
  await rows(page).getByRole("button", { name: "去精读" }).click();
  await expect(page).toHaveURL("/reader/" + ids.get("residual"));
  await page.getByRole("link", { name: "返回待审阅", exact: true }).click();
  await checkList(page, "Residual", 1, "residual");
  await page.goto("/triage");
  await expect(search(page)).toHaveValue("Binary");
});

test("A fresh swipe search survives immediate reload, no results and clearing", async ({ page }) => {
  await page.goto("/triage?from=today");
  await library(page).click();
  await expect(active(page)).toHaveAttribute("data-paper-id", item("squad"));
  await visual(page).click();
  await search(page).fill("Residual");
  await page.reload();
  await expect(active(page)).toHaveAttribute("data-paper-id", item("residual"));
  await expect(search(page)).toHaveValue("Residual");
  await search(page).fill("韧性");
  await expect(page.getByText("没有符合条件的论文")).toBeVisible();
  await page.reload();
  await expect(search(page)).toHaveValue("韧性");
  await expect(visual(page)).toHaveAttribute("aria-pressed", "true");
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
    from: "today", source: "library", filter: "visual",
  });
  await page.getByRole("button", { name: "清空筛选", exact: true }).click();
  await expect(active(page)).toHaveAttribute("data-paper-id", item("squad"));
  await expect(search(page)).toHaveValue("");
  await expect(visual(page)).toHaveAttribute("aria-pressed", "false");
  await shot(page, "swipe-clear");
});
