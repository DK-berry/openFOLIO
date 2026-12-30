import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { test } from "./next-library";

const title = "Coastal sediment transport";
const related = "Sediment transport in an estuary";
const doi = "10.5555/estuary";
const sentence = "Sediment transport varies across coastal sampling sites.";
const authors = "Coastal Survey Group";
async function importPdf(page: Page, origin: string, reference = false) {
  const heading = reference ? related : title;
  const citation = reference ? "Sediment settles in tidal channels." : doi + " [1]";
  const result = await page.request.post(origin + "/api/papers/import", {
    multipart: {
      title: heading,
      authors,
      abstract: sentence,
      ...(reference ? { doi } : {}),
      file: {
        name: reference ? "estuary.pdf" : "coast.pdf",
        mimeType: "application/pdf",
        buffer: buildFixturePdf(
          [
            heading,
            "Measurement at three sites.",
            ...(reference ? [] : ["References", "[1] " + related + ". " + doi]),
          ],
          reference ? doi : undefined,
          {
            // The evidence verifier matches the printed heading and byline to
            // the import record before it will accept a page-two quotation.
            1: `BT /F1 13 Tf 50 698 Td (${authors}) Tj 0 -22 Td (Abstract) Tj 0 -22 Td (${sentence}) Tj 0 -22 Td (${citation}) Tj ET\n`,
          },
        ),
      },
    },
  });
  expect(result.status(), await result.text()).toBe(201);
  const imported = await result.json();
  expect(imported.parsedPagesCount).toBe(reference ? 2 : 4);
  return imported.paper.id as string;
}

async function panel(page: Page, mode: "work" | "watches") {
  const tab = page.locator('[data-steward-tab="' + mode + '"]');
  if (!(await tab.isVisible())) await page.locator("button.agent-toggle").click();
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

test("work waits across reload and restart, recovers a stale cursor and decision, exports verified evidence", async ({
  page,
  library,
}) => {
  const { origin } = library;
  const paper = await importPdf(page, origin);
  await page.goto(origin + "/library");
  await expect(page.getByRole("tab", { name: /对比矩阵/ })).toHaveCount(0);
  await panel(page, "work");
  await page.locator("[data-work-new-btn]").click();
  await page.locator("#work-title-input").fill("Sediment evidence");
  await page.locator("[data-work-wizard]").getByText(title, { exact: true }).click();
  await page.getByLabel("关注维度 1").fill("Measurement");
  await page.getByLabel("关注维度 2").fill("Missing variable");
  await page.getByLabel("缺 PDF 时允许保留缺口交付").uncheck();
  const creation = page.waitForResponse(
    (r) => r.url() === origin + "/api/work-items" && r.request().method() === "POST",
  );
  await page.locator("[data-work-create-submit]").click();
  const created = await creation;
  expect(created.ok(), await created.text()).toBe(true);
  const id = (await created.json()).item.id;
  const endpoint = origin + "/api/work-items/" + id;
  const gate = page.locator("[data-needs-you-gate]");
  await expect(gate).toBeVisible();
  const key = await gate.getAttribute("data-needs-you-gate");
  const checkGate = async () => {
    await expect(page.locator('[data-toolbar-gate-badge="1"]')).toBeVisible();
    await panel(page, "work");
    await expect(page.locator('[data-steward-gate-badge="1"]')).toBeVisible();
    await page.locator('[data-work-item-card="' + id + '"]').click();
    await expect(gate).toHaveAttribute("data-needs-you-gate", key!);
  };
  await page.reload();
  await checkGate();
  const session = () => page.locator("html").getAttribute("data-library-session");
  const oldSession = await session();
  await page.goto("about:blank");
  await library.restart();
  await page.goto(origin + "/library");
  expect(await session()).not.toBe(oldSession);
  await checkGate();

  // Inject stale inputs only. All responses come from the production engine.
  await page.route(
    endpoint + "/events?*",
    (r) => r.continue({ url: endpoint + "/events?after=99999999" }),
    { times: 1 },
  );
  const reset = await page.waitForResponse((r) => r.url().endsWith("events?after=99999999"));
  const snapshot = page.waitForResponse(endpoint);
  expect(await reset.json()).toMatchObject({ resetRequired: true });
  expect((await snapshot).ok()).toBe(true);
  const decision = endpoint + "/decision";
  const submit = async () => {
    await page.locator("[data-gate-option=deliver_with_gaps]").click();
    const response = page.waitForResponse(decision);
    await page.locator("[data-gate-submit-btn]").click();
    return response;
  };
  await page.route(
    decision,
    (r) =>
      r.continue({ postData: JSON.stringify({ ...r.request().postDataJSON(), revision: 99 }) }),
    { times: 1 },
  );
  const fresh = page.waitForResponse(endpoint);
  expect((await submit()).status()).toBe(409);
  expect((await fresh).ok()).toBe(true);
  await expect(page.locator("[data-gate-conflict-banner]")).toBeVisible();
  await expect(gate).toBeVisible();
  const accepted = await submit();
  expect(accepted.status()).toBe(200);
  const before = library.counts().work_receipts;
  const replay = await page.request.post(decision, {
    data: accepted.request().postDataJSON(),
    headers: { "X-Library-Session": (await session())! },
  });
  expect(await replay.json()).toMatchObject({ deduplicated: true });
  expect(library.counts().work_receipts).toBe(before);
  await page.locator("[data-work-open-artifact-btn]").click();
  await expect(page.locator("[data-toolbar-gate-badge]")).toHaveCount(0);
  await expect(page.locator("[data-evidence-table]")).toContainText(title);
  await page.locator('[data-evidence-cell][data-cell-status="verified"]').first().click();
  await expect(page.locator("[data-artifact-source-pane]")).toContainText(
    "Measurement at three sites.",
  );
  for (const format of ["csv", "md"]) {
    const download = page.waitForEvent("download");
    await page.locator("[data-artifact-export-" + format + "]").click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(new RegExp("\\." + format + "$"));
    expect(readFileSync(await file.path(), "utf8")).toContain(title);
  }
  await page.locator("[data-jump-source-page]").first().click();
  await expect(page).toHaveURL(origin + "/reader/" + paper + "?page=2");
  await expect(page.locator('[data-current-page="2"]')).toBeVisible();
  await expect(page.locator('[data-pdf-page="2"] canvas').first()).toBeInViewport();
  expect(library.counts().work_usage).toBe(0);
});

test("subscription preview is read only and committed changes reach a single delta", async ({
  page,
  library,
}) => {
  const { origin } = library;
  const direction = await page.request.post(origin + "/api/directions", {
    data: { slug: "sediment", name: "Sediment", keywords: ["grain size"] },
  });
  expect(direction.status()).toBe(201);
  const { id } = await direction.json();
  async function addPaper(key: string, name: string) {
    const res = await page.request.post(origin + "/api/papers", {
      data: {
        title: name,
        uniqueKey: "title:" + key,
        authors: [],
        externalUrl: "https://example.org/" + key,
        directionIds: [id],
      },
    });
    expect(res.status(), await res.text()).toBe(201);
  }
  await addPaper("first", title);
  await page.goto(origin + "/library");
  await panel(page, "watches");
  await page.locator("[data-watch-new-btn]").click();
  await page.locator("#watch-name-input").fill("Tidal variations");
  await page.getByLabel("选择研究方向").selectOption(id);
  const baseline = library.counts();
  await page.locator("[data-watch-preview-btn]").click();
  await expect(page.locator("[data-watch-preview-result]")).toContainText(/匹配\s*1/);
  expect(library.counts()).toEqual(baseline);
  await page.locator("[data-watch-submit-btn]").click();
  await expect(page.getByRole("switch", { name: "开关订阅：Tidal variations" })).toBeChecked();
  expect(library.counts().watch_bindings).toBe(1);
  await addPaper("second", related);
  const pending = page.locator("[data-watch-delta-card]");
  await expect(async () => {
    await page.locator("[data-watch-delta-btn]").click();
    await expect(pending).toContainText(related, { timeout: 1000 });
  }).toPass({ timeout: 6000 });
  await expect(pending).not.toContainText(title);
  const counts = library.counts();
  const read = page.waitForResponse((res) => res.url().endsWith("/delta"));
  await page.locator("[data-watch-delta-btn]").click();
  expect((await (await read).json()).delta.items).toMatchObject([{ changeType: "added" }]);
  expect(library.counts()).toEqual(counts);
  expect(counts.work_usage).toBe(0);
  await panel(page, "work");
  await page.locator("[data-work-new-btn]").click();
  await page.getByRole("button", { name: /变更摘要/ }).click();
  await expect(page.getByLabel("选择已启用的订阅")).toContainText("Tidal variations");
  await page.locator("[data-work-create-submit]").click();
  await page.locator("[data-work-open-artifact-btn]").click();
  await expect(page.locator("[data-artifact-digest]")).toContainText(related);
});

test("partial Echo results stay distinct from no matches and refresh on the same page", async ({
  page, library: { origin },
}) => {
  await importPdf(page, origin, true);
  const id = await importPdf(page, origin);
  // Hold the index in its initial state until the popover has been inspected.
  let warming = true;
  await page.route("**/api/reader/echo?*", (route) => warming
    ? route.fulfill({ json: { paperId: id, page: 1, items: [], warming: true, elapsedMs: 1 } })
    : route.continue());
  await page.goto(origin + "/reader/" + id);
  await page.locator("[data-reader-echo-btn]").click();
  await expect(page.locator("[data-echo-warming]")).toBeVisible();
  await expect(page.locator("[data-echo-empty]")).toHaveCount(0);
  warming = false;
  await expect(page.locator("[data-reader-echo-popover]")).toContainText(related);
  await expect(page.locator("[data-echo-warming]")).toHaveCount(0);
});

test("real PDF selection, saved note, unsent follow-up, DOI and library echoes lead to two readable PDFs", async ({
  page,
  library,
}) => {
  const { origin } = library;
  const secondaryId = await importPdf(page, origin, true);
  const id = await importPdf(page, origin);
  await page.goto(origin + "/reader/" + id);
  const first = page.locator('[data-pdf-page="1"]');
  const line = first.getByText(sentence, { exact: true });
  const glance = page.locator("[data-citation-glance-card]");
  const echo = page.locator("[data-reader-echo-btn]");
  await expect(line).toBeVisible();
  await expect(echo).toHaveAttribute("data-has-items", "true");
  await expect(page.locator("[data-reader-echo-popover]")).toHaveCount(0);
  await line.click();
  await expect(glance).toHaveCount(0);
  const explain = async () => {
    const box = await line.boundingBox();
    if (!box) throw Error("Missing PDF text layer");
    const mid = box.y + box.height / 2;
    await page.mouse.move(box.x + 1, mid);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, mid, { steps: 12 });
    await page.mouse.up();
    const answer = page.waitForResponse(origin + "/api/reader/quick-explain");
    await page.locator("[data-selection-quick-explain]").click();
    expect((await answer).ok()).toBe(true);
    await expect(page.locator("[data-quick-explain-offline]")).toBeVisible();
  };
  await explain();
  const save = page.waitForResponse(
    (res) => res.url().endsWith("/notes") && res.request().method() === "PUT",
  );
  await page.locator("[data-quick-explain-save]").click();
  const saved = await save;
  expect(saved.ok()).toBe(true);
  expect(await saved.text()).toContain("Sediment transport");
  if (!(await page.locator("[data-quick-explain-ask]").isVisible())) await explain();
  await page.locator("[data-quick-explain-ask]").click();
  const prompt = page.locator(
    'aside[aria-label="笔记与 AI 助手"] [data-steward-panel=true] textarea[aria-label="发消息给助手"]',
  );
  await expect(prompt).toHaveValue(/Sediment transport[\s\S]*速解参考/);
  const references = first.getByText(doi + " [1]", { exact: true });
  for (const token of [doi, "[1]"]) {
    // Focusing the assistant can scroll the citation under the fixed toolbar.
    // Bring the text back into the PDF viewport before measuring a glyph.
    await references.evaluate((span) => span.scrollIntoView({ block: "center", behavior: "instant" }));
    const point = await references.evaluate((span, target) => {
      const text = span.firstChild!;
      const start = text.textContent!.indexOf(target);
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + target.length);
      const box = range.getBoundingClientRect();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      return { x, y, onText: span.contains(document.elementFromPoint(x, y)) };
    }, token);
    expect(point.onText).toBe(true);
    const lookup = page.waitForResponse(origin + "/api/reader/glance");
    await page.mouse.click(point.x, point.y);
    expect((await lookup).request().postDataJSON().citationText).toBe(token);
    await expect(glance).toContainText(related);
    await page.getByRole("button", { name: "关闭轻瞥" }).click();
  }
  await page.locator("[data-reader-parallel-btn]").click();
  const candidate = page.locator("[data-glance-candidate]").filter({ hasText: related });
  await expect(candidate).toContainText("共同作者");
  await candidate.click();
  await expect(glance).toContainText(related);
  await page.getByRole("button", { name: "关闭轻瞥" }).click();
  await echo.click();
  await page
    .getByRole("button", { name: "轻瞥《" + related + "》" })
    .first()
    .click();
  await expect(glance).toContainText(related);
  const pdfRequest = page.waitForRequest((request) =>
    new URL(request.url()).pathname === "/api/papers/" + secondaryId + "/pdf");
  await page.locator("[data-glance-parallel-btn]").click();
  expect((await pdfRequest).headers()["x-library-session"]).toBe(
    await page.locator("html").getAttribute("data-library-session"),
  );
  await expect(first.locator("canvas").first()).toBeVisible();
  await expect(page.locator('[data-secondary-page="1"] canvas')).toBeVisible();
  const compared = page.waitForResponse(origin + "/api/reader/compare-brief");
  await page.locator("[data-parallel-compare-pill]").click();
  expect((await compared).ok()).toBe(true);
  await expect(page.locator("[data-compare-dimension]")).toHaveCount(3);
  for (const item of ["核心问题", "核心方法", "关键结论"])
    await expect(page.locator("[data-parallel-compare-card]")).toContainText(item);
  const canvas = await page.locator('[data-secondary-page="1"] canvas').elementHandle();
  await page.getByRole("button", { name: "关闭右侧并排" }).click();
  await expect(page.locator("[data-secondary-page]")).toHaveCount(0);
  await expect.poll(() => canvas!.evaluate((el) => [(el as HTMLCanvasElement).width, (el as HTMLCanvasElement).height])).toEqual([0, 0]);
  await canvas!.dispose();
  await expect(first.locator("canvas").first()).toBeVisible();
});
