import { expect, test } from "@playwright/test";

test("startup stays opt-in and direct review and settings links always win", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/triage$/);
  await page.getByRole("link", { name: "今日", exact: true }).click();
  const start = page.getByRole("checkbox", { name: "启动时打开今日" });
  await expect(start).not.toBeChecked();
  await start.check();
  await page.goto("/");
  await expect(page).toHaveURL(/\/pulse\/today$/);
  await expect(start).toBeChecked();
  await page.goto("/triage");
  await expect(page).toHaveURL(/\/triage$/);
  await page.goto("/settings?tab=profile");
  await expect(page.getByLabel("研究简介")).toBeVisible();
  await page.goto("/");
  await start.uncheck();
  await page.goto("/");
  await expect(page).toHaveURL(/\/triage$/);
});

test("Today previews only local data and preserves the reader return path", async ({
  page,
}) => {
  const unexpected: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.protocol.startsWith("http") &&
      (url.hostname !== "127.0.0.1" ||
        url.pathname.startsWith("/api/news") ||
        request.method() === "POST")
    )
      unexpected.push(url.pathname);
  });
  await page.route("**/api/desk", (route) =>
    route.fulfill({
      json: {
        revision: 1,
        items: [],
        focus: null,
        recent: {
          paperId: "sample",
          title: "Estuary survey",
          page: 4,
          pages: 8,
          changed: false,
        },
      },
    }),
  );
  await page.route("**/api/radar/today", (route) =>
    route.fulfill({
      json: {
        day: "2026-08-02",
        next: { title: "New arrival", arrivedToday: true },
        dailyTitle: "Daily sample",
      },
    }),
  );
  await page.goto("/pulse/today");
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: /今日入库/ })).toContainText(
    "New arrival",
  );
  await expect(main.getByRole("link", { name: /每日一文/ })).toContainText(
    "Daily sample",
  );
  const resume = main.getByRole("link", { name: /继续阅读/ });
  await expect(resume).toContainText("第 4 页");
  await expect(resume).toHaveAttribute(
    "href",
    "/reader/sample?from=%2Fpulse%2Ftoday",
  );
  expect(unexpected).toEqual([]);
});

test("a desk return reopens the sheet once and consumes the flag", async ({
  page,
}) => {
  await page.goto("/pulse/today?desk=1");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page).toHaveURL(/\/pulse\/today$/);
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.locator("main time")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the explicit latest action reloads the queue even after a recent visit", async ({
  page,
}) => {
  await page.route("**/api/radar/today", (route) =>
    route.fulfill({
      json: {
        day: "2026-08-02",
        next: { title: "New arrival", arrivedToday: true },
        dailyTitle: null,
      },
    }),
  );
  const latestRequest = () =>
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/radar" &&
        url.searchParams.get("stream") === "latest" &&
        url.searchParams.get("status") === "new" &&
        url.searchParams.has("curated")
      );
    });
  const first = latestRequest();
  await page.goto("/triage");
  await first;
  const search = page.getByRole("searchbox", { name: "搜索论文" });
  const filter = page.locator("header.toolbar button.popover-btn").last();
  await search.fill("estuary");
  await filter.click();
  const scope = page.getByRole("button", { name: "全部已推论文" });
  const top = page.getByRole("button", { name: /仅高相关必看/ });
  await scope.click();
  await top.click();
  await page.getByRole("button", { name: "已收藏", exact: true }).click();
  await page.getByRole("link", { name: "今日", exact: true }).click();
  const action = page.getByRole("main").getByRole("link", { name: /今日入库/ });
  await expect(action).toBeVisible();
  const next = latestRequest();
  await action.click();
  await next;
  await expect(page).toHaveURL(/\/triage\?from=today/);
  await expect(
    page.getByRole("button", { name: "待看", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(search).toHaveValue("");
  await search.fill("temporary");
  await page.goBack();
  await expect(action).toBeVisible();
  await page.locator('.sidebar a[href="/triage"]').click();
  await expect(search).toHaveValue("estuary");
  await expect(
    page.getByRole("button", { name: "已收藏", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await filter.click();
  await expect(scope).toHaveAttribute("aria-pressed", "true");
  await expect(top).toHaveAttribute("aria-pressed", "true");
});

test("empty Today keeps local choices reachable on a narrow screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await page.route("**/api/desk", (route) =>
    route.fulfill({
      json: {
        revision: 0,
        items: [],
        focus: null,
        recent: null,
      },
    }),
  );
  await page.route("**/api/papers/count", (route) =>
    route.fulfill({ json: { total: 0 } }),
  );
  await page.route("**/api/radar/today", (route) =>
    route.fulfill({
      json: {
        day: "2026-08-02",
        next: null,
        dailyTitle: null,
      },
    }),
  );
  await page.goto("/pulse/today");
  const main = page.getByRole("main");
  await expect(main.getByText("暂无新的精选论文")).toBeVisible();
  await expect(main.getByText("继续阅读")).toHaveCount(0);
  await expect(
    main.getByRole("link", { name: "选择追踪来源" }),
  ).toHaveAttribute("href", "/venues");
  await expect(main.getByRole("link", { name: "导入本地 PDF" })).toHaveAttribute("href", "/library?import=pdf");
  expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("Today without a recommendation leaves the normal search and status alone", async ({ page }) => {
  await page.route("**/api/radar/today", (route) => route.fulfill({
    json: { day: "2026-08-02", next: null, dailyTitle: null },
  }));
  await page.goto("/triage");
  const search = page.getByRole("searchbox", { name: "搜索论文" });
  await search.fill("estuary");
  await page.getByRole("button", { name: "已收藏", exact: true }).click();
  await page.goto("/pulse/today");
  await page.getByRole("main").getByRole("link", { name: /暂无新的精选论文/ }).click();
  await expect(page).toHaveURL(/\/triage\?from=today/);
  await expect(search).toHaveValue("");
  await expect(page.getByRole("button", { name: "待看", exact: true })).toHaveAttribute("aria-pressed", "true");
  await search.fill("today only");
  await page.goBack();
  await page.locator('.sidebar a[href="/triage"]').click();
  await expect(search).toHaveValue("estuary");
  await expect(page.getByRole("button", { name: "已收藏", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("the first PDF opens the existing local import once and does not start a search", async ({ page }) => {
  await page.route("**/api/papers/count", (route) => route.fulfill({ json: { total: 0 } }));
  await page.route("**/api/radar/today", (route) => route.fulfill({
    json: { day: "2026-08-02", next: null, dailyTitle: null },
  }));
  const requests: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/papers\/(search|import)/.test(req.url())) requests.push(req.url());
  });
  await page.setViewportSize({ width: 375, height: 750 });
  await page.goto("/pulse/today");
  await page.getByRole("link", { name: "导入本地 PDF" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "上传本地 PDF" })).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/\/library$/);
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByRole("button", { name: "添加论文" }).first()).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(requests).toEqual([]);
  await page.goBack();
  await expect(page).toHaveURL(/\/pulse\/today$/);
});
