import { expect, test } from "@playwright/test";

test("profile and deadlines highlight only their own navigation links", async ({ page }) => {
  await page.goto("/library");
  const sidebar = page.locator("aside.sidebar");
  const current = sidebar.locator('[aria-current="page"]');
  const profile = sidebar.getByRole("link", { name: "科研画像", exact: true });
  await expect(sidebar.locator(".avatar")).toHaveCount(0);
  await profile.click();
  await expect(page).toHaveURL(/\/settings\?tab=profile$/);
  await expect(page.getByLabel("研究简介")).toBeVisible();
  await expect(current).toHaveText(["科研画像"]);
  await page.locator('[data-settings-tab="appearance"]').click();
  await expect(current).toHaveText(["偏好与设置"]);
  await sidebar.getByRole("link", { name: "截稿与放榜" }).click();
  await expect(current).toHaveText(["截稿与放榜"]);
  await page.locator('[data-venues-tab="coverage"]').click();
  await expect(current).toHaveText(["会议与期刊"]);
});

test("keyboard focus enters and leaves phone navigation with the toggle", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 750 });
  await page.goto("/library");
  const toggle = page.getByRole("button", { name: "展开导航栏" });
  await toggle.press("Enter");
  await expect(page.getByRole("button", { name: "收起导航栏" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator(".sidebar nav a").first()).toBeFocused();
  await expect(page.locator("main")).toHaveAttribute("inert", "");
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(page.locator("main")).not.toHaveAttribute("inert");
});
