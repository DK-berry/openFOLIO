import { replacementToken } from "../../src/shared/pdf-access";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { fixturePdf } from "../fixtures/polish-r2-pdf";

async function importLocal(
  request: APIRequestContext,
  title: string,
  bytes: Buffer,
) {
  return request.post("/api/papers/import", {
    multipart: {
      title,
      file: { name: "local.pdf", mimeType: "application/pdf", buffer: bytes },
    },
  });
}

async function createPaper(request: APIRequestContext, title: string) {
  const response = await request.post("/api/papers/import", {
    data: {
      title,
      externalUrl: "https://example.test/paper",
      lookupRemote: false,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).paper.id as string;
}

test("preserves separate tab drafts, resolves reversed saves, and restores a draft after changing papers", async ({
  page,
  context,
  request,
}) => {
  const id = await createPaper(request, "R2 Revision race");
  const other = await createPaper(request, "R2 Another paper");
  const notesUrl = `/api/papers/${id}/notes`;
  const path = `/reader/${id}`;
  const libraryScope = (await request.get(notesUrl)).headers()["x-note-library"];
  expect(
    (
      await request.put(notesUrl, {
        data: { markdown: "Shared starting note", libraryScope, expectedRevision: 0 },
      })
    ).ok(),
  ).toBeTruthy();
  const tabB = await context.newPage();
  const editorA = page.getByRole("textbox", { name: "论文笔记" });
  const editorB = tabB.getByRole("textbox", { name: "论文笔记" });

  await Promise.all([page.goto(path), tabB.goto(path)]);
  await expect(editorA).toHaveValue("Shared starting note");
  await expect(editorB).toHaveValue("Shared starting note");

  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(`**${notesUrl}`, async (route) => {
    if (route.request().method() !== "PUT") {
      await route.continue();
      return;
    }
    held.resolve();
    await release.promise;
    await route.continue();
  });
  await editorA.fill("A's unsaved work");
  await held.promise;
  const bSaved = tabB.waitForResponse(
    (response) =>
      response.url().endsWith(notesUrl) &&
      response.request().method() === "PUT",
  );
  await editorB.fill("B's saved work");
  expect((await bSaved).status()).toBe(200);
  const rejected = page.waitForResponse(
    (response) =>
      response.url().endsWith(notesUrl) && response.status() === 409,
  );
  release.resolve();
  await rejected;
  await expect(
    page.getByRole("alert").filter({ hasText: "本地草稿已保留" }),
  ).toBeVisible();
  await expect(editorA).toHaveValue("A's unsaved work");
  await expect(editorB).toHaveValue("B's saved work");

  await page.getByRole("button", { name: "用我的版本覆盖" }).click();
  await expect
    .poll(async () => (await (await request.get(notesUrl)).json()).note)
    .toMatchObject({ markdown: "A's unsaved work", revision: 3 });

  await editorB.fill("B's follow-up");
  await expect(
    tabB.getByRole("button", { name: "加载最新服务端版本" }),
  ).toBeVisible();
  await expect(editorB).toHaveValue("B's follow-up");
  await tabB.getByRole("button", { name: "加载最新服务端版本" }).click();
  await expect(editorB).toHaveValue("A's unsaved work");

  // Keep the editor's debounce from firing while navigation is in progress.
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  await editorA.fill("Draft survived navigation");
  expect(
    await page.evaluate(() =>
      Object.values(localStorage).some((value) =>
        value.includes("Draft survived navigation"),
      ),
    ),
  ).toBe(true);
  await page.goto(`/reader/${other}`, { waitUntil: "domcontentloaded" });
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await page.clock.runFor(50);
  await expect(editorA).toHaveValue("Draft survived navigation");
  expect((await (await request.get(notesUrl)).json()).note.revision).toBe(3);
  await page.clock.resume();
  await expect
    .poll(
      async () => (await (await request.get(notesUrl)).json()).note.markdown,
    )
    .toBe("Draft survived navigation");
});

test("keeps the original PDF renderable after a corrupt local upload", async ({
  page,
  request,
}) => {
  const title = "R2 Immutable PDF";
  const original = fixturePdf("Original PDF content");
  const created = await importLocal(request, title, original);
  expect(created.status()).toBe(201);
  const { paper } = await created.json();
  const url = `/api/papers/${paper.id}/pdf`;
  const broken = await importLocal(
    request,
    title,
    Buffer.from("%PDF-1.4\nUnusable file"),
  );
  expect(broken.status()).toBe(400);
  const range = await request.get(url, { headers: { Range: "bytes=0-19" } });
  expect(range.status()).toBe(206);
  expect(await range.body()).toEqual(original.subarray(0, 20));

  const loaded = page.waitForResponse(
    (response) => new URL(response.url()).pathname === url && response.ok(),
  );
  await page.goto(`/reader/${paper.id}`);
  expect((await loaded).headers()["accept-ranges"]).toBe("bytes");
  await expect(
    page.getByText("Original PDF content", { exact: true }),
  ).toBeVisible();

  // A title alone cannot authorize replacing an attachment. Different bytes
  // create an independent paper unless we upload to the original paper ID.
  const bytes = fixturePdf("Replacement PDF content");
  const separate = await importLocal(request, title, bytes);
  expect(separate.status()).toBe(201);
  expect((await separate.json()).paper.id).not.toBe(paper.id);
  expect(await (await request.get(url)).body()).toEqual(original);
  const replacement = await request.post(`/api/papers/${paper.id}/download`, {
    multipart: {
      replacePdf: replacementToken(paper)!,
      file: { name: "replacement.pdf", mimeType: "application/pdf", buffer: bytes },
    },
  });
  expect(replacement.status()).toBe(200);
  expect((await replacement.json()).paper.metadata.pdfVersion).toBe(2);
  await page.reload();
  await expect(
    page.getByText("Replacement PDF content", { exact: true }),
  ).toBeVisible();
});

test("confirms a bookmark and renders the harvested scholar in the graph", async ({
  page,
  request,
}) => {
  const title = "R2 Bookmark to Graph";
  const author = {
    name: "Folio Graph Fixture Author",
    openAlexId: "A9920319",
    position: "first",
  };
  const radar = await request.post("/api/radar", {
    data: {
      title,
      uniqueKey: "title:r2-bookmark-to-graph",
      externalUrl: "https://example.test/graph-bookmark",
      authors: [author.name],
      authorProfiles: [author],
      aiScore: 100,
    },
  });
  expect(radar.status()).toBe(201);
  const { id } = await radar.json();
  await page.goto("/triage");
  const active = page.locator('[data-active-slide="true"]');
  await expect(active.getByRole("heading", { name: title })).toBeVisible();
  const saved = page.waitForResponse((response) =>
    response.url().endsWith(`/api/radar/${id}/triage`),
  );
  await active.getByRole("button", { name: "先收藏" }).click();
  await page.getByRole("button", { name: "★★ 重点参考", exact: true }).click();
  const result = await saved;
  expect(result.status()).toBe(200);
  expect((await result.json()).addedScholars).toMatchObject([
    { openAlexId: author.openAlexId },
  ]);
  await expect(
    page.getByText("已收藏 · ★★ 重点参考，已移出待看"),
  ).toBeVisible();

  await page.goto("/scholars");
  await page.getByRole("button", { name: "合作图谱", exact: true }).click();
  const graph = page.getByLabel("学者合著关系图谱");
  await expect(graph).toBeVisible();
  await expect(
    graph.locator(`[data-graph-node="${author.openAlexId}"]`),
  ).toBeVisible();
});
