import { test, expect } from "@playwright/test";

test("historical deep backfill entry sends an exhaustive 2015–2026 sweep and year tabs stay usable", async ({
  page,
}) => {
  const requests: Array<Record<string, unknown>> = [];
  let capturedJobId = "";
  let jobPayload = "";
  await page.route("**/api/backfill/start", async (route) => {
    capturedJobId = "e2e-historical-job";
    requests.push(JSON.parse(route.request().postData() ?? "{}"));
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        jobId: capturedJobId,
        status: "pending",
        stream: "backfill",
        deduplicated: false,
      }),
    });
  });
  await page.route("**/api/jobs/**", async (route) => {
    const now = new Date().toISOString();
    const progress = {
      jobId: capturedJobId,
      stream: "backfill",
      status: "succeeded",
      phase: "done",
      completedVenues: 0,
      totalVenues: 0,
      currentVenue: null,
      scanned: 0,
      filtered: 0,
      scored: 0,
      inserted: 0,
      duplicates: 0,
      updated: 0,
      failedVenues: [],
      partial: false,
      updatedAt: now,
      lastError: null,
      result: {
        scanned: 0,
        fetched: 0,
        filtered: 0,
        inserted: 0,
        updated: 0,
        keptHigh: 0,
        keptMedium: 0,
        keptLow: 0,
        failedVenues: [],
        scoringMode: "rules",
      },
    };
    jobPayload = JSON.stringify(progress);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: jobPayload,
    });
  });
  await page.goto("/backfill?year=2025");
  await expect(
    page.getByRole("button", { name: "2025", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.locator('[data-deep-backfill-btn="true"]').click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toMatchObject({
    mode: "exhaustive_venue_sweep",
    yearFrom: 2015,
    yearTo: 2026,
    includeClassics: true,
  });
  await expect.poll(() => jobPayload).toContain("e2e-historical-job");
  await expect(page.locator('[data-backfill-metrics="true"]')).toContainText(
    "2015–2023",
  );
});
