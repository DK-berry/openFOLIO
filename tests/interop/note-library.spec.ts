import { expect, type Page } from "@playwright/test";
import type Database from "better-sqlite3";
import { test } from "./engine";
import { insertPapers } from "./papers";

const reader = "/reader/paper-0";
const path = "/api/papers/paper-0/notes";
const editor = (page: Page) => page.getByRole("textbox", { name: "论文笔记" });
const seed = (name: string) => (db: Database.Database) => {
  insertPapers(db, [name]);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO notes (id,paper_id,title,markdown,created_at,updated_at)
     VALUES ('same-note','paper-0','Note',?,?,?)`,
  ).run(name, now, now);
};

test("same port, paper, note and revision isolate unsaved drafts across A → B → A and restart", async ({
  page, context, openLibrary,
}) => {
  const a = await openLibrary();
  a.seed(seed("Granite"));
  const url = a.origin + path;
  const stored = async () => (await (await context.request.get(url)).json()).note;
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url() === url && request.method() === "PUT") writes.push(request.method());
  });
  const typeAndLeave = async (name: string) => {
    await page.goto(a.origin + reader);
    await expect(editor(page)).toBeEditable();
    // Advance beyond the autosave delay before typing anything into B.
    await page.clock.fastForward(1000);
    await expect(editor(page)).toHaveValue(name);
    expect(writes).toEqual([]);
    await editor(page).fill(name + " draft");
    await page.goto("about:blank");
    expect(await stored()).toMatchObject({ markdown: name, revision: 1 });
  };
  await page.clock.install();
  await typeAndLeave("Granite");
  const b = await a.replaceLibrary();
  expect(b.origin).toBe(a.origin);
  b.seed(seed("Basalt"));
  await typeAndLeave("Basalt");
  const reopened = await b.restorePrevious();
  await page.goto(reopened.origin + reader);
  await expect(editor(page)).toHaveValue("Granite draft");
  await expect.poll(stored).toMatchObject({ markdown: "Granite draft", revision: 2 });
  await page.goto("about:blank");
  const back = await reopened.restorePrevious();
  await page.goto(back.origin + reader);
  await expect(editor(page)).toHaveValue("Basalt draft");
  await expect.poll(stored).toMatchObject({ markdown: "Basalt draft", revision: 2 });
  await page.goto("about:blank");
  await back.restart();
  await page.goto(back.origin + reader);
  await expect(editor(page)).toHaveValue("Basalt draft");
  expect(await stored()).toMatchObject({ markdown: "Basalt draft", revision: 2 });
});

test("a still-open page reconnects to a different library without sending its draft", async ({
  page, context, openLibrary,
}) => {
  const a = await openLibrary();
  a.seed(seed("Granite"));
  await page.goto(a.origin + reader);
  await expect(editor(page)).toHaveValue("Granite");
  const b = await a.replaceLibrary();
  b.seed(seed("Basalt"));
  const url = b.origin + path;
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url() === url && request.method() === "PUT") writes.push(request.method());
  });
  await editor(page).fill("Granite unsent");
  await expect(page.getByRole("alert").filter({ hasText: "文库已切换" })).toBeVisible();
  await expect(page.getByLabel("未保存的笔记")).toHaveValue("Granite unsent");
  expect(writes).toEqual([]);
  await page.reload();
  await expect(editor(page)).toHaveValue("Basalt");
  expect((await (await context.request.get(url)).json()).note).toMatchObject({
    markdown: "Basalt", revision: 1,
  });
  await page.goto("about:blank");
  await b.restorePrevious();
  await page.goto(a.origin + reader);
  await expect(editor(page)).toHaveValue("Granite unsent");
});

test("switching after a successful preflight still rejects the in-flight write", async ({
  page, context, openLibrary,
}) => {
  const a = await openLibrary();
  a.seed(seed("Granite"));
  const url = a.origin + path;
  await page.goto(a.origin + reader);
  await expect(editor(page)).toHaveValue("Granite");
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let rejectedBody: unknown;
  await page.route(url, async (route) => {
    if (route.request().method() === "PUT") {
      // The reader rejects a changed library from the status alone. Capture
      // the real body before Chromium can discard the unread response.
      const response = await route.fetch({ maxRedirects: 0 });
      rejectedBody = await response.json();
      return route.fulfill({ response });
    }
    if (route.request().method() !== "HEAD") return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    held.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  await editor(page).fill("Granite in transit");
  await held.promise;
  const b = await a.replaceLibrary();
  b.seed(seed("Basalt"));
  const current = await context.request.get(url);
  const rejected = page.waitForResponse(
    (r) => r.url() === url && r.request().method() === "PUT",
  );
  release.resolve();
  const response = await rejected;
  expect(response.status()).toBe(412);
  expect(response.request().postDataJSON().libraryScope).not.toBe(current.headers()["x-note-library"]);
  expect(rejectedBody).toMatchObject({ error: { code: "CONFLICT" } });
  expect(rejectedBody).not.toHaveProperty("note");
  await expect(page.getByLabel("未保存的笔记")).toHaveValue("Granite in transit");
  expect((await (await context.request.get(url)).json()).note).toMatchObject({
    markdown: "Basalt", revision: 1,
  });
});

test("unowned legacy drafts are only shown on request, never adopted or removed", async ({
  page, context, openLibrary,
}) => {
  const a = await openLibrary();
  a.seed(seed("Granite"));
  const url = a.origin + path;
  const key = "folio:note-draft:paper-0:1:old-tab";
  const raw = JSON.stringify({ key, revision: 1, editedAt: 123, markdown: "Unknown text" });
  await page.addInitScript(({ key, raw }) => {
    localStorage.setItem(key, raw);
    localStorage.setItem("folio:note-draft:paper-0:1:broken", "{");
    localStorage.setItem("folio:note-draft:paper-0:sub:1:other", raw);
  }, { key, raw });
  await page.goto(a.origin + reader);
  await expect(editor(page)).toHaveValue("Granite");
  await expect(page.getByText("Unknown text")).toHaveCount(0);
  const recovery = page.getByRole("textbox", { name: /旧草稿 1/ });
  await expect(recovery).toHaveCount(0);
  await page.getByRole("button", { name: "查看旧草稿" }).click();
  await expect(recovery).toHaveValue("Unknown text");
  await expect(recovery).not.toBeEditable();
  await expect(page.getByRole("textbox", { name: /旧草稿 2/ })).toHaveCount(0);
  await page.getByRole("button", { name: "收起旧草稿" }).click();
  await expect(recovery).toHaveCount(0);
  const legacy = await context.request.put(url, {
    data: { markdown: "Old client", expectedRevision: 1 },
  });
  expect(legacy.status()).toBe(428);
  await editor(page).fill("Current note");
  await expect.poll(async () => (await (await context.request.get(url)).json()).note)
    .toMatchObject({ markdown: "Current note", revision: 2 });
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe(raw);
});

test("the same library reconnects after restart and protects a newer manual revision", async ({
  page, context, openLibrary,
}) => {
  const a = await openLibrary();
  a.seed(seed("Granite"));
  const url = a.origin + path;
  await page.goto(a.origin + reader);
  await expect(editor(page)).toHaveValue("Granite");
  const libraryScope = (await context.request.get(url)).headers()["x-note-library"];
  await a.restart();
  const write = await context.request.put(url, {
    data: { markdown: "Manual change", expectedRevision: 1, libraryScope },
  });
  expect(write.status()).toBe(200);
  await editor(page).fill("Unsubmitted change");
  await expect(page.getByRole("alert").filter({ hasText: "本地草稿已保留" })).toBeVisible();
  await expect(editor(page)).toHaveValue("Unsubmitted change");
  expect((await (await context.request.get(url)).json()).note).toMatchObject({
    markdown: "Manual change", revision: 2,
  });
  await page.getByRole("button", { name: "用我的版本覆盖" }).click();
  await expect.poll(async () => (await (await context.request.get(url)).json()).note)
    .toMatchObject({ markdown: "Unsubmitted change", revision: 3 });
});

test("a pending PUT cannot cross a switch, and a failed save survives restarting its library", async ({
  page, context, openLibrary,
}) => {
  const a = await openLibrary();
  a.seed(seed("Granite"));
  const url = a.origin + path;
  await page.goto(a.origin + reader);
  await expect(editor(page)).toHaveValue("Granite");
  const pending = Promise.withResolvers<Record<string, unknown>>();
  const release = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    pending.resolve(route.request().postDataJSON());
    await release.promise;
    await route.abort();
  });
  await editor(page).fill("Granite pending");
  const data = await pending.promise;
  const b = await a.replaceLibrary();
  b.seed(seed("Basalt"));
  // Deliver the original body using B's new login. Cookie rotation alone
  // must never be the reason that a stale write fails.
  const replay = await context.request.put(url, { data });
  expect(replay.status()).toBe(412);
  expect((await (await context.request.get(url)).json()).note).toMatchObject({
    markdown: "Basalt", revision: 1,
  });
  release.resolve();
  await expect(page.getByText("保存失败", { exact: true })).toBeVisible();
  await page.unroute(url);
  await page.goto("about:blank");
  const reopened = await b.restorePrevious();
  await reopened.restart();
  await page.goto(a.origin + reader);
  await expect(editor(page)).toHaveValue("Granite pending");
  await expect.poll(async () => (await (await context.request.get(url)).json()).note)
    .toMatchObject({ markdown: "Granite pending", revision: 2 });
});

test("missing ownership on an older engine stops autosave before any text leaves the page", async ({
  page, openLibrary,
}) => {
  const a = await openLibrary();
  a.seed(seed("Granite"));
  await page.goto(a.origin + reader);
  await expect(editor(page)).toHaveValue("Granite");
  const writes: string[] = [];
  await page.route(a.origin + path, async (route) => {
    const method = route.request().method();
    if (method === "HEAD") return route.fulfill({ status: 200 });
    if (method === "PUT") writes.push(method);
    await route.continue();
  });
  await editor(page).fill("Unsaved version");
  await expect(page.getByLabel("未保存的笔记")).toHaveValue("Unsaved version");
  expect(writes).toEqual([]);
});
