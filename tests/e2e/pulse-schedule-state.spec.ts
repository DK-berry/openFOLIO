import { expect, test } from "@playwright/test";

test("Pulse distinguishes unavailable, suspended and user-paused schedules from a running schedule", async ({ page }) => {
  const schedule = {
    enabled: true, slots: ["09:15"], timezone: "Asia/Shanghai",
    lastSlotRunAt: null, nextSlotAt: null,
  };
  let state = "failed";
  await page.route("**/api/news?*", (route) => {
    const day = new URL(route.request().url()).searchParams.get("day");
    return route.fulfill({ json: { day, generatedAt: day + "T00:00:00.000Z", items: [] } });
  });
  await page.route("**/api/news/serendipity?*", (route) => route.fulfill({ status: 503, json: {} }));
  await page.route("**/api/news/schedule", (route) => {
    if (state === "failed") return route.fulfill({ status: 503, json: {} });
    return route.fulfill({
      headers: state === "runtime" ? { "X-OpenFOLIO-Scheduling": "disabled" } : {},
      json: { ...schedule, enabled: state !== "paused" },
    });
  });
  await page.setViewportSize({ width: 375, height: 750 });
  await page.goto("/pulse");
  const pill = page.locator("[data-news-schedule-pill]");
  await expect(pill).toHaveText("未能读取计划，点击重试");
  state = "runtime";
  await pill.click();
  await expect(pill).toHaveText("本次运行已停用调度");
  await expect(pill).toHaveAttribute("data-enabled", "false");
  await pill.click();
  await expect(page.locator("[data-news-schedule-popover] [role=switch]")).toHaveAttribute("aria-checked", "true");
  state = "paused";
  await page.reload();
  await expect(pill).toHaveText("定时更新已暂停");
  state = "running";
  await page.reload();
  await expect(pill).toContainText("09:15");
  await expect(pill).toHaveAttribute("data-enabled", "true");
});
