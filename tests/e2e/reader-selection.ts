import type { Page } from "@playwright/test";

// A Playwright retry mid-animation can scroll a button to the top of the
// pane. That scroll correctly dismisses the selection before the click.
export async function waitForSelectionToolbar(page: Page) {
  await page.locator("[data-selection-popover]").evaluate(async (popover) => {
    await Promise.all(popover.getAnimations().map((animation) => animation.finished));
  });
}
