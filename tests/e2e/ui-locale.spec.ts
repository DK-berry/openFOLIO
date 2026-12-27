import { expect, test, type Page } from "@playwright/test";

test.use({ locale: "en-US", viewport: { width: 1365, height: 860 } });

const option = (page: Page, preference: string) =>
  page.locator(`[data-locale-option="${preference}"]`);

async function verify(
  page: Page,
  locale: "zh-CN" | "en-US",
  preference: string,
) {
  const lang = locale === "en-US" ? "en" : "zh-CN";
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await expect(page.locator("html")).toHaveAttribute("data-locale", locale);
  await expect(option(page, preference)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page.getByRole("navigation", {
      name: lang === "en" ? "Workspace" : "工作台",
    }),
  ).toBeVisible();
}

test("negotiates before hydration, persists across reload and updates other tabs without model calls", async ({
  page,
  context,
}) => {
  const issues: string[] = [];
  const modelPosts: string[] = [];
  context.on("weberror", (event) => issues.push(event.error().message));
  context.on("request", (r) => {
    if (
      r.method() === "POST" &&
      /\/(?:quick-explain|compare-brief|organize|caption(?:-batch)?|qa|brief|steward\/chat|pulse\/refresh)(?:\?|$)/.test(
        r.url(),
      )
    )
      modelPosts.push(r.url());
  });
  const other = await context.newPage();
  for (const tab of [page, other]) {
    // Install after creating each tab. The initial about:blank has no storage origin.
    await tab.addInitScript(() =>
      localStorage.setItem("openfolio:onboarding-dismissed", "1"),
    );
    tab.on("console", (entry) => {
      if (
        entry.type() === "error" &&
        /hydration|did not match|Minified React error/i.test(entry.text())
      )
        issues.push(entry.text());
    });
    const response = await tab.goto("/triage");
    expect(await response!.text()).toMatch(
      /<html[^>]*lang="en"[^>]*data-locale="en-US"/,
    );
    await verify(tab, "en-US", "system");
  }
  await page.locator("[data-tasks-watch-btn]").click();
  await expect(
    page.getByLabel("Add a research task", { exact: true }),
  ).toBeVisible();
  await page.locator("[data-tasks-watch-btn]").click();

  await option(page, "zh-CN").click();
  await verify(page, "zh-CN", "zh-CN");
  await verify(other, "zh-CN", "zh-CN");
  expect(
    (await context.cookies()).find((c) => c.name === "of_locale"),
  ).toMatchObject({ value: "zh-CN", httpOnly: true });
  const reload = await page.reload();
  expect(await reload!.text()).toMatch(
    /<html[^>]*lang="zh-CN"[^>]*data-locale="zh-CN"/,
  );
  await verify(page, "zh-CN", "zh-CN");
  await option(page, "en-US").click();
  await verify(page, "en-US", "en-US");
  await option(page, "system").click();
  await verify(page, "en-US", "system");
  await verify(other, "en-US", "system");
  expect((await context.cookies()).some((c) => c.name === "of_locale")).toBe(
    false,
  );
  expect(modelPosts).toEqual([]);
  expect(issues).toEqual([]);
});
