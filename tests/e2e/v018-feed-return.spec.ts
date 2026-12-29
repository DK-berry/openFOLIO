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
