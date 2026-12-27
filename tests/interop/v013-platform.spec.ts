import { readFileSync } from "node:fs";
import { expect, type Locator } from "@playwright/test";
import { diagnosticsV1 } from "../../src/shared/diagnostics-v1";
import { storageLedgerV1 } from "../../src/shared/storage-ledger-v1";
import { test } from "./engine";

test("the desktop session reads only the public diagnostic and ledger fields", async ({
  page, openLibrary,
}) => {
  const { origin } = await openLibrary();
  await page.goto(origin + "/library");
  const [diagnostics, ledger] = await page.evaluate(async () => {
    const session = document.documentElement.dataset.librarySession;
    if (!session) throw new Error("No active library");
    return Promise.all(["diagnostics", "storage-ledger"].map(async (name) => {
      const response = await fetch("/api/desktop/" + name, {
        headers: { "X-Library-Session": session }, redirect: "error",
      });
      if (response.status !== 200 || response.headers.get("cache-control") !== "no-store")
        throw new Error(`Unexpected ${name} response (${response.status})`);
      return response.json();
    }));
  });
  diagnosticsV1.parse(diagnostics);
  const storage = storageLedgerV1.parse(ledger);
  expect(storage.managed).toBe(true);
  expect(storage.databaseBytes).toBeGreaterThan(0);
  expect(storage.generations).toMatchObject([
    { generation: "v0.13", libraries: [{ kind: "base", protectReason: "active" }] },
  ]);
});

test("both memory controls download Markdown through the current library session", async ({
  page,
  openLibrary,
}) => {
  const { origin } = await openLibrary();
  const issues: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") issues.push(message.text());
  });
  page.on("response", (response) => {
    if ([401, 403].includes(response.status())) issues.push(new URL(response.url()).pathname);
  });
  await page.goto(origin + "/settings");
  await page.locator('[data-settings-tab="research"]').click();
  const settings = page.locator('[data-memory-manager="settings"]');
  await settings.locator("[data-memory-add-toggle]").click();
  const content = "优先阅读有公开复现实验的论文";
  await settings.getByLabel("输入科研记忆内容").fill(content);
  await settings.locator("[data-memory-add-submit]").click();
  await expect(settings).toContainText(content);
  await expect(page.locator("[data-toast-top-layer]:popover-open")).toBeVisible();
  const session = await page.locator("html").getAttribute("data-library-session");
  expect(session).toBeTruthy();
  async function download(control: Locator) {
    const [req, file] = await Promise.all([
      page.waitForRequest(origin + "/api/memory/export", { timeout: 5000 }),
      page.waitForEvent("download", { timeout: 5000 }),
      control.click(),
    ]);
    expect(req.headers()["x-library-session"]).toBe(session);
    expect(file.suggestedFilename()).toBe("research-memory.md");
    expect(readFileSync(await file.path(), "utf8")).toContain(content);
  }
  await download(settings.locator("[data-memory-export-link]"));
  await page.getByRole("button", { name: "助手", exact: true }).click();
  await page.locator("[data-steward-memory-btn]").click();
  const drawer = page.locator('[data-memory-manager="drawer"]');
  await expect(drawer).toContainText(content);
  await download(drawer.getByText("导出", { exact: true }));
  expect(issues).toEqual([]);
});

test("the desktop WebView smoke script completes all seven pages without session rejections", async ({
  page,
  openLibrary,
}) => {
  const { origin } = await openLibrary();
  const checked: string[] = [];
  const denied: string[] = [];
  // Today's empty Pulse automatically refreshes external sources. Exercise
  // the real archive handlers offline, preserving the browser request headers.
  await page.route(/\/api\/news(?:\/serendipity)?\?/, (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("day", "2001-01-01");
    url.searchParams.set("cachedOnly", "1");
    return route.continue({ url: url.href });
  });
  // The sandbox must never probe a developer's local Ollama process.
  await page.route("**/api/models/ollama/tags", (route) =>
    route.fulfill({ json: { reachable: false, models: [] } }),
  );
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (response.status() === 401 || response.status() === 403) denied.push(path);
    if (path === "/_smoke" && response.ok()) checked.push(response.request().headers()["x-page"]);
  });
  await page.addInitScript({ path: "desktop/src-tauri/src/smoke.js" });
  await page.goto(origin + "/triage");
  await expect.poll(() => denied.length ? denied : checked, { timeout: 20_000 }).toEqual([
    "/triage", "/backfill", "/library", "/pulse", "/venues", "/insights", "/settings",
  ]);
  expect(denied).toEqual([]);
});

test("a manual scholar opens the lazy profile drawer offline", async ({ page, openLibrary }) => {
  const { origin } = await openLibrary();
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const name = "Sample Researcher";
  const created = await page.request.post(origin + "/api/scholars", {
    data: { name, institution: "Sample Institute", category: "primary" },
  });
  expect(created.status()).toBe(201);
  await page.goto(origin + "/scholars");
  await page.getByRole("button", { name: "合作图谱" }).click();
  await page.getByRole("button", { name: "学者列表" }).click();
  await expect(page.locator("[data-scholar-drawer]")).toHaveCount(0);
  await page.locator("[data-scholar-card]").filter({ hasText: name }).getByRole("button").first().click();
  await expect(page.locator("[data-scholar-drawer]")).toContainText(name);
  await page.getByRole("button", { name: "关闭学者档案" }).click();
  await expect(page.locator("[data-scholar-drawer]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a failing Desk dialog can retry locally without exposing the exception", async ({
  page, openLibrary,
}) => {
  const { origin } = await openLibrary();
  await page.goto(origin + "/library");
  const views = page.getByRole("group", { name: "文献显示方式" });
  await expect(views.getByRole("button")).toHaveCount(3);
  await page.evaluate(() => {
    const show = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () {
      HTMLDialogElement.prototype.showModal = show;
      throw new Error("synthetic-private-title");
    };
  });
  await page.getByRole("button", { name: "手边", exact: true }).click();
  const recovery = page.locator("[data-panel-error-boundary]");
  await expect(recovery).toBeVisible();
  await expect(page.locator("body")).not.toContainText("synthetic-private-title");
  await expect(views).toBeVisible();
  await recovery.getByRole("button", { name: "重试加载" }).click();
  await expect(page.getByRole("dialog", { name: "手边" })).toBeVisible();
  await page.getByRole("button", { name: "收起手边" }).click();
  await expect(views).toBeVisible();
});
