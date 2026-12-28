import { expect, test, type Page } from "@playwright/test";

const card = '[data-memory-suggestion="withdrawn"]';
const other = '[data-memory-suggestion="supported"]';

async function showCards(page: Page) {
  let autoLearn = true;
  let pending = true;
  const context = page.context();
  await context.route("**/api/memory", (route) =>
    route.fulfill({
      json: {
        autoLearn,
        items: [],
        promptPreview: "",
        suggestions: (autoLearn ? ["supported", ...(pending ? ["withdrawn"] : [])] : [])
          .map((id) => ({
            id,
            content: id,
            reason: "Three papers",
            category: "dislike",
            scope: "subtopic",
            sampleCount: 3,
          })),
      },
    }),
  );
  await context.route("**/api/memory/settings", (route) => {
    autoLearn = route.request().postDataJSON().autoLearn;
    return route.fulfill({ json: { ok: true, autoLearn } });
  });
  const open = async (target: Page) => {
    await target.goto("/settings?tab=research");
    await expect(target.locator(card)).toBeVisible();
  };
  await open(page);
  return { open, withdraw: () => { pending = false; } };
}

test("an expired edit refreshes the cards without accepting or dismissing it", async ({ page }) => {
  const { withdraw } = await showCards(page);
  await page.route("**/api/memory/suggestions/withdrawn", (route) => {
    withdraw();
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
  await page.locator(card).locator("[data-tweak-suggestion]").click();
  await page.locator(card).locator("input").fill("Edited suggestion");
  await page.locator(card).locator("[data-confirm-edited-suggestion]").click();
  await expect(page.locator(card)).toHaveCount(0, { timeout: 2500 });
  await expect(page.locator(other)).toBeVisible();
  await expect(page.getByText(/建议已失效|suggestion is no longer available/i)).toBeVisible();
});

test("pausing learning clears withdrawn cards in both windows", async ({ page }) => {
  const { open } = await showCards(page);
  const second = await page.context().newPage();
  await open(second);
  await second.locator('[data-memory-manager="settings"] [data-memory-autolearn]').click();
  for (const target of [second, page]) {
    await expect(target.locator(card)).toHaveCount(0, { timeout: 2500 });
    await expect(target.locator(other)).toHaveCount(0);
  }
});

test("a changed library blocks the old controls without sending the edit", async ({ page }) => {
  await showCards(page);
  let posts = 0;
  await page.route("**/api/collections", (route) =>
    route.request().method() === "HEAD"
      ? route.fulfill({ status: 200, headers: { "X-Library-Session": "replacement" } })
      : route.continue(),
  );
  await page.route("**/api/memory/suggestions/*", (route) => {
    posts++;
    return route.abort();
  });
  await page.locator(card).locator("[data-accept-suggestion]").click();
  await expect(page.locator(card)).toHaveCount(0, { timeout: 2500 });
  await expect(page.getByRole("alert").filter({ hasText: /刷新页面|reload the page/i })).toBeVisible();
  expect(posts).toBe(0);
});

test("a temporary failure keeps the suggestion and the draft", async ({ page }) => {
  await showCards(page);
  await page.route("**/api/memory/suggestions/*", (route) =>
    route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE" } } }),
  );
  const item = page.locator(card);
  await item.locator("[data-tweak-suggestion]").click();
  await item.locator("input").fill("Draft");
  await item.locator("[data-confirm-edited-suggestion]").click();
  await expect(page.getByText(/处理记忆建议失败|could not process suggestion/i)).toBeVisible();
  await expect(item.locator("input")).toHaveValue("Draft");
});
