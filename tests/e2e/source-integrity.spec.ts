import { test, expect } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";

test("reviews fields in the library and reader without moving citations or disclosing metadata", async ({
  page,
  request,
}, info) => {
  const doi = "10.5555/review.local";
  const target = "10.5555/notice";
  const title = "Archive record sample";
  const create = await request.post("/api/papers", {
    data: {
      uniqueKey: "title:review-seed",
      title,
      doi,
      authors: ["Author"],
      externalUrl: "https://example.org/sample",
      metadata: {
        crossref: {
          DOI: doi,
          "updated-by": [
            {
              DOI: target,
              type: "retraction",
              source: "publisher",
              updated: { "date-parts": [[2025, 4, 5]] },
            },
          ],
          relation: {
            "has-preprint": [{ "id-type": "doi", id: "10.5555/pre" }],
          },
        },
      },
    },
  });
  expect(create.status()).toBe(201);
  const paper = await create.json();
  const path = "/api/papers/" + paper.id;
  const upload = await request.post(path + "/download", {
    multipart: {
      file: {
        name: "example.pdf",
        mimeType: "application/pdf",
        buffer: buildFixturePdf([
          "Archive record sample. Measurements were repeated to verify the results.",
        ]),
      },
    },
  });
  expect(upload.ok(), await upload.text()).toBe(true);
  const reimport = () =>
    request.post("/api/papers/import", {
      data: {
        doi: "https://doi.org/" + doi.toUpperCase(),
        title: "Suggested title",
        authors: ["Alternate"],
        lookupRemote: false,
      },
    });
  expect((await reimport()).status()).toBe(200);
  const external: string[] = [];
  page.on("request", (req) => {
    if (/api\.(crossref|openalex)\.org/.test(req.url()))
      external.push(req.url());
  });
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto("/library");
  const row = page.locator("[data-library-row]").filter({ hasText: title });
  await expect(row.getByText(/撤稿 · 需复核/)).toBeVisible();
  await row.getByLabel("论文操作").selectOption("review");
  const dialog = page.getByRole("dialog", { name: "版本与修订" });
  await expect(dialog.getByText("仅向 Crossref 发送本篇 DOI")).toBeVisible();
  await expect(
    dialog.getByText("Crossref · 出版方 · 2025-04-05"),
  ).toBeVisible();
  await expect(dialog.getByRole("link", { name: target })).toHaveAttribute(
    "href",
    "https://doi.org/" + target,
  );
  await expect(dialog.getByRole("link", { name: "10.5555/pre" })).toBeVisible();
  const heading = dialog.getByRole("region", { name: "题名" });
  await heading.getByRole("button", { name: "保留" }).click();
  await expect(heading).toContainText("已保留文库值");
  const authors = dialog.getByRole("region", { name: "作者" });
  await authors.getByRole("button", { name: "采纳" }).click();
  await expect(authors.getByText("Alternate", { exact: true })).toBeVisible();
  await authors.getByRole("button", { name: "撤销" }).click();
  await expect(authors.getByText("Author", { exact: true })).toBeVisible();
  await heading.getByRole("button", { name: "修订" }).click();
  await heading.getByRole("textbox").fill("My revision");
  await heading.getByRole("button", { name: "保存" }).click();
  await expect(heading.getByText("My revision")).toBeVisible();
  await dialog.screenshot({ path: info.outputPath("review.png") });
  await dialog.getByRole("button", { name: "关闭" }).click();
  await reimport();
  await page.goto("/reader/" + paper.id);
  await expect(
    page.getByRole("heading", { name: "My revision" }),
  ).toBeVisible();
  const bar = page
    .locator("header")
    .filter({ has: page.getByRole("heading", { name: "My revision" }) });
  for (const width of [1181, 1024, 820, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    await expect
      .poll(() => bar.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
  }
  await page.getByRole("button", { name: "撤稿 · 需复核" }).click();
  await heading.getByRole("button", { name: "撤销" }).click();
  await expect(heading.getByText(title, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "关闭" }).click();
  const toggle = page.getByRole("button", { name: "右栏", exact: true });
  if ((await toggle.getAttribute("aria-expanded")) === "false")
    await toggle.click();
  await page.getByRole("tab", { name: "AI 精读助手" }).click();
  await page.getByRole("tab", { name: "问论文" }).click();
  await page.getByLabel("向论文提问").fill("What measurements were repeated?");
  await page.getByRole("button", { name: "发送追问" }).click();
  const turn = page.locator("[data-qa-status=done]").last();
  await expect(turn.getByText("撤稿 · 需复核")).toBeVisible();
  await expect(
    turn.locator("button[title='跳转到第 1 页']").first(),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("reader.png") });
  expect(external).toEqual([]);
  expect((await (await request.get(path)).json()).title).toBe(title);
});

test("opt-in live Crossref lookup for a public sample via the local server", async ({
  page,
  request,
}, info) => {
  test.skip(
    process.env.FOLIO_TEST_CROSSREF !== "1",
    "External public DOI test is opt-in",
  );
  const doi = "10.1148/85.3.474";
  const created = await request.post("/api/papers/import", {
    data: { doi, lookupRemote: false },
  });
  const { paper } = await created.json();
  await page.goto("/reader/" + paper.id);
  await page.getByRole("button", { name: "核对", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "版本与修订" });
  await expect(dialog.getByText("出版状态未知")).toBeVisible();
  await dialog.getByRole("button", { name: "核查本篇" }).click();
  await expect(dialog.getByRole("status")).toContainText("已取得更新记录", {
    timeout: 15000,
  });
  await expect(
    dialog.getByText(/Retraction Watch #19937/).first(),
  ).toBeVisible();
  const result = await (await request.get("/api/papers/" + paper.id)).json();
  const kinds = new Set(
    result.metadata.publicationEvidence.map((e: { kind: string }) => e.kind),
  );
  if (kinds.has("retraction") && kinds.has("concern"))
    await expect(dialog.getByText("证据冲突，待核实")).toBeVisible();
  expect(result.title).toBe(paper.title);
  expect(result.metadata.sourceReview.fields.title.offer.source).toBe(
    "Crossref",
  );
  await dialog.screenshot({ path: info.outputPath("live.png") });
});
