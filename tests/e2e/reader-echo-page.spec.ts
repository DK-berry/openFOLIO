import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";

async function upload(page: Page, pages: string[]) {
  const response = await page.request.post("/api/papers/import", {
    multipart: {
      title: "Echo " + randomUUID(),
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

test("parallel from an echo locates unique PDF text and leaves the left reader in place", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 840 });
  const term = "mineral" + randomUUID().slice(0, 8);
  const right = await upload(page, [
    "The opening page records the " + term + " control.",
    "An unrelated description of instruments.",
    "Supplementary figures are presented separately.",
    "The " + term + " signal was measured twice.",
  ]);
  const left = await upload(page, [term + " observations.", "Control group."]);
  await page.goto(`/reader/${left}`);
  const pane = page.locator("[data-pdf-pane]");
  await pane.locator("canvas").first().waitFor();
  await pane.evaluate((el) => { el.scrollTop = 137; });
  const position = () => pane.evaluate((el) => {
    const box = el.querySelector('[data-pdf-page="1"]')!.getBoundingClientRect();
    return (el.getBoundingClientRect().top - box.top) / box.height;
  });
  const start = await position();
  expect(start).toBeGreaterThan(0);
  await page.locator("[data-reader-echo-btn][data-has-items=true]").click();
  const card = page.locator(`[data-echo-item="paper_snippet:${right}:4"]`);
  await expect(card).toContainText(term);
  await card.getByRole("button", { name: /并排对照/ }).click();
  const compare = page.locator("[data-parallel-right-pane]");
  await expect(compare.locator("canvas").first()).toBeAttached({ timeout: 20_000 });
  await expect(compare.locator("header")).toContainText("4/4");
  await expect(compare.locator('[data-secondary-page="4"] canvas')).toBeInViewport();
  await expect(compare.locator('[data-echo-location="verified"]')).toBeVisible();
  await expect(compare.locator('[data-secondary-page="4"] [data-echo-rect]').first()).toBeInViewport();
  await expect.poll(position).toBeCloseTo(start, 2);
  await compare.locator("header button").last().click();
  await expect.poll(position).toBeCloseTo(start, 2);
  // A coincidental default to the first page is insufficient.
  await page.locator("[data-reader-echo-btn][data-has-items=true]").click();
  await page.locator(`[data-echo-item="paper_snippet:${right}:1"]`)
    .getByRole("button", { name: /并排对照/ }).click();
  await expect(compare.locator('[data-echo-location="verified"]')).toBeVisible({ timeout: 20_000 });
  await expect(compare.locator('[data-secondary-page="1"] [data-echo-rect]').first()).toBeInViewport();
});

test("stale, wrong-page and repeated quotes never masquerade as a verified page", async ({ page }) => {
  test.setTimeout(100_000);
  await page.setViewportSize({ width: 1440, height: 840 });
  const term = "isotope" + randomUUID().slice(0, 8);
  const repeated = `The ${term} sample was checked twice.`;
  const right = await upload(page, [
    "Opening page with unrelated text.",
    `The ${term} record has a different version.`,
    `The ${term} record has a different page.`,
    repeated + " " + repeated,
  ]);
  const left = await upload(page, [term]);
  await page.route("**/api/reader/echo?*", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    for (const item of data.items) {
      if (item.paperId !== right) continue;
      if (item.page === 2) item.source.pdfSha256 = "a".repeat(64);
      if (item.page === 3) item.excerpt = item.quote = repeated;
      if (item.page === 4) {
        // Simulate an old sender that failed to reject a duplicate.
        const other = data.items.find((x: { page: number }) => x.page === 3);
        item.source = { ...other.source, pages: [4] };
        item.excerpt = item.quote = repeated;
      }
    }
    await route.fulfill({ response, json: data });
  });
  await page.goto(`/reader/${left}`);
  for (const number of [2, 3, 4]) {
    await page.locator("[data-reader-echo-btn][data-has-items=true]").click();
    const card = page.locator(`[data-echo-item="paper_snippet:${right}:${number}"]`);
    await card.getByRole("button", { name: /并排对照/ }).click();
    const compare = page.locator("[data-parallel-right-pane]");
    await expect(compare.locator('[data-echo-location="unverified"]')).toBeVisible({ timeout: 20_000 });
    await expect(compare.locator("header")).toContainText("1/4");
    await expect(compare.locator("[data-echo-rect]")).toHaveCount(0);
    await compare.locator("header button").last().click();
  }
});
