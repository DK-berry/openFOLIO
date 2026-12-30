import { expect, test, type Page } from "@playwright/test";

async function checkToolbar(page: Page) {
  await expect
    .poll(() =>
      page.locator("main").evaluate((main) => {
        const problems: string[] = [];
        if (main.scrollWidth > main.clientWidth) problems.push("main overflow");
        const controls = main.querySelectorAll<HTMLElement>(
          "header.toolbar :is(button, input, select, summary), section:has([data-year-range-controls]) :is(button, select)",
        );
        for (const el of controls) {
          if (!el.checkVisibility() || !el.offsetWidth) continue;
          const { left, top, right, width, height } =
            el.getBoundingClientRect();
          const hit = document.elementFromPoint(
            left + width / 2,
            top + height / 2,
          );
          if (
            left < main.getBoundingClientRect().left ||
            right > innerWidth ||
            !el.contains(hit)
          )
            problems.push(el.ariaLabel ?? el.innerText);
        }
        return problems;
      }),
    )
    .toEqual([]);
}

for (const locale of ["zh-CN", "en-US"]) {
  test.describe(locale, () => {
    test.use({ locale });
    test("backfill controls stay reachable as the workspace narrows", async ({
      page,
    }) => {
      const jobs: string[] = [];
      await page.route("**/api/backfill/start", (route) => {
        jobs.push(route.request().url());
        return route.abort();
      });
      await page.goto("/backfill");
      await expect(page.locator("[data-backfill-metrics=true]")).toBeAttached();
      const toolbar = page.locator("header.toolbar");
      for (const width of [1380, 1180, 1024, 820, 390, 375]) {
        await page.setViewportSize({
          width,
          height: width === 820 ? 580 : 750,
        });
        await expect(page.locator(".sidebar")).toHaveCount(width < 760 ? 0 : 1);
        await checkToolbar(page);
        if (width > 820 && width !== 1024) continue;
        await toolbar.getByRole("searchbox").fill("sample");
        await toolbar.getByRole("searchbox").clear();

        const compact = width <= 820;
        const filters = toolbar.locator("[data-backfill-filters]");
        if (compact) {
          await expect(page.locator("[data-year-range-controls]")).toBeHidden();
          await expect
            .poll(() =>
              toolbar.evaluate((el) => el.getBoundingClientRect().height),
            )
            .toBeLessThanOrEqual(width === 820 ? 90 : 125);
          await filters.press("Enter");
          await expect(page.getByRole("dialog")).toBeVisible();
          const selects = page.locator("[data-backfill-filter-panel] select");
          await selects.first().selectOption("top");
          await selects.nth(3).selectOption({ index: 1 });
        } else {
          await toolbar.locator("button.popover-btn").click();
          await page.locator(".popover-panel button").first().click();
        }
        await page.locator("[data-year-from-select]").selectOption("2020");
        await page.locator("[data-year-to-select]").selectOption("2024");
        if (!compact) await page.locator("[data-coverage-toggle]").click();
        await page.locator('[data-coverage-year="2000"]').click();
        if (!compact) await page.locator("[data-coverage-toggle]").click();
        await page.locator('[data-coverage-year="2024"]').click();
        await expect(page.locator("[data-year-from-select]")).toHaveValue(
          "2024",
        );
        if (compact) {
          await page.keyboard.press("Escape");
          await expect(filters).toBeFocused();
          await expect(filters).toContainText("2024 +2");
          await filters.click();
          const footer = page.locator(
            "[data-backfill-filter-panel] > div:last-child",
          );
          await footer.locator("button.secondary").click();
          await footer.locator("button.primary").click();
          await expect(filters).toBeFocused();
          await expect(filters).toHaveAttribute("data-active", "false");
        } else {
          await page.locator("[data-year-chip=all]").click();
        }

        await toolbar.locator("summary").click();
        await expect(page.locator("[data-range-backfill-btn]")).toBeInViewport({
          ratio: 1,
        });
        await page.keyboard.press("Escape");
        await toolbar.locator("[data-tasks-watch-btn]").click();
        await expect(page.locator("[data-tasks-watch-popover]")).toBeInViewport(
          { ratio: 1 },
        );
        await page.locator("[data-tasks-tab=watch]").click();
        await page.locator("[data-tasks-tab=tasks]").click();
        await page.keyboard.press("Escape");
        await toolbar.locator(".agent-toggle").click();
        await expect(page.locator(".inspector")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.locator(".inspector")).toBeHidden();
      }
      expect(jobs).toEqual([]);
    });
  });
}
