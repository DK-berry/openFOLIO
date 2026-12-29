import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function openInbox(page: Page) {
  await page.goto("/triage");
  const retry = page.getByRole("button", { name: "重试", exact: true });
  // Deferring the only paper leaves the default queue without a swipe feed.
  const later = page.getByRole("button", { name: "稍后看", exact: true });
  await expect(later.or(retry).first()).toBeVisible({ timeout: 20_000 });
  if (await retry.isVisible()) await retry.click();
}

async function filterInbox(page: Page, token: string) {
  // Wait for the debounced search before changing the matching paper's status.
  const filtered = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/radar" &&
    response.request().headers()["x-folio-query"] === token,
  );
  await page.getByRole("searchbox", { name: "搜索论文" }).fill(token);
  expect((await filtered).status()).toBe(200);
}

test("read later can be undone or recovered from a new tab without dismissing", async ({
  page, request,
}) => {
  test.setTimeout(75_000);
  const token = randomUUID().replaceAll("-", "");
  const title = "A study of delayed review " + token;
  const added = await request.post("/api/radar", {
    data: {
      uniqueKey: "title:" + randomUUID(),
      title, authors: ["Test Author"], externalUrl: "https://example.org/review",
      publishedAt: "2025-12-01", abstract: "Comparison of review ordering strategies.",
      aiScore: 100, matchedDirectionIds: [],
    },
  });
  expect(added.status()).toBe(201);
  const { id } = await added.json();
  const status = async () => {
    const response = await request.get("/api/radar?stream=all&limit=1000");
    return (await response.json()).find((item: { id: string }) => item.id === id)?.triageStatus;
  };
  try {
    await openInbox(page);
    await filterInbox(page, token);
    const active = page.locator(`[data-paper-id="${id}"][data-active-slide=true]`);
    await expect(active).toBeVisible({ timeout: 15_000 });
    const later = active.getByRole("button", { name: "稍后看这篇" });
    await later.click({ timeout: 8_000 });
    await expect.poll(status).toBe("snoozed");
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect.poll(status).toBe("new");
    await later.click();
    await expect.poll(status).toBe("snoozed");
    const reopened = await page.context().newPage();
    await openInbox(reopened);
    await filterInbox(reopened, token);
    await reopened.getByRole("button", { name: "稍后看", exact: true }).click();
    await expect(reopened.locator(`[data-paper-id="${id}"][data-active-slide=true]`)).toContainText(title);
    await openInbox(reopened);
    await reopened.locator(`[data-paper-id="${id}"][data-active-slide=true]`)
      .getByRole("button", { name: "恢复待看" }).click();
    await expect.poll(status).toBe("new");
    await reopened.getByRole("button", { name: "待看", exact: true }).click();
    await expect(reopened.locator(`[data-paper-id="${id}"][data-active-slide=true]`)).toBeVisible();
  } finally {
    // Keep this test fixture out of the shared test inbox.
    await request.post(`/api/radar/${id}/triage`, { data: { action: "snooze" } });
  }
});
