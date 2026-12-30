import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { waitForSelectionToolbar } from "./reader-selection";

const file = (buffer: Buffer) => ({
  name: "sample.pdf",
  mimeType: "application/pdf",
  buffer,
});
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const entries = (page: Page) => page.locator("[data-desk-id]");
const pageNumber = (page: Page) => page.getByLabel("当前页码");
const show = (page: Page) => button(page, "手边").click();
const publicSources =
  process.env.FOLIO_READER_TEST_PDF && process.env.FOLIO_SECOND_TEST_PDF;
const urls = [
  process.env.FOLIO_READER_TEST_PDF,
  process.env.FOLIO_SECOND_TEST_PDF,
];
const papers = [
  {
    title: "Attention Is All You Need",
    id: "1706.03762",
    hit: "This section describes the training",
    page: 7,
  },
  {
    title:
      "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding",
    id: "1810.04805",
    hit: "We demonstrate the importance",
    page: 2,
  },
];
const samplePdf = (i: number) => {
  if (publicSources) return readFileSync(urls[i]!);
  const paper = papers[i];
  // The fixture wraps at 62 characters. Preserve a line of context before the selection.
  return buildFixturePdf(
    Array.from({ length: 9 }, (_, n) =>
      n + 1 === paper.page
        ? "All measurements were recorded relative to a common reference. " +
          paper.hit +
          " in the study."
        : "Repeated measurements " + (n + 1),
    ),
  );
};
const jump = async (page: Page, n: number) => {
  await expect(page.locator('[data-pdf-page="1"]')).toBeAttached();
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/position") &&
      r.request().method() === "PUT" &&
      JSON.parse(r.request().postData()!).page === n,
  );
  await pageNumber(page).fill(String(n));
  await pageNumber(page).press("Enter");
  expect((await saved).ok()).toBeTruthy();
  await expect(pageNumber(page)).toHaveValue(String(n));
};
async function selectLine(
  page: Page,
  n: number,
  line: string,
  limit = Infinity,
) {
  const span = page
    .locator(`[data-pdf-page="${n}"] [class*="textLayer"] span`)
    .filter({ hasText: line })
    .first();
  await span.scrollIntoViewIfNeeded();
  const bounds = (await span.boundingBox())!;
  await page.mouse.move(bounds.x + 1, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    bounds.x + Math.min(limit, bounds.width - 1),
    bounds.y + bounds.height / 2,
    { steps: 16 },
  );
  await page.mouse.up();
  const quote = (await page.evaluate(() =>
    window.getSelection()?.toString(),
  ))!.trim();
  expect(quote).toContain(line);
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/api/desk") && r.request().method() === "PATCH",
  );
  const add = page.locator("[data-selection-popover]").getByLabel("放到手边");
  await expect(add).toBeInViewport({ ratio: 1 });
  await waitForSelectionToolbar(page);
  if (page.viewportSize()!.width <= 390) await add.tap();
  else await add.click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBeTruthy();
  return quote;
}
test("resume a saved view, read excerpts in sequence and show only their sources", async ({
  page,
  request,
}, info) => {
  test.setTimeout(100000);
  const session = (await request.head("/api/collections")).headers()[
    "x-library-session"
  ];
  const headers = { "X-Library-Session": session };
  const desk = async () =>
    await (await request.get("/api/desk", { headers })).json();
  const ids: string[] = [],
    quotes: string[] = [],
    traffic: string[] = [];
  await page.setViewportSize({ width: 1440, height: 900 });
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (
      (url.protocol.startsWith("http") && url.hostname !== "127.0.0.1") ||
      url.searchParams.get("q") ||
      (r.method() === "POST" &&
        /\/(qa|chat|generate|translate|brief)$/.test(url.pathname))
    )
      traffic.push(url.pathname);
  });
  for (const [i, p] of papers.entries()) {
    const bytes = samplePdf(i);
    const res = await request.post("/api/papers/import", {
      multipart: { title: p.title, arxivId: p.id, file: file(bytes) },
    });
    expect(res.status()).toBe(201);
    ids.push((await res.json()).paper.id);
  }
  const bad = await request.post("/api/papers/import", {
    multipart: { file: file(Buffer.from("%PDF-1.7\nbroken\n%%EOF")) },
  });
  expect(bad.status()).toBe(400);
  const view = await request.post("/api/library-views", {
    headers,
    data: {
      name: "回读",
      criteria: {
        collectionFilter: "",
        statusFilter: "unread",
        directionFilter: "",
        importanceFilter: "all",
        yearFilter: "all",
        pdfFilter: "all",
        sortField: "saved",
        sortDir: "desc",
        query: "",
      },
    },
  });
  const url = "/library?view=" + (await view.json()).id;
  const padding: string[] = [];
  for (let i = 0; i < 16; i++) {
    const extra = await request.post("/api/papers/import", {
      data: {
        title: "Sample document " + i,
        externalUrl: "https://example.org/sample/" + i,
        lookupRemote: false,
      },
    });
    padding.push((await extra.json()).paper.id);
  }
  await page.goto(url);
  const row = page.locator(`[data-library-row="${ids[0]}"]`);
  await row.scrollIntoViewIfNeeded();
  await row.getByLabel("放到手边").click();
  await expect.poll(async () => (await desk()).items.length).toBe(1);
  await row.getByLabel("放到手边").click();
  await expect(page.getByText("已在手边", { exact: true })).toBeVisible();
  const snap = async (name: string) =>
    page.screenshot({ path: info.outputPath(name + ".png") });
  for (const [i, p] of papers.entries()) {
    if (i) await button(page, "卡片视图").click();
    const record = page.locator(
      `[data-library-${i ? "card" : "row"}="${ids[i]}"]`,
    );
    await record.scrollIntoViewIfNeeded();
    const y = (await record.boundingBox())!.y;
    await record.getByText("精读", { exact: true }).click();
    await expect(page.locator('[data-pdf-page="1"] canvas')).toBeVisible();
    if (!i) {
      await page.getByRole("tab", { name: "AI 精读助手" }).click();
      await page.getByRole("tab", { name: "问论文" }).click();
      await button(page, "放大").click();
    }
    await jump(page, p.page);
    const zoom = await page.getByLabel("当前缩放比例").innerText();
    await page.reload();
    await expect(pageNumber(page)).toHaveValue(String(p.page));
    await expect(page.getByLabel("当前缩放比例")).toHaveText(zoom);
    if (!i)
      await expect(page.getByRole("tab", { name: "问论文" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    quotes.push(await selectLine(page, p.page, p.hit));
    if (!i) {
      await button(page, "openFOLIO 助手").click();
      await expect(
        page.locator("p[title]").filter({ hasText: p.title }),
      ).toBeVisible();
      await page.getByTitle("返回我的文献").click();
    } else {
      await page.route(
        "**/api/directions",
        async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 250));
          await route.continue();
        },
        { times: 1 },
      );
      await page.goBack();
    }
    await expect(page).toHaveURL(url);
    await expect
      .poll(async () => Math.abs((await record.boundingBox())!.y - y))
      .toBeLessThan(2);
    console.log("Returned", i, p.page, y, (await record.boundingBox())!.y);
  }
  await page.locator("a").filter({ hasText: "继续阅读" }).first().click();
  await expect(pageNumber(page)).toHaveValue("2");
  const sentinel = "DESK_PRIVATE_NOTE";
  await page.getByLabel("论文笔记", { exact: true }).fill(sentinel);
  await expect(page.getByLabel("论文笔记", { exact: true })).toHaveValue(
    sentinel,
  );
  await show(page);
  await button(page, "放到手边 · 第 2 页").click();
  const items = entries(page);
  await expect(items).toHaveCount(4);
  const prior = await desk();
  await items.nth(1).getByText("展开上下文").click();
  await expect(items.nth(1).locator("blockquote span").first()).not.toBeEmpty();
  await snap("flow");
  for (const [pass, i] of [0, 1, 0, 1].entries()) {
    const item = items.nth(i + 1);
    const jump = item.getByText("回到原文");
    await jump.scrollIntoViewIfNeeded();
    const y = (await jump.boundingBox())!.y;
    await jump.click();
    await expect(button(page, "返回连读")).toBeFocused();
    await expect(
      page
        .locator(
          `[data-source-page="${papers[i].page}"][data-ready=ready] [data-source-hit]`,
        )
        .first(),
    ).toBeInViewport();
    if (i === 0) await snap("source");
    if (pass < 2) await button(page, "返回连读").click();
    else await page.keyboard.press("Escape");
    await expect(item).toHaveAttribute("aria-current", "true");
    await expect(jump).toBeFocused();
    expect(Math.abs((await jump.boundingBox())!.y - y)).toBeLessThan(1);
    await page.keyboard.press("Shift+Tab");
    await expect(item.getByRole("button", { name: /上下文/ })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(jump).toBeFocused();
  }
  const focused = await items.nth(2).getAttribute("data-desk-id");
  await items.first().getByLabel("移除").click();
  await expect(items).toHaveCount(3);
  await expect(items.nth(1)).toHaveAttribute("aria-current", "true");
  await button(page, "撤销移除").click();
  await expect(items).toHaveCount(4);
  await items.nth(2).getByLabel("上移").click();
  await expect(items.nth(1)).toHaveAttribute("data-desk-id", focused!);
  await items.first().getByLabel("移除").click();
  await expect(items).toHaveCount(3);
  await page.reload();
  await show(page);
  await expect(items.first()).toHaveAttribute("aria-current", "true");
  await expect(items.first()).toHaveAttribute("data-desk-id", focused!);
  const unexpected: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      page.url().endsWith("/present") &&
      path.startsWith("/api/") &&
      !path.endsWith("/pdf") &&
      request.method() !== "HEAD" &&
      !(path === "/api/desk" && request.headers()["x-folio-audience"])
    )
      unexpected.push(path);
  });
  await page.addInitScript(() => {
    if (location.pathname !== "/present") return;
    const watch = () => {
      if (!document.body || document.body.dataset.leaked) return;
      if (
        document.querySelector("aside,textarea,[role=alert],[data-desk-id]") ||
        /DESK_PRIVATE|论文笔记|手边|管家/.test(document.body.innerText)
      )
        document.body.dataset.leaked = "true";
    };
    new MutationObserver(watch).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    const frame = () => {
      watch();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const origin = page.url();
  await button(page, "演示").click();
  await expect(page).toHaveURL("/present");
  const stage = page.getByRole("dialog", { name: "演示" });
  for (let i = 0; i < 3; i++) {
    if (i) await button(page, "下一份").click();
    if (i < 2)
      await expect(stage.locator("blockquote")).toHaveText(quotes[1 - i]);
    else
      await expect(stage.locator("[data-source-page='2']")).toHaveAttribute(
        "data-ready",
        "ready",
      );
    expect(await page.locator("body").innerText()).not.toMatch(
      /DESK_PRIVATE|手边|连读|笔记|助手|设置|移除|上下文/,
    );
    await snap("stage-" + i);
  }
  await expect(page.locator("body")).not.toHaveAttribute("data-leaked");
  await page.reload();
  const resume = button(page, "继续演示");
  await expect(resume).toBeVisible();
  await expect(stage.locator("article")).toHaveCount(0);
  await expect(page.locator("body")).not.toHaveAttribute("data-leaked");
  await resume.click();
  await expect(stage.locator("[data-source-page='2']")).toHaveAttribute(
    "data-ready",
    "ready",
  );
  await page.context().setOffline(true);
  await expect(resume).toBeVisible();
  await page.context().setOffline(false);
  await expect(resume).toBeVisible();
  await resume.click();
  await expect(stage.locator("article")).toBeVisible();
  await page.goBack();
  await expect(resume).toBeVisible();
  await expect(page).toHaveURL("/present");
  await page.keyboard.press("Tab");
  await expect(button(page, "退出演示")).toBeFocused();
  await expect(page.locator("body")).not.toHaveAttribute("data-leaked");
  expect(unexpected).toEqual([]);
  await button(page, "退出演示").click();
  await expect(page).toHaveURL(origin);
  // The restored view must be the list and give focus back to its play button.
  await expect(button(page, "清单")).toHaveAttribute("aria-pressed", "true");
  await expect(button(page, "演示")).toBeFocused();
  await expect(items.first()).toHaveAttribute("aria-current", "true");
  expect((await desk()).recent).toEqual(prior.recent);
  expect(traffic).toEqual([]);
  const local = await page.evaluate(() => JSON.stringify(localStorage));
  expect(local).not.toContain(sentinel);
  expect(local).not.toContain(quotes[0]);
  // Another window removes this reference while its source is open.
  await items.first().getByText("回到原文").click();
  await expect(button(page, "返回连读")).toBeFocused();
  const external = async (action: "remove" | "undo") => {
    const response = await request.patch("/api/desk", {
      headers,
      data: {
        revision: (await desk()).revision,
        change: { action, id: focused },
      },
    });
    expect(response.ok()).toBeTruthy();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("folio:papers-changed")),
    );
  };
  await external("remove");
  await expect(items).toHaveCount(2);
  await expect(items.first().locator("h3")).toBeFocused();
  await button(page, "收起手边").focus();
  await external("undo");
  await expect(items).toHaveCount(3);
  await expect(button(page, "收起手边")).toBeFocused();
  await button(page, "收起手边").click();
  for (const id of padding) await request.delete("/api/papers/" + id);
  await page.getByTitle("返回我的文献").click();
  await button(page, "列表视图").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(row.getByText("精读", { exact: true })).toBeInViewport();
  await expect(row.locator("[data-col=pdf]")).toBeInViewport();
  await expect(row.getByLabel("论文操作")).toBeInViewport();
  await snap("phone");

  if (publicSources) {
    // PDF kerning splits “Overall” and “every” in old builtin text. The
    // first drag also spans a ligature. Keep both real, unshortened drags.
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.goto("/reader/" + ids[1]);
    await expect(pageNumber(page)).toHaveValue("2");
    await jump(page, 3);
    for (const [line, word] of [
      ["Overall pre-training", "fine-tuning"],
      ["symbol added in front", "every input"],
    ]) {
      const quote = await selectLine(page, 3, line, 320);
      expect(quote).toContain(word);
      await show(page);
      const excerpt = entries(page).filter({ hasText: quote });
      await excerpt.getByText("展开上下文").click();
      await expect(excerpt.locator("blockquote span").first()).not.toBeEmpty();
      await excerpt.getByText("回到原文").click();
      await expect(
        page.locator('[data-source-page="3"] [data-source-hit]').first(),
      ).toBeInViewport();
      await button(page, "返回连读").click();
      await button(page, "收起手边").click();
    }
  }
});

test("the active attachment survives a DOI collision and explicit replacement invalidates the excerpt", async ({
  page,
  request,
}) => {
  const headers = {
    "X-Library-Session": (await request.head("/api/collections")).headers()[
      "x-library-session"
    ],
  };
  const doi = "10.5555/desk-sample",
    title = "Independent observations";
  const created = await request.post("/api/papers", {
    data: {
      title,
      doi,
      authors: [],
      uniqueKey: "doi:" + doi,
      externalUrl: "https://example.org/desk",
      metadata: {
        crossref: {
          DOI: doi,
          "updated-by": [
            {
              DOI: "10.5555/notice",
              type: "retraction",
              source: "publisher",
              updated: { "date-parts": [[2025, 4, 5]] },
            },
          ],
        },
      },
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const id = (await created.json()).id;
  const path = "/api/papers/" + id;
  const line = "Only the original has this passage.";
  const source = buildFixturePdf(["Observations.", line], doi);
  const replacement = buildFixturePdf(["Revised observations."], doi);
  const upload = await request.post(path + "/download", {
    multipart: { file: file(source) },
  });
  expect(upload.ok()).toBeTruthy();
  const digest = (await upload.json()).paper.metadata.pdfSha256;
  await page.goto("/library");
  await button(page, "添加论文").first().click();
  const uploadDialog = page.getByRole("dialog", { name: "添加论文" });
  await uploadDialog.getByRole("button", { name: "上传本地 PDF" }).click();
  await uploadDialog
    .getByLabel("选择本地 PDF 文件")
    .setInputFiles(file(replacement));
  await uploadDialog.getByText("补充信息（一般不用填）").click();
  await uploadDialog.getByLabel("DOI", { exact: true }).fill(doi);
  const collision = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/papers/import") && r.request().method() === "POST",
  );
  await uploadDialog.getByRole("button", { name: "先保存" }).click();
  expect((await collision).status()).toBe(409);
  expect((await (await request.get(path)).json()).metadata.pdfSha256).toBe(
    digest,
  );
  await page.reload();
  const row = page.locator(`[data-library-row="${id}"]`);
  await row.getByLabel("论文操作").selectOption("review");
  const dialog = page.getByRole("dialog", { name: "版本与修订" });
  const heading = dialog.getByRole("region", { name: "题名" });
  await heading.getByRole("button", { name: "修订" }).click();
  await heading.getByRole("textbox").fill("Revised title");
  await heading.getByRole("button", { name: "保存" }).click();
  await expect(heading.getByText("Revised title")).toBeVisible();
  await dialog.getByRole("button", { name: "关闭" }).click();
  await row.getByLabel("放到手边").click();
  await expect(page.getByText("已放到手边", { exact: true })).toBeVisible();
  await show(page);
  await entries(page)
    .filter({ hasText: "Revised title" })
    .getByText("精读")
    .click();
  await expect(page.locator('[data-pdf-page="1"] canvas')).toBeVisible();
  await jump(page, 2);
  await selectLine(page, 2, line);
  await show(page);
  await entries(page).filter({ hasText: line }).getByText("回到原文").click();
  await expect(page.locator("[data-source-hit]").first()).toBeInViewport();
  const conflict = await request.post("/api/papers/import", {
    multipart: { doi, title, file: file(replacement) },
  });
  expect(conflict.status()).toBe(409);
  expect((await (await request.get(path)).json()).metadata.pdfSha256).toBe(
    digest,
  );
  await button(page, "返回连读").click();
  await expect(entries(page).filter({ hasText: line })).toHaveCount(1);
  await button(page, "收起手边").click();
  const picker = page.waitForEvent("filechooser");
  await page.getByLabel("工具栏上传 PDF").evaluate((input: HTMLInputElement) => input.click());
  await (await picker).setFiles(file(replacement));
  await page.getByRole("dialog", { name: "替换 PDF" }).getByRole("button", { name: "替换 PDF" }).click();
  await expect(pageNumber(page)).toHaveValue("1");
  await expect(
    page.getByRole("heading", { name: "Revised title" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "撤稿 · 需复核" }),
  ).toBeVisible();
  const after = await (await request.get("/api/desk", { headers })).json();
  expect(after.recent).toMatchObject({ paperId: id, changed: true });
  expect(
    after.items.find((item: { paperId: string }) => item.paperId === id),
  ).toMatchObject({ status: "撤稿 · 需复核", title: "Revised title" });
  expect(JSON.stringify(after)).not.toContain(line);
  expect(
    (await request.get(path + "/pdf?v=" + digest, { headers })).status(),
  ).toBe(404);
  await show(page);
  await expect(page.getByText("原 PDF 已更换，原位置不再可用")).toBeVisible();
  await button(page, "演示").click();
  await expect(page.getByRole("dialog")).not.toContainText(
    /Only the original|修订|上下文|助手/,
  );
  await button(page, "退出演示").click();
  await button(page, "收起手边").click();
  await page.getByTitle("返回我的文献").click();
  await expect(page.getByRole("dialog", { name: "手边" })).toBeVisible();
  await request.delete(path);
  expect(
    JSON.stringify(await (await request.get("/api/desk", { headers })).json()),
  ).not.toContain("Revised title");
});

test.describe("phone", () => {
  test.use({
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  test("review in either layout, undo without obscuring actions and return to the selected source", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(50000);
    const ids: string[] = [];
    for (const [i, p] of papers.entries()) {
      const res = await request.post("/api/radar", {
        data: {
          uniqueKey: "title:sample-" + p.id,
          title: p.title,
          authors: [],
          arxivId: p.id,
          externalUrl: "https://arxiv.org/abs/" + p.id,
          aiScore: 99 - i,
        },
      });
      expect(res.status()).toBe(201);
      ids.push((await res.json()).id);
    }
    const initial = (await (await request.get("/api/papers")).json()).length;
    const snap = async (name: string) =>
      page.screenshot({ path: info.outputPath(name + ".png") });
    const active = page.locator("[data-active-slide=true]");
    await page.goto("/triage");
    const more = active.locator("[data-compact-more-actions]");
    await more.tap();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await active.getByLabel("放到手边").tap();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("已放到手边", { exact: true })).toBeVisible();
    await active.getByLabel("不感兴趣").tap();
    const undo = button(page, "撤销");
    await expect(undo).toBeInViewport();
    await more.tap();
    await expect(active.getByLabel("问这篇")).toBeInViewport();
    await expect(undo).toBeInViewport();
    expect(await undo.evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    })).toBe(true);
    const hidden = await active.getByLabel("问这篇").evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return !el.contains(
        document.elementFromPoint(left + width / 2, top + height / 2),
      );
    });
    expect(hidden).toBe(false);
    await snap("undo");
    await more.tap();
    await undo.tap();
    await button(page, "列表").tap();
    await page.locator(`[data-queue-id="${ids[1]}"]`).tap();
    await expect(button(page, "问这篇")).toBeVisible();
    await button(page, "放到手边").tap();
    expect((await (await request.get("/api/papers")).json()).length).toBe(
      initial,
    );
    await expect(page.getByText("已撤销", { exact: true })).toBeHidden();
    await expect(page.getByText("已放到手边", { exact: true })).toBeHidden();
    await snap("list");
    for (const [i, id] of ids.entries()) {
      const triaged = await request.post("/api/radar/" + id + "/triage", {
        data: { action: "save" },
      });
      expect(triaged.ok()).toBe(true);
      const path = "/api/papers/" + (await triaged.json()).paper.id;
      const bytes = samplePdf(i);
      expect(
        (
          await request.post(path + "/download", {
            multipart: { file: file(bytes) },
          })
        ).ok(),
      ).toBe(true);
    }
    await page.reload();
    const savedFeed = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/radar" && url.searchParams.get("status") === "saved";
    });
    await button(page, "已收藏").tap();
    await button(page, "列表").tap();
    expect((await savedFeed).ok()).toBe(true);
    await page.locator(`[data-queue-id="${ids[0]}"]`).tap();
    await button(page, "打开阅读器").tap();
    await jump(page, 7);
    await page.reload();
    await expect(pageNumber(page)).toHaveValue("7");
    await page.goBack();
    await expect(page).toHaveURL("/triage?" + new URLSearchParams({
      source: "radar", item: ids[0], view: "overview", slide: "0",
    }));
    await expect(button(page, "列表")).toHaveAttribute("aria-pressed", "true");
    await expect(button(page, "已收藏")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      page.getByRole("heading", { name: papers[0].title }),
    ).toBeVisible();
    await button(page, "刷流").tap();
    await active.getByLabel("打开阅读器").tap();
    await expect(pageNumber(page)).toBeVisible();
    await page.locator('a[href="/triage"]').first().tap();
    await expect(button(page, "刷流")).toHaveAttribute("aria-pressed", "true");
    await expect(button(page, "已收藏")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await button(page, "手边").tap();
    await button(page, "演示").tap();
    await button(page, "下一份").tap();
    await snap("audience");
    await page.reload();
    await expect(button(page, "继续演示")).toBeVisible();
    await expect(page.locator("article,textarea")).toHaveCount(0);
    await button(page, "退出演示").tap();
    await expect(button(page, "清单")).toHaveAttribute("aria-pressed", "true");
    await expect(button(page, "演示")).toBeFocused();
    await button(page, "收起手边").tap();
    await page.goto("/library");
    const row = page
      .locator("[data-library-row]")
      .filter({ hasText: papers[0].title })
      .first();
    await row.getByText("精读", { exact: true }).tap();
    await expect(pageNumber(page)).toHaveValue("7");
    await snap("reader");
    await selectLine(page, 7, papers[0].hit);
    await button(page, "手边").tap();
    await expect(
      entries(page).filter({ hasText: papers[0].hit }).last(),
    ).toBeVisible();
  });
});

test("a direct visit cannot project a saved queue and long references keep a one-line number", async ({
  page,
  request,
}) => {
  await page.goto("/present");
  await expect(page.getByText("演示已结束")).toBeVisible();
  await expect(page.locator("aside,article,textarea")).toHaveCount(0);
  await button(page, "退出演示").click();
  await expect(page).toHaveURL("/triage");
  const headers = {
    "X-Library-Session": (await request.head("/api/collections")).headers()[
      "x-library-session"
    ],
  };
  const row = await request.post("/api/papers/import", {
    data: {
      title: "Long title " + "Extended reading example ".repeat(17),
      doi: "10.5555/" + "ref".repeat(45),
      externalUrl: "https://example.org/reference",
    },
  });
  expect(row.status()).toBe(201);
  const paperId = (await row.json()).paper.id;
  const { revision } = await (
    await request.get("/api/desk", { headers })
  ).json();
  const add = await request.patch("/api/desk", {
    headers,
    data: { revision, change: { action: "add", source: { paperId } } },
  });
  expect(add.ok()).toBeTruthy();
  await page.goto("/library");
  await show(page);
  const entry = entries(page).filter({ hasText: "Long title" });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await entry.scrollIntoViewIfNeeded();
    const lines = await entry.locator("b").evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length;
    });
    expect(lines).toBe(1);
  }
  await button(page, "演示").click();
  await expect(page.locator("dialog article")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button(page, "继续演示")).toBeVisible();
  await button(page, "退出演示").click();
  await expect(page).toHaveURL("/library");
  await expect(button(page, "清单")).toHaveAttribute("aria-pressed", "true");
  await expect(button(page, "演示")).toBeFocused();
  await request.delete("/api/papers/" + paperId);
});
