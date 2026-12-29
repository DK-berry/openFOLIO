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

test("a zoom in the same frame as a scroll preserves the physical page and its offset", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 840 });
  const id = await upload(page, Array.from({ length: 8 }, (_, i) => "Observation " + (i + 1)));
  await page.goto(`/reader/${id}`);
  const pane = page.locator("[data-pdf-pane]");
  await expect(pane.locator('[data-pdf-page="1"] [class*="textLayer"]')).toContainText("Observation");
  const third = pane.locator('[data-pdf-page="3"]');
  const before = await page.getByRole("button", { name: "放大", exact: true }).evaluate((zoom) => {
    const view = document.querySelector<HTMLElement>("[data-pdf-pane]")!;
    const sheet = view.querySelector<HTMLElement>('[data-pdf-page="3"]')!;
    const { top, height } = sheet.getBoundingClientRect();
    view.scrollTop += top - view.getBoundingClientRect().top + height * 0.17;
    if (!(zoom instanceof HTMLButtonElement)) throw new Error("Missing zoom control");
    zoom.click();
    return height;
  });
  await expect.poll(() => third.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThan(before);
  const check = async () => {
    await expect(page.locator("[data-current-page]")).toHaveAttribute("data-current-page", "3");
    await expect(third.locator('[class*="textLayer"]')).toContainText("Observation 3");
    const offset = await third.evaluate(el => {
      const box = el.getBoundingClientRect();
      return (el.closest("[data-pdf-pane]")!.getBoundingClientRect().top - box.top) / box.height;
    });
    expect(Math.abs(offset - 0.17)).toBeLessThan(0.01);
  };
  await check();
  await page.getByRole("button", { name: "适应宽度" }).click();
  await page.setViewportSize({ width: 1160, height: 840 });
  await expect.poll(() => third.evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(before);
  await check();
});

test("initial text is inserted together and resizing preserves the selected passage", async ({ page }) => {
  test.setTimeout(90_000);
  const id = await upload(page, [
    "Opening observation. " + "Measurements and controls. ".repeat(20) + "Final observation.",
    "Appendix.",
  ]);
  await page.setViewportSize({ width: 1440, height: 840 });
  await page.addInitScript(() => {
    new MutationObserver((changes) => {
      for (const { target, addedNodes, removedNodes } of changes) {
        if (!(target instanceof HTMLElement) || !target.matches('[class*="textLayer"]')) continue;
        if (removedNodes.length) target.dataset.removed = "true";
        if (addedNodes.length) target.dataset.inserted = String(addedNodes.length);
      }
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto(`/reader/${id}`);
  const sheet = page.locator('[data-pdf-page="1"]');
  const layer = sheet.locator('[class*="textLayer"]').first();
  await expect(layer).toContainText("Final observation.", { timeout: 20_000 });
  const original = await layer.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return {
      inserted: Number(el.getAttribute("data-inserted")),
      count: el.childNodes.length,
      selected: selection.toString(),
      ratio: range.getBoundingClientRect().height / el.getBoundingClientRect().height,
    };
  });
  expect(original.count).toBeGreaterThan(1);
  expect(original.inserted).toBe(original.count);
  expect(original.selected).toContain("Final observation.");

  const canvas = sheet.locator("canvas");
  const canvasWidth = async () => Number(await canvas.getAttribute("width"));
  const initialWidth = await canvasWidth();
  await page.setViewportSize({ width: 1024, height: 840 });
  await expect.poll(canvasWidth).toBeLessThan(initialWidth);
  expect(await canvasWidth()).toBeGreaterThan(0);
  await expect(layer).toContainText("Final observation.");
  const current = await layer.evaluate((el) => {
    const selection = window.getSelection()!;
    return {
      selected: selection.toString(),
      ratio: selection.rangeCount
        ? selection.getRangeAt(0).getBoundingClientRect().height / el.getBoundingClientRect().height
        : 0,
    };
  });
  expect(current.selected).toBe(original.selected);
  expect(Math.abs(current.ratio - original.ratio)).toBeLessThan(0.01);
  await expect(layer).not.toHaveAttribute("data-removed", "true");
});

test("replacing the attachment clears the old selectable text and its range", async ({ page }) => {
  const id = await upload(page, ["Original measurements", "Original appendix"]);
  await page.goto(`/reader/${id}`);
  const layer = page.locator('[data-pdf-page="1"] [class*="textLayer"]').first();
  await expect(layer).toContainText("Original measurements", { timeout: 20_000 });
  await layer.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  expect(await page.evaluate(() => window.getSelection()?.toString())).toContain("Original measurements");
  const replace = { name: "替换 PDF", exact: true };
  const more = page.locator("[data-reader-more-btn]");
  if (await more.isVisible()) await more.click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", replace).click();
  await (await chooser).setFiles({
    name: "revised.pdf",
    mimeType: "application/pdf",
    buffer: buildFixturePdf(["Revised measurements", "Revised appendix"]),
  });
  const confirmation = page.getByRole("dialog", replace);
  await expect(confirmation).toContainText("revised.pdf");
  const uploadResponse = page.waitForResponse(`**/api/papers/${id}/download`);
  await confirmation.getByRole("button", replace).click();
  expect((await uploadResponse).status()).toBe(200);
  await expect(layer).toContainText("Revised measurements");
  await expect(page.locator("[data-pdf-pane]")).not.toContainText("Original measurements");
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
});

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

test("parallel zoom keeps the same visible PDF passage and page, including the bottom", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1540, height: 1000 });
  const left = await upload(page, ["Left reader"]);
  const right = await upload(page, Array.from({ length: 16 }, (_, i) =>
    (`Page ${i + 1} includes control observations. `).repeat(36),
  ));
  await page.goto(`/reader/${left}`);
  await page.locator("[data-reader-parallel-btn]").click();
  await page.locator(`[data-parallel-candidate="${right}"]`).click();
  const pane = page.locator("[data-parallel-right-pane]");
  await expect(pane.locator("canvas").first()).toBeVisible();
  const controls = pane.locator("header button");

  for (const n of [3, 10, 16]) {
    const target = pane.locator(`[data-secondary-page="${n}"]`);
    await target.evaluate((el, n) => {
      const host = el.parentElement!;
      const box = el.getBoundingClientRect();
      host.scrollTop = n === 16 ? host.scrollHeight :
        host.scrollTop + box.top - host.getBoundingClientRect().top +
        (n === 10 ? 0.14 * box.height : 0);
    }, n);
    const point = () => target.evaluate((el) => {
      const host = el.parentElement!;
      const frame = host.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return {
        offset: (frame.top - box.top) / box.height,
        height: box.height,
        visible: Math.min(box.bottom, frame.bottom) - Math.max(box.top, frame.top),
        bottom: host.scrollHeight - host.scrollTop - host.clientHeight,
      };
    });
    await expect(pane.locator("header")).toContainText(`${n}/16`);
    await expect(target.locator("canvas")).toBeInViewport();
    const before = await point();
    for (const direction of [1, 0]) {
      for (let step = 0; step < 3; step++) await controls.nth(direction).click();
      const ratio = async () => (await point()).height / before.height;
      if (direction === 1) await expect.poll(ratio).toBeGreaterThan(1.2);
      else await expect.poll(ratio).toBeCloseTo(1, 1);
      await expect.poll(async () => (await point()).visible).toBeGreaterThan(500);
      await expect.poll(async () => {
        const pos = await point();
        return n === 16 ? pos.bottom / pos.height : Math.abs(pos.offset - before.offset);
      }).toBeLessThan(0.01);
      await expect(pane.locator("header")).toContainText(`${n}/16`);
      await expect(target.locator("canvas")).toBeInViewport();
    }
  }
});
