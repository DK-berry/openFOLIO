import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixturePdf } from "../fixtures/polish-r2-pdf";

async function assertAligned(page: Page, rows: Locator) {
  const header = page.locator('[data-table-header="true"]');
  const aligned = [
    "year",
    "category",
    "importance",
    "status",
    "pdf",
    "actions",
  ];
  for (const col of aligned) {
    const selector = `[data-col="${col}"]`;
    const boxes = await Promise.all([
      header.locator(selector).boundingBox(),
      ...(await rows.all()).map((row) => row.locator(selector).boundingBox()),
    ]);
    expect(boxes.length).toBeGreaterThan(2);
    expect(boxes.every(Boolean), `${col} boxes`).toBe(true);
    const xs = boxes.map((box) => box!.x);
    expect(
      (Math.max(...xs) - Math.min(...xs)).toFixed(1),
      `${col} alignment`,
    ).toBe("0.0");
  }
  const controls = page.locator('[data-library-control-bar="true"]');
  expect(
    await controls.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
}

for (const { width, height, theme } of [
  { width: 1440, height: 900, theme: "light" },
  { width: 1440, height: 900, theme: "dark" },
  { width: 1024, height: 768, theme: "light" },
] as const) {
  test(`search and add at ${width}×${height} (${theme})`, async ({
    page,
    request,
  }, testInfo) => {
    const tag = `${width}-${theme}`;
    const title = `Index layouts for reproducible file search in shared archives (${tag})`;
    const group = `精读 ${tag}`;
    const category = `文件索引 ${tag}`;
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height });
    await page.addInitScript(
      (value) => localStorage.setItem("folio-theme", value),
      theme,
    );

    const directionRes = await request.post("/api/directions", {
      data: {
        name: category,
        slug: `index-${tag}`,
        keywords: ["index layouts"],
      },
    });
    expect(directionRes.ok(), await directionRes.text()).toBe(true);
    const directionId = (await directionRes.json()).id as string;
    const collectionRes = await request.post("/api/collections", {
      data: { name: group },
    });
    expect(collectionRes.ok(), await collectionRes.text()).toBe(true);
    const collectionId = (await collectionRes.json()).id as string;
    const savedRes = await request.post("/api/papers", {
      data: {
        uniqueKey: `title:existing-${tag}`,
        title: `Existing Paper ${tag}`,
        authors: ["Lin Qiu"],
        externalUrl: "https://example.org/existing",
      },
    });
    expect(savedRes.ok(), await savedRes.text()).toBe(true);
    const savedId = (await savedRes.json()).id as string;
    let addedId: string | undefined;
    const searchParams: URLSearchParams[] = [];

    await page.route("**/api/papers/search?*", (route) => {
      searchParams.push(new URL(route.request().url()).searchParams);
      const result = {
        title,
        year: 2026,
        venueName: "Expert Systems with Applications",
        authors: ["Alice Green", "Rui Chen", "Lin Qiu", "Mei Yang", "Fang Li"],
        abstract:
          "This paper studies index layouts for reproducible file search in shared archives. ".repeat(
            5,
          ),
        doi: `10.5555/example.2026.${tag}`,
        uniqueKey: `doi:10.5555/example.2026.${tag}`,
        citationCount: 12,
        url: "https://example.org/new",
        inLibrary: false,
        inRadar: false,
        matchedDirectionIds: [directionId],
      };
      return route.fulfill({
        json: {
          results: [
            result,
            {
              ...result,
              title: "Already saved",
              uniqueKey: "title:already-saved",
              inLibrary: true,
              existingPaperId: savedId,
              openAccessPdfUrl: "https://example.org/article.pdf",
            },
              ...Array.from({ length: 7 }, (_, index) => ({
                ...result,
                title: `Related study ${index + 1}`,
                uniqueKey: `title:related-${index}`,
                inRadar: index === 0,
              })),
          ],
          unavailableSources: ["Semantic Scholar"],
        },
      });
    });

    try {
      await page.goto("/library");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const add = page.getByRole("button", { name: "添加论文" });
      await add.click();
      const dialog = page.getByRole("dialog", { name: "添加论文" });
      await expect(
        dialog.getByRole("button", { name: "联网检索添加" }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(
        dialog.getByRole("button", { name: "上传本地 PDF" }),
      ).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "手动填写" }),
      ).toBeVisible();
      await expect(
        dialog.getByLabel("归入分组").locator("option", { hasText: group }),
      ).toHaveCount(1);
      const box = (await dialog.boundingBox())!;
      expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThan(1);
      expect(Math.abs(box.y + box.height / 2 - height / 2)).toBeLessThan(1);
      await dialog
        .getByLabel("论文题目、DOI、PMID 或 arXiv ID")
        .fill("Index layouts");
      await dialog.getByLabel("期刊 / 会议（可选）").fill("ESWA");
      const year = dialog.getByLabel("年份（可选）");
      await year.fill("2026");
      await year.press("Enter");
      await expect(
        dialog.getByText("Semantic Scholar 暂时不可用"),
      ).toBeVisible();
      expect(Object.fromEntries(searchParams[0] ?? [])).toEqual({
        q: "Index layouts",
        venue: "ESWA",
        year: "2026",
      });
      const result = dialog
        .getByRole("listitem")
        .filter({ has: page.getByRole("heading", { name: title }) });
      await expect(result).toContainText(
        "Expert Systems with Applications · 2026 · 引用 12",
      );
      await expect(result.getByText(/Fang Li/)).toHaveCount(0);
      await expect(result.getByText(/et al\./)).toBeVisible();
      const oaLink = dialog.getByRole("link", { name: /免费 OA 全文/ });
      await expect(oaLink).toBeVisible();
      await expect(oaLink).toHaveAttribute(
        "href",
        "https://example.org/article.pdf",
      );
      await expect(oaLink).toHaveAttribute("target", "_blank");
      await expect(dialog.getByText("已在雷达库")).toBeVisible();
      await expect(dialog.getByText("已在文库")).toBeVisible();
      const results = dialog.locator("[aria-busy]");
      expect(
        await results.evaluate(
          (element) => element.scrollHeight > element.clientHeight,
        ),
      ).toBe(true);
      await dialog
        .getByLabel("默认星级")
        .selectOption({ label: "★★★ 核心必读" });
      await dialog.getByLabel("归入分组").selectOption({ label: group });

      const post = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/papers/search" &&
          response.request().method() === "POST",
      );
      await result.getByRole("button", { name: "加入文库" }).click();
      const response = await post;
      expect(response.status(), await response.text()).toBe(201);
      addedId = (await response.json()).paper.id as string;
      await expect(result).toContainText("已加入 · 打开精读");
      await expect(
        result.getByRole("link", { name: /打开精读/ }),
      ).toHaveAttribute("href", `/reader/${addedId}`);
      await page.screenshot({ path: testInfo.outputPath("search-dialog.png") });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();

      const rows = page.locator("[data-library-row]");
      const newRow = rows.filter({ hasText: title });
      await expect(newRow.locator('[data-col="year"]')).toHaveText("2026");
      await expect(newRow.locator('[data-col="category"]')).toContainText(
        category,
      );
      await expect(newRow.locator('[data-col="importance"]')).toContainText(
        "★★★",
      );
      await expect(newRow.getByRole("button", { name: group })).toBeVisible();
      await assertAligned(page, rows);
      await page.screenshot({ path: testInfo.outputPath("library-table.png") });

      await add.click();
      await expect(dialog).toBeVisible();
      await page.mouse.click(4, 4);
      await expect(dialog).toBeHidden();
      for (const key of ["j", "k", "s", "x"]) await page.keyboard.press(key);
      await expect(page.locator("kbd")).toHaveCount(0);
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(/\/library$/);
      await expect(newRow).toBeVisible();
      await page.reload();
      await expect(newRow.getByRole("button", { name: group })).toBeVisible();
      await expect(newRow.locator('[data-col="importance"]')).toContainText(
        "★★★",
      );
      expect(errors).toEqual([]);
    } finally {
      if (addedId) await request.delete(`/api/papers/${addedId}`);
      await request.delete(`/api/papers/${savedId}`);
      await request.delete(`/api/collections/${collectionId}`);
      await request.delete(`/api/directions/${directionId}`);
    }
  });
}

test("still supports manual entry and local PDF upload", async ({
  page,
  request,
}) => {
  const createdIds: string[] = [];
  try {
    await page.goto("/library");
    const add = page.getByRole("button", { name: "添加论文" }).first();
    const dialog = page.getByRole("dialog", { name: "添加论文" });
    await add.click();
    await dialog.getByRole("button", { name: "手动填写" }).click();
    await dialog.getByLabel("论文标题").fill("A manually entered reference");
    await dialog.getByLabel("重要度").selectOption("1");
    const manualResp = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/papers/search" &&
        r.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "先保存" }).click();
    const manualJson = await (await manualResp).json();
    if (manualJson?.paper?.id) createdIds.push(manualJson.paper.id as string);
    await expect(dialog).toBeHidden();
    await expect(
      page
        .locator("[data-library-row]")
        .filter({ hasText: "A manually entered reference" })
        .locator('[data-col="importance"]'),
    ).toContainText("★");

    await add.click();
    await dialog.getByRole("button", { name: "上传本地 PDF" }).click();
    await dialog.getByLabel("选择本地 PDF 文件").setInputFiles({
      name: "Offline paper.pdf",
      mimeType: "application/pdf",
      buffer: fixturePdf(),
    });
    const pdfResp = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/papers/import" &&
        r.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "先保存" }).click();
    const pdfJson = await (await pdfResp).json();
    if (pdfJson?.paper?.id) createdIds.push(pdfJson.paper.id as string);
    await expect(dialog).toBeHidden();
    const row = page
      .locator("[data-library-row]")
      .filter({ hasText: "Offline paper" });
    await expect(row.locator("[data-pdf-ready]")).toHaveAttribute(
      "data-pdf-ready",
      "true",
    );
  } finally {
    for (const id of createdIds) {
      await request.delete(`/api/papers/${id}`);
    }
  }
});

test("keeps the paper when the background PDF attempt fails", async ({
  request,
}) => {
  const response = await request.post("/api/papers/search", {
    data: {
      title: "Background PDF failure fixture",
      openAccessPdfUrl: "https://pdf.example.invalid:444/fixture.pdf",
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const result = await response.json();
  expect(result).toMatchObject({
    ok: true,
    alreadyExists: false,
    pdfQueuedOrReady: true,
  });
  try {
    await expect
      .poll(async () => {
        const paper = await request.get(`/api/papers/${result.paper.id}`);
        expect(paper.ok()).toBe(true);
        return (await paper.json()).pdfStatus;
      })
      .toBe("failed");
  } finally {
    await request.delete(`/api/papers/${result.paper.id}`);
  }
});

test("venue search distinguishes an empty result from source outages and ambiguous names in both languages", async ({ page }) => {
  const unavailableSources = ["OpenAlex", "Semantic Scholar", "Crossref"];
  const cases = [
    { json: { results: [], unavailableSources: [] }, zh: "没有找到匹配的论文", en: "No matching papers found" },
    { json: { results: [], unavailableSources: ["Crossref"], venueStatus: "partial" }, zh: "可用来源中没有找到该刊会的论文", en: "No match in the available sources" },
    { json: { results: [], unavailableSources, venueStatus: "unavailable" }, zh: "所有检索来源暂时不可用", en: "All search sources are unavailable" },
    { json: { results: [], unavailableSources: [], venueStatus: "ambiguous" }, zh: "请填写刊会全名或 ISSN", en: "Enter the full venue name or ISSN" },
  ];
  let response = cases[0]!.json;
  await page.route("**/api/papers/search?*", (route) => route.fulfill({ json: response }));
  for (const locale of ["zh", "en"] as const) {
    await page.goto("/library");
    await page.getByRole("button", { name: locale === "en" ? "EN" : "中文", exact: true }).click();
    await page.getByRole("button", { name: locale === "en" ? "Add paper" : "添加论文", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    const q = dialog.locator("[name=q]");
    await dialog.locator("[name=venue]").fill("SCT");
    await q.fill("Index Layouts");
    for (const scenario of cases) {
      response = scenario.json;
      await q.press("Enter");
      await expect(dialog).toContainText(scenario[locale]);
      await expect(dialog.locator("li")).toHaveCount(0);
    }
  }
  await page.goto("/library");
  await page.getByRole("button", { name: "中文", exact: true }).click();
});

test("an ambiguous local abbreviation stops at the actual search API before contacting a source", async ({
  page, request,
}) => {
  const added = await request.post("/api/venues", { data: {
    abbr: "ESWA", fullName: "Experimental Systems With Archives", kind: "journal",
    connectorType: "openalex", connectorConfig: { issn: "1234-5679" },
  } });
  expect(added.status()).toBe(201);
  const { id } = await added.json();
  try {
    await page.goto("/library");
    await page.getByRole("button", { name: "添加论文", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("[name=venue]").fill("ESWA");
    const q = dialog.locator("[name=q]");
    await q.fill("Archives");
    const search = page.waitForResponse("**/api/papers/search?*");
    await q.press("Enter");
    expect(await (await search).json()).toEqual({
      results: [], venueStatus: "ambiguous", unavailableSources: [],
    });
    await expect(dialog).toContainText("请填写刊会全名或 ISSN");
    await expect(dialog.locator("li")).toHaveCount(0);
  } finally {
    await request.delete("/api/venues/" + id);
  }
});

test("adding a search result retains both source ISSNs without switching to a namesake", async ({
  page, request,
}) => {
  const venueName = "Machine Learning";
  const venueIssns = ["0885-6125", "1573-0565"];
  const other = await request.post("/api/venues", { data: {
    abbr: "OTHERML", fullName: venueName, kind: "journal",
    connectorType: "openalex", connectorConfig: { issn: "1234-5679" },
  } });
  expect(other.status()).toBe(201);
  const { id } = await other.json();
  let addedId: string | undefined;
  try {
    const doi = "10.5555/issns-" + Date.now();
    await page.route("**/api/papers/search?*", route => route.fulfill({ json: {
      unavailableSources: ["Semantic Scholar"],
      results: [{ venueName, venueIssns, title: "A test of machine learning", authors: [], doi, year: 2025,
        uniqueKey: "doi:" + doi, inLibrary: false, inRadar: false, matchedDirectionIds: [] }],
    } }));
    await page.goto("/library");
    await page.getByRole("button", { name: "添加论文", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("[name=venue]").fill(venueIssns[0]!);
    const q = dialog.locator("[name=q]");
    await q.fill("learning");
    await q.press("Enter");
    await expect(dialog.getByText("A test of machine learning")).toBeVisible();
    const posted = page.waitForResponse(r => r.url().endsWith("/api/papers/search") && r.request().method() === "POST");
    await dialog.getByRole("button", { name: "加入文库", exact: true }).click();
    const response = await posted;
    expect(response.status()).toBe(201);
    addedId = (await response.json()).paper.id;
    expect(response.request().postDataJSON().venueIssns).toEqual(venueIssns);
    const saved = await (await request.get("/api/papers/" + addedId)).json();
    expect(saved.metadata.venueIssns).toEqual(venueIssns);
    expect(saved.metadata.venueId).not.toBe(id);
  } finally {
    if (addedId) await request.delete("/api/papers/" + addedId);
    await request.delete("/api/venues/" + id);
  }
});
