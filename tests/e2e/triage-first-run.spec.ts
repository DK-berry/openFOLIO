import { expect, test } from "@playwright/test";

test("completed setup on an empty desktop offers a fetch without reopening setup", async ({ page }) => {
  await page.route("**/api/desktop", (route) => route.fulfill({
    json: { desktop: true, onboardingCompleted: true, totalPapersCount: 0, accounts: [] },
  }));
  await page.goto("/triage?onboarding=1");
  await expect(page.locator("[data-triage-first-sync-btn]")).toHaveClass(/primary/);
  await expect(page.locator("[data-open-onboarding-btn], [data-onboarding-modal]")).toHaveCount(0);
});

test.describe("triage actions on the curated page", () => {
  const ids: string[] = [];
  test.beforeEach(async ({ request }) => {
    for (const score of [99, 80, 32]) {
      const key = "count-" + crypto.randomUUID();
      const response = await request.post("/api/radar", { data: {
        title: "Coastal water survey " + score,
        uniqueKey: "title:" + key,
        externalUrl: "https://example.org/" + key,
        authors: [],
        aiScore: score,
      } });
      expect(response.status()).toBe(201);
      ids.push((await response.json()).id);
    }
  });
  test.afterEach(async ({ request }) => {
    for (const id of ids.splice(0)) {
      await request.post(`/api/radar/${id}/triage`, { data: { action: "dismiss" } });
    }
  });

  test("curated new count follows dismissal, undo and a rejected write without resetting pages", async ({ page }) => {
    await page.goto("/triage");
    const inbox = page.getByRole("button", { name: "待看", exact: true });
    const dismiss = page.locator('[data-active-slide="true"]').getByRole("button", { name: "不感兴趣" });
    await expect(inbox).toContainText("2");
    const feed: string[] = [];
    page.on("request", (req) => {
      if (new URL(req.url()).pathname === "/api/radar") feed.push(req.url());
    });
    await dismiss.click();
    await expect(inbox).toContainText("1");
    await page.getByRole("button", { name: "撤销" }).click();
    await expect(page.getByText("已撤销")).toBeVisible();
    await expect(inbox).toContainText("2");
    await page.route("**/api/radar/*/triage", (route) => route.fulfill({ status: 500, json: {} }));
    await dismiss.click();
    await expect(dismiss).toBeEnabled();
    await expect(inbox).toContainText("2");
    const error = page.getByRole("alert").filter({ hasText: "已保存的文献和笔记不受影响" });
    await expect(error).toBeVisible();
    await page.unroute("**/api/radar/*/triage");
    await error.getByRole("button", { name: "重试" }).click();
    await expect(error).toHaveCount(0);
    await expect(inbox).toContainText("1");
    const toast = page.locator('[role="status"].toast-region').filter({ has: page.locator(".toast") });
    await expect(toast.locator(".folio-countdown")).toHaveCSS("animation-duration", "5s");
    await toast.getByRole("button", { name: "撤销" }).click();
    await expect(toast).toHaveText("已撤销");
    await expect(toast.locator(".folio-countdown")).toHaveCount(0);
    await expect(inbox).toContainText("2");
    expect(feed).toEqual([]);
  });

  test("a curated save and failed undo count the visible selection in both views", async ({ page }) => {
    // A personalized page may include a paper below the grouped count's score cutoff.
    await page.route("**/api/radar/counts?*groupStatuses=1", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), curatedNew: 1 } });
    });
    const write = "**/api/radar/*/triage";
    const release = Promise.withResolvers<void>();
    await page.route(write, async (route) => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    await page.goto("/triage");
    const count = page.getByRole("button", { name: "待看", exact: true });
    const active = page.locator('[data-active-slide="true"]');
    await expect(active).toContainText("Coastal water survey 99");
    await expect(count).toHaveText("待看2");
    try {
      await active.getByRole("button", { name: "先收藏" }).click();
      await page.getByRole("button", { name: "★★ 重点参考", exact: true }).click();
      await expect(count).toHaveText("待看1");
      await expect(page.locator("[data-feed-counter]")).toHaveText("1 / 1");
    } finally {
      release.resolve();
    }
    const undo = page.getByRole("button", { name: "撤销", exact: true });
    await expect(undo).toBeVisible();
    await page.getByRole("button", { name: "列表", exact: true }).click();
    await expect(page.locator("[data-queue-id]")).toHaveCount(1);
    await expect(count).toHaveText("待看1");
    const reject = Promise.withResolvers<void>();
    await page.route(write, async (route) => {
      await reject.promise;
      await route.fulfill({ status: 500, json: {} });
    }, { times: 1 });
    try {
      await undo.click();
      await expect(count).toHaveText("待看2");
    } finally {
      reject.resolve();
    }
    const retry = page.getByRole("alert").getByRole("button", { name: "重试" });
    await expect(retry).toBeEnabled();
    await expect(count).toHaveText("待看1");
    await retry.click();
    await expect(page.getByText("已撤销")).toBeVisible();
    await expect(count).toHaveText("待看2");
    await expect(page.locator("[data-queue-id]")).toHaveCount(2);
  });

  test("disinterest is explicit in the visible and accessible labels", async ({ page }) => {
    await page.goto("/triage");
    try {
      for (const [locale, text] of [["zh-CN", "不感兴趣"], ["en-US", "Not interested"]]) {
        await page.locator(`[data-locale-option="${locale}"]`).click();
        for (const [width, height] of [[1180, 760], [1440, 900]]) {
          await page.setViewportSize({ width, height });
          const button = page.locator('[data-active-slide="true"]').getByRole("button", { name: text });
          await expect(button).toHaveText(text);
          await expect(button).toBeInViewport();
          expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        }
      }
    } finally {
      await page.locator('[data-locale-option="system"]').click();
    }
  });
});
