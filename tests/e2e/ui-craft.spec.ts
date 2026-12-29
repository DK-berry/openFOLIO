import { buildFixturePdf } from "../fixtures/reader-pdf";
import { randomUUID } from "node:crypto";
import { expect, test, type Locator } from "@playwright/test";

async function bounds(panel: Locator, width: number, height: number) {
  await expect(panel).toBeVisible();
  const rect = (await panel.boundingBox())!;
  expect(rect.x).toBeGreaterThanOrEqual(16);
  expect(rect.y).toBeGreaterThanOrEqual(16);
  expect(rect.x + rect.width).toBeLessThanOrEqual(width - 16);
  expect(rect.y + rect.height).toBeLessThanOrEqual(height - 16);
}

for (const locale of ["zh-CN", "en-US"] as const) {
  test.describe(locale, () => {
    test.use({ locale });
    for (const colorScheme of ["light", "dark"] as const) {
      for (const [width, height] of [[1440, 900], [1180, 760]]) {
        test(`workspace controls and portals at ${width}×${height}, ${colorScheme}`, async ({ page }) => {
          const errors: string[] = [];
          page.on("pageerror", (e) => errors.push(e.message));
          await page.setViewportSize({ width, height });
          await page.addInitScript((theme) => localStorage.setItem("folio-theme", theme), colorScheme);
          await page.goto("/library");
          const root = page.locator("html");
          await expect(root).toHaveAttribute("data-locale", locale);
          await expect(root).toHaveAttribute("data-theme", colorScheme);
          const bar = page.locator("[data-library-control-bar]");
          await expect(bar).toBeVisible();
          const status = bar.locator(".tabs").first().getByRole("button");
          const widths = () => status.evaluateAll((buttons) =>
            buttons.map((el) => [el.getBoundingClientRect().x, el.getBoundingClientRect().width]),
          );
          const initial = await widths();
          await status.nth(1).click();
          await expect(status.nth(1)).toHaveAttribute("aria-pressed", "true");
          expect(await widths()).toEqual(initial);
          const collection = bar.locator('[data-filter-control="collection"]');
          await collection.click();
          const menu = page.locator("[data-collection-menu]");
          await bounds(menu, width, height);
          await expect(bar.locator("[data-collection-menu]")).toHaveCount(0);
          await collection.click();
          await expect(menu).toHaveCount(0);
          await collection.click();
          await expect(menu).toBeVisible();
          await page.locator("main").dispatchEvent("scroll");
          await expect(menu).toHaveCount(0);

          await page.goto("/venues?tab=deadlines");
          const controls = page.locator("[data-deadlines-controls]");
          await expect(controls).toBeVisible();
          await controls.locator("[data-hig-select] button").click();
          const search = page.locator("[data-folio-panel] input");
          await search.fill("zz-no-match-zzz");
          await expect(page.locator("[data-folio-panel] [role=status]")).toBeVisible();
          await search.clear();
          await page.locator("[data-folio-panel] button").nth(1).click();
          await expect(page.locator("[data-deadlines-category-select]")).not.toHaveValue("all");

          await page.goto("/settings");
          await expect(page.locator("[data-settings-sequoia]")).toBeVisible();
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
          expect(errors).toEqual([]);
        });
      }
    }

    test("only clipped text opens a tooltip, and visible adjacent actions switch immediately", async ({ page, request }) => {
      await page.setViewportSize({ width: 1180, height: 760 });
      const ids: string[] = [];
      const long = "Evidence for " + "regional ocean circulation and seasonal variation ".repeat(5);
      try {
        for (const title of [long, "Short title"]) {
          const res = await request.post("/api/papers/import", { data: {
            title, doi: "10.1000/" + randomUUID(), lookupRemote: false,
          } });
          expect(res.ok()).toBe(true);
          ids.push((await res.json()).paper.id);
        }
        await page.goto("/library");
        const tooltip = page.getByRole("tooltip");
        const title = (id: string) => page.locator(`[data-library-row="${id}"] [data-col="title"] a`).first();
        await title(ids[1]).hover();
        await page.waitForTimeout(470);
        await expect(tooltip).toHaveCount(0);
        await title(ids[0]).hover();
        await expect(tooltip).toHaveCount(0);
        await expect(tooltip).toHaveText(long.trim());
        await bounds(tooltip, 1180, 760);
        const mode = page.locator("[data-library-control-bar] .tabs").last();
        const actions = mode.getByRole("button");
        await actions.first().hover();
        await expect(tooltip).toHaveText((await actions.first().getAttribute("aria-label"))!);
        await actions.nth(1).hover();
        await expect(tooltip).toHaveText((await actions.nth(1).getAttribute("aria-label"))!, { timeout: 190 });
        await page.mouse.move(2, 2);
        await expect(tooltip).toHaveCount(0);
      } finally {
        for (const id of ids) await request.delete("/api/papers/" + id);
      }
    });

    test("reserves both search labels, reveals a filename inside the modal and respects reduced motion", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1180, height: 760 });
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => { finish = resolve; });
      await page.route("**/api/papers/search?*", async (route) => {
        await pending;
        await route.fulfill({ json: { results: [], unavailableSources: [] } });
      });
      await page.goto("/library");
      await page.locator(".toolbar .primary").click();
      const dialog = page.getByRole("dialog");
      await dialog.locator('input[name="q"]').fill("coastal adaptation");
      const button = dialog.locator('button[type="submit"]').first();
      const before = await button.boundingBox();
      await button.click();
      const skeleton = dialog.locator('[aria-busy="true"] [role=status]');
      await expect(skeleton).toHaveCount(0);
      await expect(skeleton).toBeVisible();
      expect(await button.boundingBox()).toEqual(before);
      finish();
      await expect(dialog.locator('[aria-busy="false"]')).toBeVisible();
      await expect(dialog.locator('[role="status"][aria-label]')).toHaveCount(0);
      expect(await button.boundingBox()).toEqual(before);
      await dialog.locator(".tabs button").nth(1).click();
      const name = "Research-" + "evidence-".repeat(18) + "v23.pdf";
      await dialog.locator('input[type="file"]').setInputFiles({
        name, mimeType: "application/pdf", buffer: Buffer.from("fixture"),
      });
      const file = dialog.locator(".folio-identifier");
      await expect(file).toHaveText(/^Research-.*….*v23\.pdf$/);
      await file.hover();
      await expect(dialog.getByRole("tooltip")).toHaveText(name);
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    });
  });
}

test("a short refresh completes its turn and reduced motion prevents another", async ({ page }) => {
  await page.goto("/settings");
  const button = page.locator("[data-sync-health-recheck]");
  await expect(button).toBeEnabled();
  const icon = button.locator("svg");
  const turns = () => icon.evaluate((el) => el.getAnimations()
    .map((animation) => animation.effect?.getTiming())
    .filter((timing) => timing?.duration === 640).map((timing) => timing?.iterations));
  await expect.poll(turns).toEqual([]);
  await button.click();
  await expect(button).toBeEnabled();
  await expect.poll(turns).toEqual([1]);
  await expect.poll(turns).toEqual([]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await button.click();
  await expect(button).toBeEnabled();
  expect(await turns()).toEqual([]);
});

test("reader echo stays in view and a failed local lookup can be retried", async ({ page, request }) => {
  const res = await request.post("/api/papers/import", {
    multipart: {
      title: "Coastal " + randomUUID(),
      file: { name: "coastal.pdf", mimeType: "application/pdf", buffer: buildFixturePdf(["Measurement " + randomUUID()]) },
    },
  });
  expect(res.ok()).toBe(true);
  const id = (await res.json()).paper.id;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route("**/api/reader/echo?*", (route) => route.fulfill({ status: 500, json: {} }));
    await page.goto("/reader/" + id);
    await page.locator("[data-reader-echo-btn]").click();
    const panel = page.locator("[data-reader-echo-popover]");
    const alert = panel.getByRole("alert");
    await expect(alert).toBeVisible();
    await bounds(panel, 1440, 900);
    await page.unroute("**/api/reader/echo?*");
    const response = page.waitForResponse("**/api/reader/echo?*");
    await alert.getByRole("button").click();
    expect((await response).ok()).toBe(true);
    await expect(alert).toHaveCount(0);
    await bounds(panel, 1440, 900);
  } finally {
    await request.delete("/api/papers/" + id);
  }
});
