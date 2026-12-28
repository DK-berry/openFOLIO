import { randomUUID } from "node:crypto";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { expect, test, type Page } from "@playwright/test";

const ZERO_KEY_DESKTOP_STATE = {
  desktop: true,
  onboardingCompleted: false,
  totalPapersCount: 0,
  app: { version: "0.16.0", build: "test" },
  selection: { mode: "api", model: "", effort: "low" },
  accounts: [
    { id: "agy", installed: false, authorized: false, version: null, modelCount: 0 },
    { id: "codex", installed: false, authorized: false, version: null, modelCount: 0 },
    { id: "gemini", installed: false, authorized: false, version: null, modelCount: 0 },
    { id: "claude", installed: false, authorized: false, version: null, modelCount: 0 },
  ],
  proxy: { system: null, effective: null, override: "" },
};

const GENERAL_EXAMPLES = [
  { abbr: "CSUR", title: "ACM Computing Surveys", kind: "journal", issn: "0360-0300", verified: true, evidence: "catalog" },
  { abbr: "Lancet", title: "The Lancet", kind: "journal", issn: "0140-6736", verified: true, evidence: "catalog" },
  { abbr: "PRL", title: "Physical Review Letters", kind: "journal", issn: "0031-9007", verified: true, evidence: "catalog" },
];

async function assertCleanLayout(page: Page, label: string) {
  await expect(page.locator("kbd"), `${label}: zero <kbd>`).toHaveCount(0);
  await expect(
    page.locator("[aria-keyshortcuts]"),
    `${label}: zero aria-keyshortcuts`,
  ).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, `${label}: zero horizontal overflow`).toBeLessThanOrEqual(2);
}

test.describe("v0.15.0 First-Run Onboarding, Directions & First Paper Contracts", () => {
  test("Zero-key fast-track skips model wall, creates enabled direction, triggers sync, and handles fallback/offline cleanly", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    const createdDirections: Array<{ name?: string; keywords?: string[]; enabled?: boolean }> = [];
    const recommendTopics: string[] = [];
    let syncTriggered = false;

    await page.route("**/api/desktop", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ status: 200, json: ZERO_KEY_DESKTOP_STATE });
        return;
      }
      await route.fulfill({ status: 200, json: { ok: true } });
    });

    await page.route("**/api/desktop/recommend", async (route) => {
      const payload = route.request().postDataJSON() as { topic: string };
      expect(payload).toMatchObject({ catalogOnly: true });
      recommendTopics.push(payload.topic);
      if (payload.topic.includes("zzzzxqkv")) {
        const sse = [
          `event: progress\ndata: ${JSON.stringify({ step: 1, elapsedMs: 20, proxy: false })}\n\n`,
          `event: progress\ndata: ${JSON.stringify({ step: 2, elapsedMs: 50, mode: "catalog" })}\n\n`,
          `event: progress\ndata: ${JSON.stringify({ step: 4, discovery: "general", elapsedMs: 140, generated: 0, checked: 12, verified: 12, total: 12, verificationMs: 90, rows: GENERAL_EXAMPLES })}\n\n`,
        ].join("");
        await route.fulfill({
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
          body: sse,
        });
        return;
      }
      if (payload.topic.includes("offline-sim")) {
        await route.abort("internetdisconnected");
        return;
      }
      const rows = [
        {
          abbr: "RSE",
          title: "Remote Sensing of Environment",
          kind: "journal",
          issn: "0034-4257",
          sourceId: "S141808269",
          verified: true,
          evidence: "OpenAlex",
        },
        {
          abbr: "UC",
          title: "Urban Climate",
          kind: "journal",
          issn: "2212-0955",
          sourceId: "S2764446061",
          verified: true,
          evidence: "OpenAlex",
        },
      ];
      const sse = [
        `event: progress\ndata: ${JSON.stringify({ step: 1, elapsedMs: 20, proxy: false })}\n\n`,
        `event: progress\ndata: ${JSON.stringify({ step: 2, elapsedMs: 60, mode: "catalog" })}\n\n`,
        `event: progress\ndata: ${JSON.stringify({ step: 4, discovery: "topic", elapsedMs: 220, generated: 0, checked: 2, verified: 2, total: 2, verificationMs: 160, rows })}\n\n`,
      ].join("");
      await route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        body: sse,
      });
    });

    await page.route("**/api/directions", async (route) => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON() as {
          name?: string;
          slug?: string;
          keywords?: string[];
          enabled?: boolean;
        };
        createdDirections.push(body);
        await route.fulfill({
          status: 201,
          json: {
            id: "dir-created-1",
            name: body.name ?? "Topic",
            slug: body.slug ?? "topic",
            color: "#007aff",
            keywords: body.keywords ?? [],
            exclude: [],
            rubricPrompt: "",
            weight: 1,
            enabled: body.enabled ?? true,
          },
        });
        return;
      }
      await route.continue();
    });

    await page.route("**/api/radar/sync", async (route) => {
      syncTriggered = true;
      await route.fulfill({
        status: 202,
        json: { jobId: "job-first-sync", stream: "latest" },
      });
    });

    await page.setViewportSize({ width: 1180, height: 760 });
    await page.goto("/triage");

    const modal = page.locator('[data-onboarding-modal="true"]');
    await expect(modal).toBeVisible();
    await expect(modal.locator('[data-onboarding-no-key-hint="true"]')).toBeVisible();
    await assertCleanLayout(page, "onboarding-step1-1180");

    // 1. Gibberish topic via fast-match: generic fallback must NOT auto-select unrelated journals
    await modal.getByLabel("引导研究方向").fill("zzzzxqkv99123nonexistent");
    await modal.locator('[data-onboarding-fast-match="true"]').click();
    await expect(modal).toHaveAttribute("data-onboarding-step", "3");
    await expect(modal.locator('[data-venue-candidate-row="true"]')).toHaveCount(3);
    await expect(
      modal.locator('[data-venue-candidate-row="true"][data-enabled="true"]'),
    ).toHaveCount(0);
    await expect(modal).toContainText("未在公开目录中找到与该主题直接匹配的刊会");

    await expect(modal.locator("[data-venue-summary]")).toContainText("3 个通用示例");
    await expect(modal.locator("[data-venue-summary]")).not.toContainText("相关刊会");

    // 2. Offline recovery card
    await modal.getByRole("button", { name: "返回调整" }).click();
    await modal.getByRole("button", { name: "上一步" }).click();
    await modal.getByLabel("引导研究方向").fill("offline-sim-topic");
    await modal.locator('[data-onboarding-fast-match="true"]').click();
    await expect(modal.locator('[data-onboarding-offline-fallback="true"]')).toBeVisible();
    await expect(modal).toContainText("先去文库导入本地 PDF");

    // 3. Mixed zh/en topic via zero-key fast-track: extracts English query, creates enabled direction, triggers sync
    await modal.getByRole("button", { name: "返回调整" }).click();
    await modal.getByRole("button", { name: "上一步" }).click();
    await modal
      .getByLabel("引导研究方向")
      .fill("城市热岛效应与遥感监测 / Urban heat island remote sensing");
    await modal.locator('[data-onboarding-fast-match="true"]').click();

    await expect(modal.locator('[data-venue-candidate-row="true"]')).toHaveCount(2);
    expect(recommendTopics.at(-1)).toBe("Urban heat island remote sensing");
    await expect(modal.locator('[data-onboarding-direction-card="true"]')).toBeVisible();
    await expect(modal.locator('[data-onboarding-create-direction="true"]')).toBeChecked();
    await expect(modal.locator('[data-onboarding-direction-keywords="true"]')).toHaveValue(
      /remote sensing/i,
    );
    await assertCleanLayout(page, "onboarding-step3-1180");

    await modal.locator('[data-onboarding-finish="true"]').click();
    await expect(modal).toBeHidden();

    expect(createdDirections).toHaveLength(1);
    expect(createdDirections[0]?.enabled).toBe(true);
    expect(createdDirections[0]?.keywords?.length).toBeGreaterThan(0);
    await expect.poll(() => syncTriggered).toBe(true);
    expect(errors).toEqual([]);
  });

  test("EN /directions localizes starter preset with zero Chinese leakage and FirstPaperFinder prioritizes OA PDF", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.setViewportSize({ width: 1180, height: 760 });
    await page.goto("/directions");
    await page.locator('[data-locale-option="en-US"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US");
    try {
      await page.route("**/api/papers/search**", async (route) => {
        if (route.request().method() === "GET") {
          await route.fulfill({
            status: 200,
            json: {
              results: [
                {
                  uniqueKey: "doi:10.1000/no-oa",
                  title: "Closed Access Marine Study",
                  authors: ["J. Doe"],
                  venueName: "Closed Journal",
                  year: 2025,
                  inLibrary: false,
                  inRadar: false,
                  matchedDirectionIds: [],
                },
                {
                  uniqueKey: "doi:10.1000/open-oa",
                  title: "Open Access Microplastics Ecology Review",
                  authors: ["A. Rivera", "M. Lin"],
                  venueName: "Marine Ecology Progress",
                  year: 2026,
                  openAccessPdfUrl: "https://example.org/open-paper.pdf",
                  inLibrary: false,
                  inRadar: false,
                  matchedDirectionIds: [],
                },
              ],
              unavailableSources: [],
            },
          });
          return;
        }
        await route.continue();
      });

      await expect(page.locator('[data-directions-quickstart="true"]')).toBeVisible();
      await expect(page.getByText("Reproducible Research")).toBeVisible();

      // Zero Chinese leakage anywhere on main content in EN mode
      const mainText = await page.locator("main").innerText();
      expect(/\p{Script=Han}/u.test(mainText), `EN /directions leaked Han: ${mainText}`).toBe(
        false,
      );

      // FirstPaperFinder inside /directions works even in web mode (desktop: false) and sorts OA PDF first
      const finder = page.locator('[data-first-paper-finder="true"]');
      await expect(finder).toBeVisible();
      await finder.locator('[data-first-paper-input="true"]').fill("marine microplastics");
      await finder.locator('[data-first-paper-search-btn="true"]').click();

      const items = finder.locator('[data-first-paper-item="true"]');
      await expect(items).toHaveCount(2);
      await expect(items.first()).toHaveAttribute("data-has-oa-pdf", "true");
      await expect(items.first()).toContainText("Open-access PDF");
      await assertCleanLayout(page, "directions-en-1180");

      await page.goto("/library");
      const options = page.locator('[data-filter-control="direction"] select');
      await expect(options).toContainText("Reproducible Research");
      await expect(options).not.toContainText("可复现研究");

      // Dark mode at 1440x900
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => {
        window.dispatchEvent(
          new CustomEvent("folio:set-theme", { detail: { theme: "dark" } }),
        );
      });
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await assertCleanLayout(page, "directions-en-dark-1440");
      expect(errors).toEqual([]);
    } finally {
      await page.locator('[data-locale-option="system"]').click().catch(() => {});
    }
  });
});

for (const locale of ["zh-CN", "en-US"] as const) {
  test(`Add paper keeps option labels and tabs on one line in ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 760 });
    await page.goto("/library");
    await page.locator(`[data-locale-option="${locale}"]`).click();
    await expect(page.locator("html")).toHaveAttribute("data-locale", locale);
    try {
      await page.getByRole("button", { name: /添加论文|Add paper/i }).first().click();
      const labels = page.locator("dialog label:visible, dialog .tabs button");
      await expect(page.locator("dialog label:visible").first()).toBeVisible();
      const wrapped = await labels.evaluateAll((nodes) => nodes.flatMap((node) => {
        const text = node.firstChild;
        if (text?.nodeType !== Node.TEXT_NODE) return [];
        const range = document.createRange();
        range.selectNodeContents(text);
        return range.getClientRects().length > 1 ? [text.textContent] : [];
      }));
      expect(wrapped).toEqual([]);
    } finally {
      await page.keyboard.press("Escape");
      await page.locator('[data-locale-option="system"]').click();
    }
  });
}

test("quick reading and local import never confirm a hidden tracking draft", async ({ page }) => {
  const writes: string[] = [];
  await page.route("**/api/desktop", (route) => route.fulfill({ json: ZERO_KEY_DESKTOP_STATE }));
  await page.route("**/api/desktop/recommend", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: "data: " + JSON.stringify({ step: 4, discovery: "topic", rows: GENERAL_EXAMPLES }) + "\n\n",
    }));
  await page.route("**/api/papers/search**", (route) =>
    route.fulfill({ json: { results: [], unavailableSources: [] } }));
  await page.route(/\/api\/(directions|venues|radar\/sync)(\/[^/]+)?$/, (route) => {
    if (route.request().method() === "GET") return route.continue();
    writes.push(route.request().url());
    return route.fulfill({ status: 403, json: {} });
  });
  await page.goto("/triage");
  const dialog = page.locator("[data-onboarding-modal]");
  await dialog.getByLabel("引导研究方向").fill("Marine ecology");
  await dialog.locator("[data-onboarding-fast-match]").click();
  await dialog.locator("[data-onboarding-toggle-finder]").click();
  await dialog.locator("[data-first-paper-empty] a").click();
  await expect(page).toHaveURL(/\/library$/);
  await expect(dialog).toBeHidden();
  expect(writes).toEqual([]);
});

test("a failed PDF keeps the same results and saves only explicit choices", async ({ page, request }) => {
  const ids: string[] = [];
  const choices: string[] = [];
  const pair = ["Coastal survey", "Second coastal survey"].map((title, i) => ({
    uniqueKey: "title:survey-" + i, title, authors: [], inLibrary: false,
    inRadar: false, matchedDirectionIds: [], abstract: "Coastal water samples.",
    ...(i === 0 ? { openAccessPdfUrl: "https://example.org/paper.pdf" } : {}),
  }));
  await page.route("**/api/papers/search**", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { results: pair, unavailableSources: [] } });
    const data = route.request().postDataJSON();
    choices.push(data.title);
    // Save metadata locally. Simulate a failed source without contacting a publisher.
    const response = await route.fetch({ postData: { ...data, downloadOaPdf: false } });
    const saved = await response.json();
    ids.push(saved.paper.id);
    return route.fulfill({ json: { ...saved, pdfQueuedOrReady: choices.length === 1 } });
  });
  await page.route(/\/api\/papers\/[^/?]+$/, async (route) => {
    if (!ids.some((id) => route.request().url().endsWith(id))) return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ json: { ...await response.json(), pdfStatus: "failed" } });
  });
  try {
    await page.goto("/directions");
    const query = page.locator("[data-first-paper-input]");
    await query.fill("coastal ecology");
    await page.locator("[data-first-paper-search-btn]").click();
    const rows = page.locator("[data-first-paper-item]");
    await rows.first().getByRole("button").click();
    await expect(rows.first().locator("[data-first-paper-record]")).toBeVisible();
    await expect(query).toHaveValue("coastal ecology");
    await rows.first().locator("[data-first-paper-record]").click();
    await expect(page).toHaveURL(new RegExp("/reader/" + ids[0] + "$"));
    await page.goBack();
    await expect(query).toHaveValue("coastal ecology");
    await expect(rows.first().locator("[data-first-paper-record]")).toBeVisible();
    await expect(rows).toHaveCount(2);
    expect(choices).toEqual([pair[0].title]);
    await rows.nth(1).getByRole("button").click();
    await expect(rows.nth(1).locator("[data-first-paper-record]")).toBeVisible();
    await expect(rows).toHaveCount(2);
    expect(choices).toEqual(pair.map((r) => r.title));
    // A fresh visit to a populated library has no pending return.
    await page.goto("/library");
    await page.goto("/directions");
    await expect(page.locator("[data-first-paper-input]")).toHaveCount(0);
  } finally {
    for (const id of ids) await request.delete("/api/papers/import?id=" + id);
  }
});

test("an unavailable index with no results offers a retry without claiming a match", async ({ page }) => {
  await page.route("**/api/papers/search**", (route) => route.fulfill({
    json: { results: [], unavailableSources: ["OpenAlex", "Semantic Scholar", "Crossref"] },
  }));
  await page.goto("/directions");
  await page.locator("[data-first-paper-input]").fill("coastal ecology");
  await page.locator("[data-first-paper-search-btn]").click();
  await expect(page.locator("[data-first-paper-error]")).toContainText("OpenAlex");
  await expect(page.locator("[data-first-paper-empty]")).toHaveCount(0);
  await expect(page.locator("[data-first-paper-error] button")).toBeVisible();
});

test("a catalog abbreviation cannot silently select a different manual venue", async ({ page, request }) => {
  const [seed] = await (await request.get("/api/venues")).json();
  const writes: string[] = [];
  await page.route("**/api/desktop", (route) => route.fulfill({ json: ZERO_KEY_DESKTOP_STATE }));
  await page.route("**/api/desktop/recommend", (route) => route.fulfill({
    contentType: "text/event-stream",
    body: "data: " + JSON.stringify({
      step: 4, discovery: "topic", rows: [{
        ...GENERAL_EXAMPLES[0], title: "Coastal Studies and Underwater Research",
        preset: { connectorType: "openalex", connectorConfig: { byTitle: true } },
      }],
    }) + "\n\n",
  }));
  await page.route(/\/api\/(directions|venues|radar\/sync)(\/[^/]+)?$/, async (route) => {
    if (route.request().method() !== "GET") {
      writes.push(route.request().url());
      return route.fulfill({ status: 403, json: {} });
    }
    if (!route.request().url().endsWith("/venues")) return route.continue();
    return route.fulfill({ json: [{ ...seed, enabled: false, abbr: "CSUR", fullName: "My own venue" }] });
  });
  await page.goto("/triage");
  const modal = page.locator("[data-onboarding-modal]");
  await modal.locator("input").first().fill("Coastal ecology");
  await modal.locator("[data-onboarding-fast-match]").click();
  await modal.locator("[data-onboarding-create-direction]").uncheck();
  await modal.locator("[data-onboarding-finish]").click();
  await expect.poll(() => writes.length || modal.getByText(/缩写 CSUR 已用于其他刊会/).count()).toBeTruthy();
  expect(writes).toEqual([]);
  await expect(modal).toContainText("缩写 CSUR 已用于其他刊会");
  await modal.locator("[data-onboarding-create-direction]").check();
  const refresh = page.waitForResponse((r) => r.url().endsWith("/api/venues"));
  await modal.locator("[data-onboarding-finish]").click();
  await refresh;
  await expect(modal.locator("[data-onboarding-finish]")).toBeEnabled();
  expect(writes).toEqual([]);
});

test("first-paper saving preserves journal identifiers, copy version and same DOI alternatives", async ({ page }) => {
  const doi = "10.1000/field-study";
  const alternatives = [{ doi, url: "https://example.org/repository/field.pdf", version: "acceptedVersion" }];
  const venueIssns = ["0885-6125", "1573-0565"];
  const openAccessPdfVersion = "submittedVersion";
  const record = {
    uniqueKey: "doi:" + doi, doi, title: "Marine field study", authors: [],
    venueName: "Machine Learning", venueIssns, openAccessPdfVersion,
    openAccessPdfUrl: "https://example.org/publisher/field.pdf",
    openAccessPdfAlternatives: alternatives, inLibrary: false,
    inRadar: false, matchedDirectionIds: [],
  };
  await page.route("**/api/papers/search**", (route) => route.request().method() === "GET"
    ? route.fulfill({ json: { results: [record], unavailableSources: [] } })
    : route.fulfill({ status: 503, json: {} }));
  await page.goto("/directions");
  await page.locator("[data-first-paper-input]").fill("marine ecology");
  await page.locator("[data-first-paper-search-btn]").click();
  const post = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/papers/search"));
  await page.locator("[data-first-paper-read-btn]").click();
  expect((await post).postDataJSON()).toMatchObject({
    doi, venueIssns, openAccessPdfVersion,
    openAccessPdfAlternatives: alternatives, downloadOaPdf: true,
  });
});

test("PDF fallback distinguishes 403 vs non-PDF, allows cancel without late-navigation hijack, preserves onboarding state, and supports direct local PDF upload", async ({
  page,
  request,
}) => {
  const createdIds: string[] = [];
  const sampleItems = [
    {
      uniqueKey: "doi:10.1000/denied-case",
      doi: "10.1000/denied-case",
      title: "Coastal Adaptation Under Sea Level Rise",
      authors: ["M. Sato"],
      venueName: "Climate Policy",
      year: 2026,
      abstract: "Regional coastal planning study.",
      url: "https://publisher.example.org/coastal",
      openAccessPdfUrl: "https://publisher.example.org/coastal.pdf",
      openAccessPdfAlternatives: [
        { doi: "10.1000/denied-case", url: "https://repo.example.org/coastal.pdf" },
      ],
      inLibrary: false,
      inRadar: false,
      matchedDirectionIds: [],
    },
    {
      uniqueKey: "doi:10.1000/html-case",
      doi: "10.1000/html-case",
      title: "Estuary Salinity Dynamics",
      authors: ["R. Gomez"],
      venueName: "Hydrology Review",
      year: 2025,
      abstract: "Salinity flux modeling.",
      url: "https://html.example.org/estuary",
      openAccessPdfUrl: "https://html.example.org/estuary",
      inLibrary: false,
      inRadar: false,
      matchedDirectionIds: [],
    },
    {
      uniqueKey: "doi:10.1000/slow-case",
      doi: "10.1000/slow-case",
      title: "Slow Grid Dispatch Analysis",
      authors: ["L. Nair"],
      venueName: "Energy Systems",
      year: 2026,
      abstract: "Slow upstream test.",
      url: "https://slow.example.org/grid",
      openAccessPdfUrl: "https://slow.example.org/grid.pdf",
      inLibrary: false,
      inRadar: false,
      matchedDirectionIds: [],
    },
  ];

  let slowReadyAfterCancel = false;
  const doiByPaperId = new Map<string, string>();

  await page.route("**/api/desktop", (route) =>
    route.fulfill({ json: ZERO_KEY_DESKTOP_STATE }),
  );
  await page.route("**/api/desktop/recommend", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body:
        "data: " +
        JSON.stringify({
          step: 4,
          discovery: "topic",
          rows: GENERAL_EXAMPLES,
        }) +
        "\n\n",
    }),
  );
  await page.route("**/api/papers/search**", async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      return route.fulfill({
        json: { results: sampleItems, unavailableSources: [] },
      });
    }
    const body = req.postDataJSON();
    const res = await route.fetch({ postData: { ...body, downloadOaPdf: false } });
    const saved = await res.json();
    createdIds.push(saved.paper.id);
    doiByPaperId.set(saved.paper.id, body.doi);
    return route.fulfill({ json: { ...saved, pdfQueuedOrReady: true } });
  });
  await page.route(/\/api\/papers\/[^/?]+$/, async (route) => {
    const id = route.request().url().split("/api/papers/")[1];
    const doi = doiByPaperId.get(id ?? "");
    if (!doi) return route.fallback();
    const res = await route.fetch();
    const json = await res.json();
    if (doi === "10.1000/denied-case") {
      return route.fulfill({
        json: {
          ...json,
          pdfStatus: "failed",
          metadata: { ...json.metadata, pdfFailure: "PDF_DENIED" },
        },
      });
    }
    if (doi === "10.1000/html-case") {
      return route.fulfill({
        json: {
          ...json,
          pdfStatus: "failed",
          metadata: { ...json.metadata, pdfFailure: "PDF_NOT_PDF" },
        },
      });
    }
    if (doi === "10.1000/slow-case") {
      if (slowReadyAfterCancel) {
        return route.fulfill({
          json: { ...json, pdfStatus: "ready", pdfPath: "/tmp/late.pdf" },
        });
      }
      return route.fulfill({ json: { ...json, pdfStatus: "downloading" } });
    }
    return route.fulfill({ json });
  });

  try {
    await page.setViewportSize({ width: 1180, height: 760 });
    await page.goto("/triage");
    const modal = page.locator("[data-onboarding-modal]");
    await modal.getByLabel("引导研究方向").fill("Coastal adaptation");
    await modal.locator("[data-onboarding-fast-match]").click();
    await expect(modal.locator("[data-venue-candidate-row]")).toHaveCount(3);

    // Uncheck first venue so we can verify selected venues are preserved across finder toggles
    const firstSwitch = modal.locator('[data-venue-candidate-row] [role="switch"]').first();
    await firstSwitch.click();
    await expect(firstSwitch).toHaveAttribute("aria-checked", "false");

    await modal.locator("[data-onboarding-toggle-finder]").click();
    const rows = modal.locator("[data-first-paper-item]");
    await expect(rows).toHaveCount(3);

    // 1. 403 Denied shows distinct reason, deduplicated external source links, retry & inline upload
    await rows.nth(0).locator("[data-first-paper-read-btn]").click();
    await expect(rows.nth(0).locator("[data-first-paper-record-status]")).toContainText("拒绝自动获取");
    await expect(rows.nth(0).locator("[data-first-paper-source-link]")).toHaveCount(2);
    await expect(rows.nth(0).locator("[data-first-paper-retry-pdf]")).toBeVisible();
    await expect(rows.nth(0).locator("[data-first-paper-upload-btn]")).toBeVisible();

    // 2. HTML non-PDF shows distinct non-PDF reason
    await rows.nth(1).locator("[data-first-paper-read-btn]").click();
    await expect(rows.nth(1).locator("[data-first-paper-record-status]")).toContainText("网页而非完整 PDF");

    // 3. Slow hang can be cancelled immediately; toggling back to venues preserves both venue selection & finder state without late navigation hijack
    await rows.nth(2).locator("[data-first-paper-read-btn]").click();
    const cancelBtn = rows.nth(2).locator("[data-first-paper-cancel-check]");
    await expect(cancelBtn).toBeVisible();
    await cancelBtn.click();
    await expect(rows.nth(2).locator("[data-first-paper-record-status]")).toContainText("已取消检查");

    // Even if backend later turns ready, staying in modal does NOT hijack navigation
    slowReadyAfterCancel = true;
    await modal.locator("[data-onboarding-toggle-finder]").click(); // back to venues
    await expect(firstSwitch).toHaveAttribute("aria-checked", "false");
    await expect(page).toHaveURL(/\/triage$/);

    // Reopen finder: exact query, 3 items, and failed/cancelled statuses are preserved without wiping!
    await modal.locator("[data-onboarding-toggle-finder]").click();
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0).locator("[data-first-paper-record-status]")).toContainText("拒绝自动获取");
    await expect(rows.nth(1).locator("[data-first-paper-record-status]")).toContainText("网页而非完整 PDF");
    await expect(rows.nth(2).locator("[data-first-paper-record-status]")).toContainText("已取消检查");
    // A real, already committed write can resolve after the user stops waiting.
    // Holding the response must not turn it into a navigation or a replacement.
    const committed = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route("**/api/papers/*/download", async route => {
      const path = new URL(route.request().url()).pathname;
      const response = await request.post(path, { multipart: { file: {
        name: "sample.pdf", mimeType: "application/pdf", buffer: buildFixturePdf(["Ocean record", "Evidence"]),
      } } });
      expect(response.status()).toBe(200);
      committed.resolve();
      await release.promise;
      await route.fulfill({ response });
    });
    const first = rows.first();
    await first.locator("[data-first-paper-retry-pdf]").click();
    await committed.promise;
    const late = page.waitForResponse("**/api/papers/*/download");
    try {
      await first.getByRole("button", { name: "停止等待" }).click();
      await modal.locator("[data-onboarding-toggle-finder]").click();
      await expect(firstSwitch).toHaveAttribute("aria-checked", "false");
    } finally {
      release.resolve();
    }
    await late;
    await modal.locator("[data-onboarding-toggle-finder]").click();
    await expect(first.locator("[data-first-paper-record-status]")).toContainText("后台任务可能仍在继续");
    await expect(page).toHaveURL(/\/triage$/);
    await assertCleanLayout(page, "onboarding-pdf-fallback-1180");
  } finally {
    for (const id of createdIds) {
      await request.delete("/api/papers/import?id=" + id).catch(() => {});
    }
  }
});

for (const english of [false, true]) {
  test(`first-paper file picker cannot replace a newer attachment (${english ? "EN" : "ZH"})`, async ({
    page, context, request,
  }) => {
    const locale = english ? "en-US" : "zh-CN";
    await page.setViewportSize(english ? { width: 1180, height: 760 } : { width: 1440, height: 900 });
    const doi = "10.5555/" + randomUUID();
    const title = "Coastal survey " + doi;
    const file = (text: string) => ({
      name: "sample.pdf", mimeType: "application/pdf", buffer: buildFixturePdf([text, "Methods"]),
    });
    await page.route("**/api/papers/search?**", route => route.fulfill({ json: {
      results: [{ uniqueKey: "doi:" + doi, doi, title, authors: [],
        inLibrary: false, inRadar: false, matchedDirectionIds: [] }],
      unavailableSources: [],
    } }));
    await page.goto("/directions");
    await page.locator(`[data-locale-option="${locale}"]`).click();
    await expect(page.locator("html")).toHaveAttribute("data-locale", locale);
    await page.locator("[data-first-paper-input]").fill("coastal survey");
    await page.locator("[data-first-paper-search-btn]").click();
    const save = page.waitForResponse("**/api/papers/search");
    await page.locator("[data-first-paper-read-btn]").click();
    const { paper } = await (await save).json();
    const path = "/api/papers/" + paper.id;
    const other = await context.newPage();
    try {
      const choosing = page.waitForEvent("filechooser");
      await page.locator("[data-first-paper-upload-btn]").click();
      const picker = await choosing;
      await other.goto("/reader/" + paper.id);
      const chosen = other.waitForEvent("filechooser");
      await other.locator("[data-reader-upload-btn]").first().click();
      const uploaded = other.waitForResponse("**" + path + "/download");
      await (await chosen).setFiles(file("Preserved coastal study"));
      const fresh = await uploaded;
      expect(fresh.status()).toBe(200);
      const winner = (await fresh.json()).paper;
      const stale = page.waitForResponse("**" + path + "/download");
      await picker.setFiles(file("Late second choice"));
      expect((await stale).status()).toBe(409);
      await expect(page).toHaveURL(/\/directions$/);
      await expect(page.locator("[data-first-paper-record-status]")).toContainText(
        english ? "original and its annotations are unchanged" : "已保留原件和批注",
      );
      await expect(page.locator("[data-first-paper-open-ready]")).toBeVisible();
      await expect(page.locator("[data-first-paper-upload-btn]")).toHaveCount(0);
      expect(await (await request.get(path)).json()).toMatchObject({
        pdfPath: winner.pdfPath, parsedMdPath: winner.parsedMdPath,
        metadata: { pdfVersion: 1, pdfSha256: winner.metadata.pdfSha256 },
      });
      await assertCleanLayout(page, "conflict-" + locale);
    } finally {
      await other.close();
      await request.delete(path);
      await page.locator('[data-locale-option="system"]').click();
    }
  });
}

for (const locale of ["zh-CN", "en-US"] as const) {
  test(`preprint fallback shows explicit preprint cue and Cancel never re-submits (${locale})`, async ({
    page,
  }) => {
    const isEn = locale === "en-US";
    let searchCalls = 0;
    const slowGate = Promise.withResolvers<void>();

    await page.route("**/api/papers/search**", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      searchCalls += 1;
      const q = new URL(route.request().url()).searchParams.get("q") ?? "";
      if (q.includes("slow cancel")) {
        await Promise.race([
          slowGate.promise,
          new Promise<void>((resolve) => setTimeout(resolve, 2500)),
        ]);
        await route.fulfill({
          json: {
            results: [
              {
                uniqueKey: "doi:10.5555/late-cancel",
                doi: "10.5555/late-cancel",
                title: "Late cancelled decoy paper",
                authors: ["D. Late"],
                venueName: "Delayed Journal",
                year: 2025,
                inLibrary: false,
                inRadar: false,
                matchedDirectionIds: [],
              },
            ],
            unavailableSources: [],
          },
        });
        return;
      }
      if (q.includes("formal journal")) {
        await route.fulfill({
          json: {
            results: [
              {
                uniqueKey: "doi:10.1038/s41586-025-99999-x",
                doi: "10.1038/s41586-025-99999-x",
                title: "Global coastal microplastics synthesis",
                authors: ["J. Rivera"],
                venueName: "Nature",
                venueIssns: ["0028-0836"],
                year: 2025,
                openAccessPdfUrl: "https://example.org/green-oa/coastal.pdf",
                openAccessPdfVersion: "submittedVersion",
                inLibrary: false,
                inRadar: false,
                matchedDirectionIds: [],
              },
            ],
            unavailableSources: ["Semantic Scholar", "Crossref"],
          },
        });
        return;
      }
      await route.fulfill({
        json: {
          results: [
            {
              uniqueKey: "arxiv:2502.20014",
              arxivId: "2502.20014",
              title: "Marine microplastics and coral ecology",
              authors: ["A. Researcher"],
              venueName: "arXiv",
              year: 2025,
              url: "https://arxiv.org/abs/2502.20014",
              openAccessPdfUrl: "https://arxiv.org/pdf/2502.20014.pdf",
              openAccessPdfVersion: "submittedVersion",
              evidence: [
                {
                  subject: "arxiv:2502.20014",
                  source: "arXiv",
                  kind: "published",
                  role: "version",
                  target: "10.5555/marine-example",
                  date: null,
                  record: null,
                  seen: "2026-01-01T00:00:00.000Z",
                },
              ],
              inLibrary: false,
              inRadar: false,
              matchedDirectionIds: [],
            },
          ],
          unavailableSources: ["OpenAlex", "Semantic Scholar", "Crossref"],
        },
      });
    });

    await page.setViewportSize({ width: 1180, height: 760 });
    await page.goto("/directions");
    await page.locator(`[data-locale-option="${locale}"]`).click();
    await expect(page.locator("html")).toHaveAttribute("data-locale", locale);
    try {
      const finder = page.locator('[data-first-paper-finder="true"]');
      const input = finder.locator('[data-first-paper-input="true"]');
      const searchBtn = finder.locator('[data-first-paper-search-btn="true"]');

      // U2: Cancel during slow search must abort cleanly without triggering a 2nd submit
      await input.fill("slow cancel query");
      await searchBtn.click();
      const cancelBtn = finder.locator('[data-first-paper-cancel-search="true"]');
      await expect(cancelBtn).toBeVisible();
      await cancelBtn.click();
      await expect(searchBtn).toBeVisible();
      slowGate.resolve();
      await page.waitForTimeout(300);
      expect(searchCalls).toBe(1);
      await expect(finder.locator('[data-first-paper-results="true"]')).toHaveCount(0);

      // U1: Re-searching after cancel succeeds and identifies arXiv preprint fallback clearly
      await input.fill("Marine microplastics ecology");
      await searchBtn.click();
      await expect(finder.locator('[data-first-paper-partial-sources="true"]')).toHaveAttribute(
        "data-preprint-fallback",
        "true",
      );
      await expect(finder.locator('[data-first-paper-partial-sources="true"]')).toContainText(
        isEn ? "showing preprint fallback results only" : "当前仅展示预印本后备结果",
      );
      const item = finder.locator('[data-first-paper-item="true"]').first();
      await expect(item).toHaveAttribute("data-is-preprint", "true");
      await expect(item.locator('[data-first-paper-preprint="true"]')).toHaveText(
        isEn ? "Preprint" : "预印本",
      );
      await expect(item).toContainText("arXiv 2502.20014");
      await expect(item).toContainText(isEn ? "Linked version" : "关联版本");

      // Formal journal record with submittedVersion green-OA copy is NOT mislabeled
      await input.fill("formal journal query");
      await searchBtn.click();
      const formalItem = finder.locator('[data-first-paper-item="true"]').first();
      await expect(formalItem).toContainText("Global coastal microplastics synthesis");
      await expect(formalItem).toHaveAttribute("data-is-preprint", "false");
      await expect(formalItem.locator('[data-first-paper-preprint="true"]')).toHaveCount(0);
      await assertCleanLayout(page, `preprint-cancel-${locale}`);
    } finally {
      await page.locator('[data-locale-option="system"]').click().catch(() => {});
    }
  });
}
