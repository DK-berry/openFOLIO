import { replacementToken } from "../../src/shared/pdf-access";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { waitForSelectionToolbar } from "./reader-selection";

const publicPdf = process.env.FOLIO_READER_TEST_PDF;
const fixtureProvider = process.env.FOLIO_READER_TEST_PROVIDER === "1";
const original = "No significant difference was observed.";
const comparison = "Treatment was ineffective at -12% relative change.";
const fixture = buildFixturePdf([
  "The reference sample was measured twice.",
  "These results were obtained in a controlled comparison. " + comparison,
  original + " The trial used independent groups.",
  "Repeated observation. Repeated observation.",
]);
const file = (buffer: Buffer) => ({
  name: "sample.pdf",
  mimeType: "application/pdf",
  buffer,
});
const viewport = (page: Page) => page.getByLabel("PDF 阅读区");
const scroll = (page: Page) =>
  viewport(page).evaluate((el) => [el.scrollLeft, el.scrollTop]);
const back = (page: Page) => page.getByRole("button", { name: /返回阅读/ });
const exact = (page: Page, number: number) =>
  page.locator(`[data-pdf-page="${number}"] [data-rect-pulse=exact]`).first();
const turns = (page: Page) => page.locator("[data-qa-status=done]");
const firstQuote = (page: Page) =>
  turns(page).last().locator('button[class*="citationRow"]').first();

async function upload(page: Page, bytes = fixture) {
  const response = await page.request.post("/api/papers/import", {
    multipart: { title: "Sample " + randomUUID(), file: file(bytes) },
  });
  expect(response.ok()).toBe(true);
  const { paper } = await response.json();
  return "/api/papers/" + paper.id;
}

async function openReader(page: Page, api: string) {
  const restored = page.waitForResponse((r) =>
    r.url().includes(api + "/position?"),
  );
  await page.goto(api.replace("/api/papers/", "/reader/"));
  await page.locator('[data-pdf-page="1"] canvas').waitFor();
  await restored;
  await openQuestions(page);
}

async function openQuestions(page: Page) {
  const toggle = page.getByRole("button", { name: "右栏", exact: true });
  if ((await toggle.getAttribute("aria-expanded")) === "false")
    await toggle.click();
  await page.getByRole("tab", { name: "AI 精读助手" }).click();
  await page.getByRole("tab", { name: "问论文" }).click();
}

async function ask(page: Page, question: string) {
  const input = page.getByLabel("向论文提问");
  await input.fill(question);
  await page.getByRole("button", { name: "发送追问", exact: true }).click();
}

async function saved(page: Page, api: string) {
  return (await (await page.request.get(api + "/position")).json()).position;
}

async function history(page: Page, api: string) {
  return (await (await page.request.get(api + "/qa")).json()).turns;
}

test("public PDF locates two distinct passages and returns without saving either preview", async ({
  page,
}, info) => {
  test.skip(!publicPdf, "Supply the public arXiv 1706.03762 v7 PDF.");
  const bytes = readFileSync(publicPdf!);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    "bdfaa68d8984f0dc02beaca527b76f207d99b666d31d1da728ee0728182df697",
  );
  await page.setViewportSize({ width: 1280, height: 810 });
  const api = await upload(page, bytes);
  await openReader(page, api);
  await viewport(page).evaluate((el) => {
    el.scrollTop = 354;
  });
  await expect
    .poll(async () => (await saved(page, api))?.offset)
    .toBeGreaterThan(0);
  const reading = await saved(page, api);
  const start = await scroll(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && request.url().endsWith(api + "/position"))
      writes.push(request.postData()!);
  });
  for (const [index, question, number, excerpt] of [
    [0, "Residual dropout sub-layer normalized", 8, "We apply dropout"],
    [1, "Adam optimizer learning rate", 7, "We used the Adam optimizer"],
  ] as const) {
    await ask(page, question);
    await expect(turns(page)).toHaveCount(index + 1);
    await expect(firstQuote(page)).toContainText(excerpt);
    await firstQuote(page).click();
    await expect(exact(page, number)).toBeInViewport();
    await expect(back(page)).toContainText("第 1 页");
    await page.screenshot({ path: info.outputPath("page-" + number + ".png") });
  }
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await page.waitForTimeout(1300); // Exceed the normal position save interval.
  await back(page).click();
  await expect.poll(() => scroll(page)).toEqual(start);
  console.log("Public PDF hits 2/2", {
    start,
    returned: await scroll(page),
    writes,
  });
  expect(writes).toEqual([]);
  expect(await saved(page, api)).toEqual(reading);
  await openReader(page, api);
  await expect(turns(page)).toHaveCount(2);
  await expect.poll(() => scroll(page)).toEqual(start);
  await firstQuote(page).click();
  await expect(exact(page, 7)).toBeInViewport();
  await page.reload(); // pagehide while still inspecting
  await expect.poll(() => scroll(page)).toEqual(start);
  expect(await saved(page, api)).toEqual(reading);
});

test("keeps the first zoomed origin across a delayed second jump and Escape", async ({
  page,
}) => {
  const api = await upload(page);
  await openReader(page, api);
  await page.getByRole("button", { name: "放大", exact: true }).click();
  await expect
    .poll(async () =>
      viewport(page).evaluate((el) => el.scrollWidth - el.clientWidth),
    )
    .toBeGreaterThan(50);
  await viewport(page).evaluate((el) => {
    const card = el
      .querySelector('[data-pdf-page="2"]')!
      .getBoundingClientRect();
    el.scrollTo(50, card.top - el.getBoundingClientRect().top + 112);
  });
  await expect.poll(async () => (await saved(page, api))?.page).toBe(2);
  const start = await scroll(page);
  expect(start[0]).toBe(50);
  await ask(page, "significant difference");
  const first = firstQuote(page);
  await first.click();
  await expect(exact(page, 3)).toBeInViewport();
  const gate = Promise.withResolvers<void>();
  await page.route("**/pdf?v=*", async (route) => {
    if (route.request().method() === "HEAD") await gate.promise;
    await route.continue().catch(() => {});
  });
  const pending = page.waitForRequest((r) => r.method() === "HEAD");
  await turns(page)
    .last()
    .locator('button[class*="citationRow"]')
    .last()
    .click();
  await pending;
  await page.keyboard.press("Escape");
  gate.resolve();
  await expect(back(page)).toHaveCount(0);
  await expect(first).toBeFocused();
  await page.waitForTimeout(300);
  expect(await scroll(page)).toEqual(start);
  expect((await saved(page, api)).page).toBe(2);
  console.log("Zoomed origin", { start, returned: await scroll(page) });
});

test("a narrow reader collapses the panel, falls back on a repeated sentence and restores focus", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await upload(page);
  await openReader(page, api);
  await ask(page, "Repeated observation");
  const cite = firstQuote(page);
  await expect(cite).toContainText("仅定位到页");
  await cite.click();
  await expect(page.getByLabel("笔记与 AI 助手")).toBeHidden();
  await expect(
    page.locator('[data-pdf-page="4"] [data-rect-pulse=page]'),
  ).toBeInViewport();
  await expect(exact(page, 4)).toHaveCount(0);
  await expect(back(page)).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("narrow.png") });
  await back(page).click();
  await expect(cite).toBeFocused();
  expect(await scroll(page)).toEqual([0, 0]);
});

test("stale and legacy turns and cached briefs never navigate a replaced PDF", async ({
  page,
}) => {
  const api = await upload(page);
  await page.request.post(api + "/brief", { data: { useLlm: false } });
  await page.request.post(api + "/qa", {
    data: { question: "significant", useLlm: false },
  });
  await openReader(page, api);
  await expect(firstQuote(page)).toBeVisible();
  await page.getByRole("tab", { name: "AI 摘要" }).click();
  await page.getByTitle("跳转到第 1 页", { exact: true }).first().click();
  await expect(page.getByText("仅定位到页", { exact: true })).toBeVisible();
  await back(page).click();
  await page.getByRole("tab", { name: "问论文" }).click();
  const priorVersion = (await history(page, api))[0].result.source.pdfSha256;
  const replacement = await page.request.post(api + "/download", {
    multipart: {
      replacePdf: replacementToken(await (await page.request.get(api)).json())!,
      file: file(
        buildFixturePdf(["An unrelated replacement.", "New content."]),
      ),
    },
  });
  expect(replacement.ok()).toBe(true);
  const stale = await page.request.post(api + "/qa", {
    data: {
      question: "old attachment",
      selectedPage: 1,
      selectedText: "sample",
      pdfSha256: priorVersion,
    },
  });
  expect(stale.status()).toBe(409);
  expect(await history(page, api)).toHaveLength(1);
  await firstQuote(page).click();
  await expect(page.getByText("附件已变更或不可用，请重新打开")).toBeVisible();
  expect(await scroll(page)).toEqual([0, 0]);
  await openReader(page, api);
  await expect(turns(page)).toContainText(["附件版本不符"]);
  await expect(firstQuote(page)).toHaveCount(0);
  await page.getByRole("tab", { name: "AI 摘要" }).click();
  await expect(page.getByText(/无当前版本的来源/)).toBeVisible();
  await expect(page.locator('button[title^="跳转到第"]')).toHaveCount(0);
  await page.route("**/qa", async (route) => {
    const records = await history(page, api);
    delete records[0].result.source;
    records[0].result.answer = "【已证实】Legacy [p.1]";
    await route.fulfill({ json: { turns: records } });
  });
  await openReader(page, api);
  await expect(turns(page)).toContainText(["Legacy"]);
  await expect(turns(page).getByText("[p.1]", { exact: true })).toBeDisabled();
  await expect(turns(page)).not.toContainText("已证实");
});

test("brief handoff binds steward summaries and clickable pages to the current PDF", async ({
  page,
  request,
}) => {
  const bytes = buildFixturePdf(
    Array.from({ length: 15 }, (_, index) =>
      index === 6
        ? "Method for the original survey."
        : "Original survey page " + (index + 1) + ".",
    ),
  );
  const api = await upload(page, bytes);
  const paper = await (await request.get(api)).json();
  const generate = async () => {
    const response = await request.post("/api/steward/chat", {
      data: { message: `生成《${paper.title}》的简报` },
    });
    expect(response.ok()).toBe(true);
    const turn = await response.json();
    expect(turn.toolCalls).toMatchObject([
      { toolName: "generate_paper_brief", toolResult: { ok: true } },
    ]);
    return turn.toolCalls[0].toolResult.data;
  };
  const brief = async () => {
    const response = await request.get(api + "/brief");
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const checkPage = async (number: number) => {
    await openReader(page, api);
    await page.getByRole("tab", { name: "AI 摘要" }).click();
    await expect(page.getByRole("button", { name: "重新生成" })).toBeVisible();
    await page
      .getByTitle(`跳转到第 ${number} 页`, { exact: true })
      .first()
      .click();
    await expect(
      page.locator(`[data-pdf-page="${number}"] [data-rect-pulse=page]`),
    ).toBeInViewport();
    await back(page).click();
  };
  const first = await generate();
  const cached = await brief();
  expect(cached).toMatchObject({
    parsedPagesCount: 15,
    generatedAt: expect.any(String),
    source: {
      paperId: paper.id,
      pdfSha256: paper.metadata.pdfSha256,
      pages: expect.arrayContaining([7, 15]),
    },
    briefMd: expect.stringContaining("[p.15]"),
  });
  expect(first).toMatchObject({
    cached: false,
    mode: "offline",
    briefMd: cached.briefMd,
    transferMd: cached.transferMd,
  });
  expect(await generate()).toEqual({ ...first, cached: true });
  expect(await brief()).toEqual(cached);
  await checkPage(7);

  const replacement = buildFixturePdf([
    "New document version.",
    "Later observations.",
  ]);
  const updated = await request.post(api + "/download", {
    multipart: { replacePdf: replacementToken(paper)!, file: file(replacement) },
  });
  expect(updated.ok()).toBe(true);
  const changed = (await updated.json()).paper;
  expect(changed.id).toBe(paper.id);
  expect(changed.metadata.pdfSha256).not.toEqual(cached.source.pdfSha256);
  await openReader(page, api);
  await page.getByRole("tab", { name: "AI 摘要" }).click();
  await expect(page.getByText(/无当前版本的来源/)).toBeVisible();
  await expect(page.locator('button[title^="跳转到第"]')).toHaveCount(0);

  const fresh = await generate();
  const next = await brief();
  expect(next).toMatchObject({
    parsedPagesCount: 2,
    source: {
      paperId: paper.id,
      pdfSha256: changed.metadata.pdfSha256,
      pages: [1, 2],
    },
    briefMd: expect.stringContaining("New document version."),
  });
  expect(Date.parse(next.generatedAt)).toBeGreaterThan(
    Date.parse(cached.generatedAt),
  );
  expect(next.briefMd + next.transferMd).not.toMatch(
    /original survey|\[p\.(?![12]\])/i,
  );
  expect(fresh).toMatchObject({
    cached: false,
    mode: "offline",
    briefMd: next.briefMd,
    transferMd: next.transferMd,
  });
  await checkPage(2);
});

test("a late history response preserves the new answer and its source links", async ({
  page,
}) => {
  const api = await upload(page);
  await page.request.post(api + "/qa", {
    data: { question: "older", useLlm: false },
  });
  const earlier = await history(page, api);
  const gate = Promise.withResolvers<void>();
  await page.route("**/qa", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await gate.promise;
    await route.fulfill({ json: { turns: earlier } });
  });
  await openReader(page, api);
  await ask(page, "significant");
  await expect(turns(page)).toHaveCount(1);
  gate.resolve();
  await expect(turns(page)).toHaveCount(2);
  await expect(turns(page).first()).toContainText("older");
  await firstQuote(page).click();
  await expect(exact(page, 3)).toBeInViewport();
});

test("retry sends the complete selected passage even when its preview is shortened", async ({
  page,
}) => {
  const long =
    "A controlled sample remained stable. ".repeat(9) + "Final observation.";
  const api = await upload(page, buildFixturePdf([long, "Further notes."]));
  await openReader(page, api);
  const requests: string[] = [];
  await page.route("**" + api + "/qa", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    requests.push(route.request().postDataJSON().selectedText);
    if (requests.length === 1)
      return route.fulfill({
        status: 503,
        json: { message: "Temporarily unavailable" },
      });
    return route.continue();
  });
  const layer = page
    .locator('[data-pdf-page="1"] [class*="textLayer"]')
    .first();
  await expect(layer).toContainText(/Final\s*observation\./);
  const selected = await layer.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const text = selection.toString().trim();
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return text;
  });
  expect(selected.length).toBeGreaterThan(300);
  await waitForSelectionToolbar(page);
  await page.locator("[data-selection-ask-ai]").click();
  const retry = page
    .locator("[data-qa-status=error]")
    .getByRole("button", { name: "重试" });
  await expect(retry).toBeVisible();
  expect(await history(page, api)).toEqual([]);
  await retry.click();
  await expect(turns(page)).toHaveCount(1);
  expect(requests).toEqual([selected, selected]);
  expect(await history(page, api)).toMatchObject([
    { selectedPage: 1, selectedText: selected },
  ]);
});

test("controlled provider checks JSON, selection SSE, failed streams and in-flight replacement", async ({
  page,
  request,
}) => {
  test.skip(
    !fixtureProvider,
    "Run separately with the local test provider enabled.",
  );
  const release = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  const calls: {
    model: string;
    question: string;
    selected_passage: { page: number; text: string } | null;
  }[] = [];
  const upstream = createServer(async (req, res) => {
    const data: Buffer[] = [];
    for await (const chunk of req) data.push(chunk);
    const body = JSON.parse(Buffer.concat(data).toString());
    const prompt = JSON.parse(body.messages.at(-1).content);
    calls.push({ model: body.model, ...prompt });
    const answer = JSON.stringify({
      answer: "【已证实】差异显著 [p.3]。另见 [p.42]。",
      citations: [
        { page: 2, quote: original },
        { page: 42, quote: original },
        { page: 3, quote: "The difference was significant." },
        { page: 2, quote: "effective at -12% relative change." },
        { page: 2, quote: "12% relative change." },
        { page: 3, quote: original },
        { page: 3, quote: original },
        { page: 2, quote: comparison },
      ],
    });
    if (!body.stream) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (content: string) =>
      res.write(
        "data: " +
          JSON.stringify({ choices: [{ delta: { content } }] }) +
          "\n\n",
      );
    send(answer.slice(0, 17));
    if (prompt.question === "stop") {
      res.on("close", () => aborted.resolve());
      return;
    }
    if (prompt.question === "incomplete") return res.end();
    if (prompt.question === "replace") await release.promise;
    if (prompt.question !== "broken JSON") send(answer.slice(17));
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((ready) => upstream.listen(0, "127.0.0.1", ready));
  try {
    const { port } = upstream.address() as AddressInfo;
    const config = await request.put("/api/models", {
      data: {
        allowPlaintextDev: true,
        providerUpdate: {
          id: "deepseek",
          apiKey: randomUUID(),
          baseUrl: `http://127.0.0.1:${port}/v1`,
        },
        activeReaderProvider: "deepseek",
        activeReaderModel: "deepseek-chat",
      },
    });
    expect(config.ok()).toBe(true);
    // A previous run may already have persisted a deep route. Setting the
    // provider's legacy reader preference alone does not replace that route.
    const chat = { channel: "deepseek_api", model: "deepseek-chat" };
    const routing = await request.put("/api/models/routing", {
      data: { version: 2, unified: false, fast: chat, deep: chat },
    });
    expect(routing.ok()).toBe(true);
    expect(await routing.json()).toMatchObject({ ready: true, fast: chat, deep: chat });
    const api = await upload(page);
    const json = await request.post(api + "/qa", {
      data: { question: "comparison" },
    });
    const result = await json.json();
    expect(result).toMatchObject({
      mode: "llm",
      omittedCitations: 6,
      citations: [
        {
          page: 3,
          quote: original,
          context: { after: expect.stringContaining("independent groups") },
        },
        { page: 2, quote: comparison },
      ],
    });
    await openReader(page, api);
    await expect(turns(page)).toHaveCount(1);
    expect(calls[0].model).toBe("deepseek-chat");
    const switcher = page.locator("[data-reader-model-btn]");
    await switcher.click();
    await page
      .getByRole("menuitemradio", { name: "DeepSeek V4 Pro", exact: true })
      .click();
    await expect(switcher).toHaveText("DeepSeek V4 Pro");
    await expect.poll(async () => (await request.get("/api/models/routing")).json())
      .toMatchObject({
        fast: chat,
        deep: { ...chat, model: "deepseek-v4-pro" },
      });
    const span = page
      .locator('[data-pdf-page="1"] [class*="textLayer"] span')
      .first();
    await span.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await waitForSelectionToolbar(page);
    await page.locator("[data-selection-ask-ai]").click();
    await expect(turns(page)).toHaveCount(2);
    expect(calls[1]).toMatchObject({
      model: "deepseek-v4-pro",
      selected_passage: {
        page: 1,
        text: expect.stringContaining("reference sample"),
      },
    });
    const card = turns(page).last();
    await expect(card).toContainText("差异显著");
    await expect(card).not.toContainText("已证实");
    await expect(card).toContainText("回答是否符合原文需另行判断");
    await expect(card.getByText("[p.42]", { exact: true })).toBeDisabled();
    await expect(firstQuote(page)).toContainText(original);
    const context = card.locator("details");
    await expect(context).toHaveCount(2);
    await context.first().getByText("查看上下文").click();
    await expect(context.first()).toContainText("independent groups");
    const selectionLink = card.getByRole("button", { name: /选区 · 第 1 页/ });
    await selectionLink.click();
    await expect(exact(page, 1)).toBeInViewport();
    await card.getByRole("button", { name: "[p.3 ↗]" }).click();
    await expect(exact(page, 3)).toBeInViewport();
    await back(page).click();
    await expect(selectionLink).toBeFocused();
    expect((await history(page, api))[1].result.citations).toEqual(
      result.citations,
    );
    await ask(page, "stop");
    await expect(page.locator("[data-qa-status=streaming]")).toBeVisible();
    await page.getByRole("button", { name: "停止生成" }).click();
    await expect(page.locator("[data-qa-status=stopped]")).toBeVisible();
    await aborted.promise;
    for (const q of ["incomplete", "broken JSON", "replace"]) {
      await ask(page, q);
      if (q === "replace") {
        await expect(page.locator("[data-qa-status=streaming]")).toBeVisible();
        const changed = await request.post(api + "/download", {
          multipart: {
            replacePdf: replacementToken(await (await request.get(api)).json())!,
            file: file(
              buildFixturePdf(["Replacement content.", "Further text."]),
            ),
          },
        });
        expect(changed.ok()).toBe(true);
        release.resolve();
      }
      await expect(
        page.locator("[data-qa-status=error]").filter({ hasText: q }),
      ).toBeVisible();
      expect(await history(page, api)).toHaveLength(2);
    }
    await openReader(page, api);
    await expect(turns(page)).toHaveCount(2);
    await expect(firstQuote(page)).toHaveCount(0);
  } finally {
    release.resolve();
    upstream.closeAllConnections();
    upstream.close();
  }
});
