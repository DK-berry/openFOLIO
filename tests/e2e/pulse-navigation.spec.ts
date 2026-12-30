import { expect, test } from "@playwright/test";

test("returning during the first Pulse request keeps the briefing and daily pick", async ({
  page,
}) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen = new Set<string>();
  await page.route(/\/api\/news(?:\/serendipity)?\?/, async (route) => {
    const url = new URL(route.request().url());
    const day = url.searchParams.get("day");
    const createdAt = day + "T00:00:00.000Z";
    seen.add(url.pathname);
    await pending;
    if (url.pathname.endsWith("/serendipity")) {
      await route.fulfill({
        json: {
          day,
          createdAt,
          title: "Estuary field survey",
          year: 2025,
          discipline: "生态学",
          externalUrl: "https://example.org/survey",
          doi: null,
          whyReadZh: "跟踪潮位变化。",
          crossDomainInsightZh: "可用于水质对照研究。",
          sharpTakeZh: "有长期观测记录。",
          savedPaperId: null,
        },
      });
    } else {
      await route.fulfill({
        json: {
          day,
          generatedAt: createdAt,
          items: [
            {
              day,
              createdAt,
              id: "estuary",
              category: "学术圈热议",
              headlineZh: "河口水质调查发布观测记录",
              sourceName: "测试来源",
              sourceUrl: "https://example.org/field",
            },
          ],
        },
      });
    }
  });

  await page.goto("/triage");
  const pulse = page.locator('.sidebar a[href="/pulse"]');
  try {
    await pulse.click();
    await expect.poll(() => seen.size).toBe(2);
    await page.locator('.sidebar a[href="/pulse/today"]').click();
    await expect(page.locator("main time")).toBeVisible();
    await pulse.click();
    await expect(page).toHaveURL(/\/pulse$/);
  } finally {
    release();
  }
  await expect(page.locator("[data-serendipity-card]")).toContainText(
    "Estuary field survey",
  );
  await expect(page.locator("[data-news-card]")).toContainText(
    "河口水质调查发布观测记录",
  );
});

test.describe("offline Pulse", () => {
  test.use({ locale: "en-US" });

  for (const cached of [false, true]) {
    test(`failed checks keep ${cached ? "the existing briefing" : "an actionable empty state"} until recovery`, async ({
      page,
    }) => {
      let day = "";
      let attempts = 0;
      const briefing = (headline: string, unavailable: boolean) => ({
        day,
        generatedAt: day + "T00:00:00.000Z",
        sourcesChecked: ["Research archive"],
        failedSources: unavailable ? ["Research archive"] : [],
        staleReason: unavailable ? "来源暂不可用" : null,
        items: headline
          ? [
              {
                day,
                createdAt: day + "T00:00:00.000Z",
                id: "observation",
                category: "学术圈热议",
                headlineZh: "河口水质调查",
                headlineEn: headline,
                sourceName: "Research archive",
                sourceUrl: "https://example.org/observations",
              },
            ]
          : [],
      });

      await page.route(/\/api\/news\?day=/, (route) => {
        const url = new URL(route.request().url());
        day = url.searchParams.get("day")!;
        const saved = cached && url.searchParams.has("cachedOnly");
        return route.fulfill({
          json: briefing(saved ? "Saved report" : "", !saved),
        });
      });
      await page.route("**/api/news/refresh", (route) => {
        attempts++;
        const recovery = briefing("Recovered report", false);
        if (cached) {
          recovery.sourcesChecked.push("Second archive");
          recovery.failedSources.push("Second archive");
        }
        return route.fulfill({
          status: attempts === 1 ? 503 : 200,
          json: attempts < 3 ? briefing("", true) : recovery,
        });
      });
      await page.goto("/pulse");
      const section = page.locator("[data-news-section]");
      const refresh = page
        .locator("header.toolbar")
        .getByRole("button", { name: "Refresh" });
      const offlineText = cached
        ? "Showing the saved briefing"
        : "No briefing is saved";
      await expect(section).toContainText(offlineText);
      await expect(section).toContainText(
        "No news sources responded (1 checked)",
      );
      await expect(section.locator(".folio-skeleton")).toHaveCount(0);
      for (let i = 1; i <= 2; i++) {
        await refresh.click();
        await expect.poll(() => attempts).toBe(i);
        await expect(refresh).toBeEnabled();
        await expect(page.locator(".folio-error")).toBeVisible();
        await expect(page.locator(".toast-region")).not.toContainText(
          "Updated",
        );
        await expect(section).toContainText(offlineText);
        if (cached) await expect(section).toContainText("Saved report");
      }
      await page.locator(".folio-error button").click();
      await expect(section).toContainText("Recovered report");
      await expect(page.locator(".folio-error")).toHaveCount(0);
      await expect(section).not.toContainText(offlineText);
      await expect(section).not.toContainText("Saved report");
      await expect(section).not.toContainText("No news sources responded");
      if (cached) {
        await expect(section).toContainText(
          "1 news source temporarily unreachable",
        );
      }
    });
  }
});
