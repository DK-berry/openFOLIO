import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";

test("an inbox upload cannot silently replace an existing DOI attachment", async ({
  page,
  request,
}) => {
  const doi = "10.5555/" + randomUUID();
  const title = "Shared DOI " + randomUUID();
  const imported = await request.post("/api/papers/import", {
    multipart: {
      title,
      doi,
      file: {
        name: "saved.pdf",
        mimeType: "application/pdf",
        buffer: buildFixturePdf(["Original source", "Original measurements"]),
      },
    },
  });
  expect(imported.status()).toBe(201);
  const { paper } = await imported.json();
  const response = await request.post("/api/radar", {
    data: { title, doi, uniqueKey: "doi:" + doi, authors: [], externalUrl: "https://doi.org/" + doi, aiScore: 100 },
  });
  const { id } = await response.json();
  const releaseLibrary = Promise.withResolvers<void>();
  try {
    await page.goto("/triage");
    const slide = page.locator('[data-active-slide="true"]');
    await expect(slide).toContainText(title);
    // A known attachment opens directly. The upload race only exists
    // while the radar card is visible ahead of the library lookup.
    await expect(slide.getByRole("button", { name: "打开阅读器", exact: true })).toBeVisible();
    await expect(slide.getByRole("button", { name: "上传 PDF 并阅读" })).toHaveCount(0);
    await page.route("**/api/papers", async (route) => {
      await releaseLibrary.promise;
      await route.continue();
    });
    await page.reload();
    await expect(slide).toContainText(title);
    const chooser = page.waitForEvent("filechooser");
    await slide.getByRole("button", { name: "上传 PDF 并阅读" }).click();
    releaseLibrary.resolve();
    await expect(slide.getByRole("button", { name: "打开阅读器", exact: true })).toBeVisible();
    await (await chooser).setFiles({
      name: "different.pdf",
      mimeType: "application/pdf",
      buffer: buildFixturePdf(["Different version", "Other data"]),
    });
    await expect(page).toHaveURL(new RegExp("/reader/" + paper.id + "$"));
    const current = await (await request.get("/api/papers/" + paper.id)).json();
    expect(current.metadata.pdfSha256).toBe(paper.metadata.pdfSha256);
    await expect(page.locator('[data-pdf-page="1"]')).toContainText("Original source");
  } finally {
    releaseLibrary.resolve();
    await request.delete("/api/papers/" + paper.id);
    await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
  }
});

test("a rejected inbox upload can be retried on the saved paper without a second save", async ({
  page,
  request,
}) => {
  const title = "Retry attachment " + randomUUID();
  const response = await request.post("/api/radar", {
    data: {
      title,
      uniqueKey: "title:" + randomUUID(),
      authors: [],
      externalUrl: "https://example.org/paper",
      aiScore: 100,
    },
  });
  expect(response.status()).toBe(201);
  const { id } = await response.json();
  const triage = "/api/radar/" + id + "/triage";
  let paperId: string | undefined;
  try {
    await page.goto("/triage");
    const slide = page.locator('[data-active-slide="true"]');
    await expect(slide).toContainText(title);
    const chooser = page.waitForEvent("filechooser");
    await slide.getByRole("button", { name: "上传 PDF 并阅读" }).click();
    const saved = page.waitForResponse("**" + triage);
    await (await chooser).setFiles({
      name: "unavailable.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("<html>Unavailable</html>"),
    });
    paperId = (await (await saved).json()).paper.id;
    await expect(page).toHaveURL(new RegExp("/reader/" + paperId + "$"));
    await page.getByLabel("上传论文 PDF", { exact: true }).setInputFiles({
      name: "invalid.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("This is not a PDF"),
    });
    await expect(page.getByText(/上传 PDF 失败/)).toBeVisible();
    await page.getByLabel("上传论文 PDF", { exact: true }).setInputFiles({
      name: "correct.pdf",
      mimeType: "application/pdf",
      buffer: buildFixturePdf(["Correct attachment", "Evidence"]),
    });
    await expect(page.locator('[data-pdf-page="1"]')).toContainText("Correct attachment");
    const list = await (await request.get("/api/papers")).json();
    expect(list.filter((p: { title: string }) => p.title === title)).toMatchObject([
      { id: paperId, pdfStatus: "ready" },
    ]);
  } finally {
    if (paperId) await request.delete("/api/papers/" + paperId);
    await request.post(triage, { data: { action: "dismiss" } });
  }
});

test("replace a failed file in English without carrying its generated title into the library", async ({
  page,
  request,
}) => {
  await page.goto("/library");
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await page.getByRole("button", { name: "Add paper", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Add paper" });
  await dialog.getByRole("button", { name: "Upload PDF" }).click();
  const file = dialog.getByLabel("Choose a local PDF file");
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await file.setInputFiles({
    name: "Rejected.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("<html>Unavailable</html>"),
  });
  await save.click();
  await expect.soft(dialog.getByRole("alert")).toContainText(/PDF/i);
  await expect.soft(dialog.getByRole("alert")).not.toContainText(/\p{Script=Han}/u);

  const title = "Replacement " + randomUUID();
  await file.setInputFiles({
    name: title + ".pdf",
    mimeType: "application/pdf",
    buffer: buildFixturePdf(["New paper", "Methods"]),
  });
  const result = page.waitForResponse("**/api/papers/import");
  await save.click();
  const { paper } = await (await result).json();
  try {
    expect(paper.title).toBe(title);
    await expect(page.locator(`[data-library-row="${paper.id}"]`)).toContainText(title);
  } finally {
    await request.delete("/api/papers/" + paper.id);
    await page.getByRole("button", { name: "中文", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  }
});

test("a linked arXiv article can be fetched from either inbox layout and the library", async ({
  page,
  request,
}) => {
  const title = "URL only " + randomUUID();
  const created = await request.post("/api/radar", {
    data: {
      title,
      uniqueKey: "title:" + randomUUID(),
      authors: [],
      externalUrl: "https://arxiv.org/abs/1706.03762v7",
      aiScore: 100,
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const triage = "/api/radar/" + id + "/triage";
  let savedId: string | undefined;
  try {
    await page.goto("/triage");
    const slide = page.locator('[data-active-slide="true"]');
    await expect(slide).toContainText(title);
    await expect(slide.getByRole("button", { name: "下载 PDF 并阅读" })).toBeVisible();
    await page.getByRole("button", { name: "列表", exact: true }).click();
    await expect(page.getByRole("button", { name: "下载 PDF 并阅读" })).toBeVisible();
    const saved = await request.post(triage, { data: { action: "save" } });
    savedId = (await saved.json()).paper.id;
    await page.goto("/library");
    const row = page.locator(`[data-library-row="${savedId}"]`);
    await expect(row.locator('option[value="download"]')).toHaveCount(1);
  } finally {
    if (savedId) await request.delete("/api/papers/" + savedId);
    await request.post(triage, { data: { action: "dismiss" } });
  }
});

async function pendingDownload(page: Page, request: APIRequestContext) {
  const title = "Background attachment " + randomUUID();
  const imported = await request.post("/api/papers/import", {
    data: {
      title,
      externalUrl: "https://example.org/article",
      oaPdfUrl: "https://example.org/article.pdf",
      lookupRemote: false,
    },
  });
  expect(imported.status()).toBe(201);
  const { paper } = await imported.json();
  const path = "/api/papers/" + paper.id;
  // Simulate a pending search download until the real attachment is published.
  await page.route(/\/api\/papers(?:\/[^/?]+)?(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    for (const row of Array.isArray(data) ? data : [data]) {
      if (row.id === paper.id && row.pdfStatus === "none") row.pdfStatus = "downloading";
    }
    await route.fulfill({ response, json: data });
  });
  async function publish() {
    const attach = await request.post(path + "/download", {
      multipart: {
        file: {
          name: "article.pdf",
          mimeType: "application/pdf",
          buffer: buildFixturePdf(["Background PDF result", "Further evidence"]),
        },
      },
    });
    expect(attach.ok()).toBe(true);
  }
  return { id: paper.id, publish, cleanup: () => request.delete(path) };
}

test("a background PDF becomes readable without reloading or losing a note", async ({
  page,
  request,
}) => {
  const pending = await pendingDownload(page, request);
  try {
    await page.goto("/reader/" + pending.id);
    await expect(page.locator("[data-pdf-dropzone]").getByRole("button", { name: "正在获取 PDF…" })).toBeDisabled();
    const editor = page.getByLabel("论文笔记");
    await editor.fill("Check the first result");
    await page.route("/api/papers/" + pending.id, (route) =>
      route.fulfill({ status: 503, json: {} }), { times: 1 });
    await pending.publish();
    await expect(page.locator('[data-pdf-page="1"]')).toContainText("Background PDF result", { timeout: 10_000 });
    await expect(editor).toHaveValue("Check the first result");
  } finally {
    await pending.cleanup();
  }
});

test("the second reader pane follows a background PDF without moving the first paper", async ({
  page,
  request,
}) => {
  const imported = await request.post("/api/papers/import", {
    multipart: {
      title: "Primary " + randomUUID(),
      file: {
        name: "primary.pdf",
        mimeType: "application/pdf",
        buffer: buildFixturePdf(["Primary paper", "Results"]),
      },
    },
  });
  const { paper } = await imported.json();
  const pending = await pendingDownload(page, request);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/reader/" + paper.id);
    const first = page.locator('[data-pdf-page="1"]');
    await expect(first).toContainText("Primary paper");
    await page.locator("[data-reader-parallel-btn]").click();
    await page.locator(`[data-parallel-candidate="${pending.id}"]`).click();
    await expect(page.getByText("正在获取 PDF…", { exact: true })).toBeVisible();
    await pending.publish();
    await expect(page.locator('[data-secondary-page="1"] canvas')).toBeVisible();
    await expect(first).toContainText("Primary paper");
  } finally {
    await pending.cleanup();
    await request.delete("/api/papers/" + paper.id);
  }
});

test("library follows a search download and does not offer a duplicate download", async ({
  page,
  request,
}) => {
  const pending = await pendingDownload(page, request);
  try {
    await page.goto("/library");
    const row = page.locator(`[data-library-row="${pending.id}"]`);
    await expect(row).toBeVisible();
    await expect(row.locator('option[value="download"]')).toHaveCount(0);
    await expect(row.getByText("获取中").first()).toBeVisible();
    await pending.publish();
    await expect(row.getByText("已有 PDF")).toBeVisible();
  } finally {
    await pending.cleanup();
  }
});

test("notes survive a failed write, close, retry and a concurrent edit", async ({
  page,
  request,
  context,
}) => {
  const imported = await request.post("/api/papers/import", {
    multipart: {
      title: "Notes " + randomUUID(),
      file: {
        name: "study.pdf",
        mimeType: "application/pdf",
        buffer: buildFixturePdf(["Study design", "Treatment effect"]),
      },
    },
  });
  const { paper } = await imported.json();
  const path = "/api/papers/" + paper.id;
  const reader = "/reader/" + paper.id;
  const draft = "估计量 [p.2 ↗]";
  const editor = (tab: Page) => tab.getByLabel("论文笔记", { exact: true });
  try {
    await page.goto(reader);
    await expect(editor(page)).toBeEnabled();
    await page.route(path + "/notes", (route) =>
      route.request().method() === "PUT"
        ? route.fulfill({ status: 503, json: {} })
        : route.continue(),
    );
    await editor(page).fill(draft);
    await expect(page.getByText("保存失败", { exact: true })).toBeVisible();
    await expect(editor(page)).toHaveValue(draft);
    await page.close();

    const reopened = await context.newPage();
    await reopened.goto(reader);
    await expect(editor(reopened)).toHaveValue(draft);
    await expect(reopened.getByText("已自动保存", { exact: true })).toBeVisible();
    await reopened.getByLabel("笔记预览").getByRole("button", { name: "[p.2 ↗]" }).click();
    await expect(reopened.getByLabel("当前页码")).toHaveValue("2");

    const other = await context.newPage();
    await other.goto(reader);
    await expect(editor(other)).toHaveValue(draft);
    const write = other.waitForResponse(
      (r) => r.url().endsWith(path + "/notes") && r.request().method() === "PUT",
    );
    await editor(other).fill("Independent update");
    expect((await write).ok()).toBe(true);
    await editor(reopened).fill("Different local draft");
    await expect(reopened.getByText("存在版本冲突", { exact: true })).toBeVisible();
    await expect(editor(reopened)).toHaveValue("Different local draft");
    await reopened.getByRole("button", { name: "加载最新服务端版本" }).click();
    await expect(editor(reopened)).toHaveValue("Independent update");
    const stored = await (await request.get(path + "/notes")).json();
    expect(stored.note).toMatchObject({ markdown: "Independent update", revision: 2 });
  } finally {
    await request.delete(path);
  }
});

test("a stale reader upload after an inbox attachment refreshes without losing drafts or files", async ({
  page, context, request,
}) => {
  const doi = "10.5555/" + randomUUID();
  const title = "Two readers " + randomUUID();
  const { paper } = await (await request.post("/api/papers/import", {
    data: { title, doi, lookupRemote: false },
  })).json();
  const { id } = await (await request.post("/api/radar", {
    data: { title, doi, uniqueKey: "doi:" + doi, authors: [], externalUrl: "https://doi.org/" + doi, aiScore: 100 },
  })).json();
  const path = "/api/papers/" + paper.id;
  const inbox = await context.newPage();
  const file = (text: string) => ({
    name: "article.pdf", mimeType: "application/pdf", buffer: buildFixturePdf([text, "Evidence"]),
  });
  try {
    await page.goto("/reader/" + paper.id);
    const uploadButton = page.locator("[data-reader-upload-btn]");
    await expect(uploadButton).toBeVisible();
    const editor = page.getByLabel("论文笔记");
    await editor.fill("Check the first result");
    await inbox.goto("/triage");
    const slide = inbox.locator('[data-active-slide="true"]');
    await expect(slide).toContainText(title);
    const chooser = inbox.waitForEvent("filechooser");
    await slide.getByRole("button", { name: "上传 PDF 并阅读" }).click();
    await (await chooser).setFiles(file("Original measurements"));
    await expect(inbox.locator('[data-pdf-page="1"]')).toContainText("Original measurements");
    const original = await (await request.get(path)).json();
    const upload = page.waitForResponse("**" + path + "/download");
    const stalePicker = page.waitForEvent("filechooser");
    await uploadButton.click();
    await (await stalePicker).setFiles(file("A different article"));
    expect((await upload).status()).toBe(409);
    await expect(page.locator('[data-pdf-page="1"]')).toContainText("Original measurements");
    await expect(editor).toHaveValue("Check the first result");
    expect(await (await request.get(path)).json()).toMatchObject({
      pdfPath: original.pdfPath, parsedMdPath: original.parsedMdPath,
      metadata: { pdfSha256: original.metadata.pdfSha256 },
    });
    await page.setViewportSize({ width: 1680, height: 960 });
    const replace = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "替换 PDF", exact: true }).click();
    const replaced = page.waitForResponse("**" + path + "/download");
    await (await replace).setFiles(file("Deliberate replacement"));
    await page.getByRole("dialog", { name: "替换 PDF" }).getByRole("button", { name: "替换 PDF" }).click();
    expect((await replaced).status()).toBe(200);
    await page.reload();
    await expect(page.locator('[data-pdf-page="1"]')).toContainText("Deliberate replacement");
    await expect(editor).toHaveValue("Check the first result");
  } finally {
    await inbox.close();
    await request.delete(path);
    await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
  }
});

test("a stale library upload preserves a note-only paper and removes upload from the refreshed row", async ({
  page, request,
}) => {
  const title = "Library note " + randomUUID();
  const { paper } = await (await request.post("/api/papers/import", {
    data: { title, externalUrl: "https://example.org/" + randomUUID(), lookupRemote: false },
  })).json();
  const path = "/api/papers/" + paper.id;
  const file = (text: string) => ({
    name: "article.pdf", mimeType: "application/pdf", buffer: buildFixturePdf([text, "Evidence"]),
  });
  try {
    await page.goto("/library");
    const menu = page.locator(`[data-library-row="${paper.id}"]`).getByLabel("论文操作");
    const chooser = page.waitForEvent("filechooser");
    await menu.selectOption("upload");
    const picker = await chooser;
    const initial = await request.post(path + "/download", { multipart: { file: file("First") } });
    expect(initial.status()).toBe(200);
    const original = (await initial.json()).paper;
    const notes = path + "/notes";
    const scope = (await request.get(notes)).headers()["x-note-library"];
    const saved = await request.put(notes, { data: {
      libraryScope: scope, expectedRevision: 0, markdown: "Check original p. 2",
    } });
    expect(saved.status()).toBe(200);
    const response = page.waitForResponse("**" + path + "/download");
    await picker.setFiles(file("Second"));
    expect((await response).status()).toBe(409);
    await expect(menu.locator('option[value="upload"]')).toHaveCount(0);
    expect((await (await request.get(notes)).json()).note).toMatchObject({
      markdown: "Check original p. 2", revision: 1,
    });
    expect(await (await request.get(path)).json()).toMatchObject({
      pdfPath: original.pdfPath, parsedMdPath: original.parsedMdPath,
      metadata: { pdfSha256: original.metadata.pdfSha256 },
    });
    await page.reload();
    await expect(menu).toBeVisible();
    await expect(menu.locator('option[value="upload"]')).toHaveCount(0);
  } finally {
    await request.delete(path);
  }
});

test("a failed background download offers manual upload in both languages on the same paper", async ({ page, request }) => {
  const created = await request.post("/api/papers/search", {
    data: { title: "Unreachable source " + randomUUID(), openAccessPdfUrl: "https://example.invalid:444/test.pdf" },
  });
  const { paper } = await created.json();
  const path = "/api/papers/" + paper.id;
  try {
    await expect.poll(async () => (await (await request.get(path)).json()).pdfStatus).toBe("failed");
    for (const english of [false, true]) {
      await page.goto("/library");
      await page.getByRole("button", { name: english ? "EN" : "中文", exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("lang", english ? "en" : "zh-CN");
      await page.goto("/reader/" + paper.id);
      const alert = page.getByRole("alert").filter({ hasText: english ? "PDF source is unavailable" : "PDF 来源暂时不可用" });
      await expect(alert).toContainText(english ? "Upload PDF" : "上传本地 PDF");
      await expect(page.locator("[data-reader-upload-btn]")).toBeVisible();
    }
    await page.getByLabel("Upload paper PDF", { exact: true }).setInputFiles({
      name: "manual.pdf", mimeType: "application/pdf", buffer: buildFixturePdf(["Manually imported"]),
    });
    await expect(page.locator('[data-pdf-page="1"]')).toContainText("Manually imported");
    expect((await (await request.get(path)).json()).metadata.pdfFailure).toBeNull();
  } finally {
    await request.delete(path);
    await page.goto("/library");
    await page.getByRole("button", { name: "中文", exact: true }).click();
  }
});

test("the reader distinguishes the actual copy and edition from the local PDF revision", async ({ page, request }) => {
  const saved = await request.post("/api/papers/import", { multipart: {
    title: "Copy test " + randomUUID(), file: {
      name: "source.pdf", mimeType: "application/pdf", buffer: buildFixturePdf(["Test source"]),
    },
  } });
  const { paper } = await saved.json();
  const path = "/api/papers/" + paper.id;
  let copy = {};
  await page.route("**" + path + "*", async route => {
    if (new URL(route.request().url()).pathname !== path) return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    body.metadata.pdfCopy = copy;
    await route.fulfill({ response, json: body });
  });
  try {
    for (const en of [false, true]) {
      await page.goto("/library");
      await page.getByRole("button", { name: en ? "EN" : "中文", exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("lang", en ? "en" : "zh-CN");
      for (const [stage, label] of [
        ["preprint", en ? "Preprint" : "预印本"],
        ["accepted", en ? "Accepted manuscript" : "接收稿"],
        ["published", en ? "Published version" : "出版版"],
        ["unknown", en ? "Version unknown" : "版本未知"],
      ] as const) {
        copy = stage === "preprint" ? { stage, host: "arxiv.org", arxiv: "2403.19040v2" }
          : { stage, host: "repository.example.org" };
        await page.goto("/reader/" + paper.id);
        const hint = page.locator("[data-pdf-copy]");
        await expect(hint).toContainText(label);
        await expect(hint).toContainText(stage === "preprint" ? "2403.19040v2" : "repository.example.org");
        await expect(hint).toContainText(en ? "Page numbers may differ" : "页码可能");
      }
    }
  } finally {
    await page.goto("/library");
    await page.getByRole("button", { name: "中文", exact: true }).click();
    await request.delete(path);
  }
});
