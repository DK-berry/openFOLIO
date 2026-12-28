import { expect, test } from "@playwright/test";

test("completed setup on an empty desktop offers a fetch without reopening setup", async ({ page }) => {
  await page.route("**/api/desktop", (route) => route.fulfill({
    json: { desktop: true, onboardingCompleted: true, totalPapersCount: 0, accounts: [] },
  }));
  await page.goto("/triage?onboarding=1");
  await expect(page.locator("[data-triage-first-sync-btn]")).toHaveClass(/primary/);
  await expect(page.locator("[data-open-onboarding-btn], [data-onboarding-modal]")).toHaveCount(0);
});
