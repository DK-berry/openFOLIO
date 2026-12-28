import { expect, type APIRequestContext, type Page, type Request } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { defaultCriteria, type LibraryCriteria } from "../../src/shared/library-views";
import { maxYear } from "../../src/shared/backfill-range";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { test } from "./engine";
import { insertPapers } from "./papers";

const rows = (page: Page) => page.locator("[data-library-row]");
const search = (page: Page) => page.getByLabel("搜索论文", { exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const stars = (page: Page) => page.getByLabel("按星级筛选").filter({ visible: true });
const active = (page: Page) => page.locator("[data-active-saved-view]");

async function openView(page: Page, name: string) {
  await button(page, "常用视图").click();
  await button(page, "打开视图「" + name + "」").click();
  await expect(active(page)).toContainText(name);
}

async function save(page: Page, name: string, copy = false) {
  await button(page, copy ? "另存为新视图" : "保存为视图").click();
  await page.getByLabel("视图名称").fill(name);
  await button(page, "保存").click();
  await expect(active(page)).toContainText(name);
  const id = new URL(page.url()).searchParams.get("view");
  expect(id).toBeTruthy();
  return id!;
}

async function viewsApi(request: APIRequestContext, origin: string) {
  const response = await request.get(origin + "/api/collections");
  const headers = { "X-Library-Session": response.headers()["x-library-session"] };
  const path = origin + "/api/library-views";
  return {
    path,
    headers,
    async list() {
      const list = await request.get(path, { headers });
      expect(list.status()).toBe(200);
      return list.json();
    },
    async create(name: string, criteria: Partial<LibraryCriteria>) {
      const created = await request.post(path, {
        headers,
        data: { name, criteria: { ...defaultCriteria, ...criteria } },
      });
      expect(created.status(), await created.text()).toBe(201);
      return created.json();
    },
  };
}

async function attach(request: APIRequestContext, origin: string, id: number) {
  await attachById(request, origin, "paper-" + id);
}

async function attachById(request: APIRequestContext, origin: string, id: string) {
  const result = await request.post(origin + "/api/papers/" + id + "/download", {
    multipart: {
      file: {
        name: "sample.pdf",
        mimeType: "application/pdf",
        buffer: buildFixturePdf(["Sample reference.", "Appendix and observations."]),
      },
    },
  });
  expect(result.status(), await result.text()).toBe(200);
}

function observe(page: Page) {
  const requests: Request[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/papers" && request.method() === "GET") {
      requests.push(request);
    }
  });
  return requests;
}

test("combines five filters, updates the live set, reuses and edits views, and keeps zero results", async ({
  context,
  page,
  openLibrary,
}) => {
  const a = await openLibrary();
  const api = await viewsApi(context.request, a.origin);
  a.seed((db) => {
    insertPapers(db, ["Sample 0", "Sample 1", "Sample 2", "Sample 3", "Sample 4", "Other"]);
    db.exec("UPDATE papers SET importance=3 WHERE id='paper-2'");
    db.exec("UPDATE papers SET importance=1 WHERE id='paper-3'");
  });
  for (const id of [1, 2, 3]) await attach(context.request, a.origin, id);
  await page.goto(a.origin + "/library");
  await expect(rows(page)).toHaveCount(6);
  await search(page).fill("Sample");
  await expect(rows(page)).toHaveCount(5);
  await page.getByLabel("排序方式").selectOption("title");
  await button(page, "未读").click();
  await page.getByLabel("按年份筛选").selectOption(String(maxYear()));
  await page.getByLabel("按 PDF 状态筛选").selectOption("ready");
  await expect(stars(page)).toContainText("两星以上（2）");
  await stars(page).selectOption("2");
  await expect(rows(page)).toHaveCount(1);
  await stars(page).selectOption("2+");
  await expect(rows(page)).toHaveCount(2);
  const id = await save(page, "Sample index");
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('[data-active-chip="status"]')).toContainText("未读");
  await expect(page.locator('[data-active-chip="importance"]')).toContainText("两星以上");
  await button(page, "清空筛选").click();
  await expect(rows(page)).toHaveCount(6);
  await openView(page, "Sample index");
  await expect(page.getByLabel("排序方式")).toHaveValue("title");
  await expect(rows(page)).toHaveCount(2);
  await rows(page)
    .filter({ hasText: "Sample 2" })
    .getByRole("button", { name: /核心必读/ })
    .click();
  await page
    .getByRole("group", { name: "论文重要度" })
    .getByRole("button", { name: /备查了解/ })
    .click();
  await expect(rows(page)).toHaveCount(1);
  const promotion = await context.request.patch(a.origin + "/api/papers/paper-3", {
    data: { importance: 3 },
  });
  expect(promotion.status()).toBe(200);
  await expect(rows(page)).toHaveCount(2);
  const added = await context.request.post(a.origin + "/api/papers", {
    data: {
      authors: [],
      uniqueKey: "title:additional",
      externalUrl: "https://example.org/sample",
      title: "Sample new",
      publishedAt: maxYear() + "-01-01",
    },
  });
  expect(added.status()).toBe(201);
  const newId = (await added.json()).id;
  await attachById(context.request, a.origin, newId);
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).filter({ hasText: "Sample new" })).toHaveCount(1);

  await search(page).fill("Absent");
  await expect(page.getByText("没有符合条件的论文")).toBeVisible();
  await expect(active(page)).toContainText("条件已修改");
  const empty = await save(page, "Empty", true);
  await expect(page.getByText("没有符合条件的论文")).toBeVisible();
  expect(await api.list()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id, matchCount: 3 }),
      expect.objectContaining({ id: empty, matchCount: 0 }),
    ]),
  );
  await page.reload();
  await expect(active(page)).toContainText("Empty");
  await expect(page.getByText("没有符合条件的论文")).toBeVisible();
  await search(page).fill("New");
  await expect(rows(page)).toHaveCount(1);
  await button(page, "更新视图条件").click();
  await button(page, "保存").click();
  await expect(active(page)).not.toContainText("条件已修改");
  await button(page, "常用视图").click();
  await button(page, "重命名视图「Empty」").click();
  await page.getByLabel("视图名称").fill("Recent");
  await button(page, "保存").click();
  await expect(active(page)).toContainText("Recent");
  await rows(page).getByRole("link", { name: "Sample new" }).click();
  await expect(page).toHaveURL(a.origin + "/reader/" + newId);
  await page.goBack();
  await expect(search(page)).toHaveValue("New");
  await expect(rows(page)).toHaveCount(1);
  await expect(active(page)).toContainText("Recent");
  await openView(page, "Sample index");
  await expect(rows(page)).toHaveCount(3);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(id);
});

test("15,000 records restore by ID alone for both keyword and non-keyword saved views", async ({
  page,
  context,
  openLibrary,
}) => {
  const a = await openLibrary();
  a.seed((db) => {
    insertPapers(
      db,
      Array.from({ length: 15000 }, (_, i) => (i % 14999 ? "Other " + i : "Marker " + i)),
    );
    db.exec("UPDATE papers SET importance = 1 WHERE id NOT IN ('paper-0', 'paper-14999')");
  });
  const api = await viewsApi(context.request, a.origin);
  const first = await api.create("Sample pair", { query: "Marker", importanceFilter: "2+" });
  const second = await api.create("Stars", { importanceFilter: "2+" });
  const requests = observe(page);
  for (const view of [first, second]) {
    expect(view.matchCount).toBe(2);
    await page.goto(a.origin + "/library?view=" + view.id);
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).last()).toContainText("Marker 14999");
    expect(requests.splice(0).map((r) => new URL(r.url()).search)).toEqual([
      "?view=" + view.id,
    ]);
    await page.reload();
    await expect(rows(page)).toHaveCount(2);
    await button(page, "常用视图").click();
    await expect(button(page, "打开视图「Stars」")).toContainText("2 篇");
    expect(requests).toHaveLength(1);
    const response = (await requests.splice(0)[0].response())!;
    expect(new URL(response.url()).search).toBe("?view=" + view.id);
    const bytes = (await response.body()).length;
    expect((await response.json()).papers).toHaveLength(2);
    expect(bytes).toBeLessThan(3000);
    console.log("Named reload", {
      keyword: Boolean(view.criteria.query),
      requests: 1,
      rows: 2,
      bytes,
    });
    await page.keyboard.press("Escape");
    const refinement = page.waitForRequest((r) =>
      new URL(r.url()).pathname.endsWith("/preview"),
    );
    await page.getByLabel("按年份筛选").selectOption("2000");
    expect((await refinement).postDataJSON()).toEqual({ yearFilter: "2000" });
    await expect(rows(page)).toHaveCount(1);
    expect(requests).toHaveLength(0);
  }
});

test("same-port restart and A to B to A reject old names, scopes and unrefreshed requests", async ({
  page,
  openLibrary,
  context,
}) => {
  const a = await openLibrary();
  a.seed((db) => insertPapers(db, ["Marker A", "Record A"]));
  const apiA = await viewsApi(context.request, a.origin);
  const view = await apiA.create("Only A", { query: "Marker" });
  await page.goto(a.origin + "/library?view=" + view.id);
  await expect(rows(page)).toHaveCount(1);
  await expect(search(page)).toHaveValue("Marker");
  await page.waitForLoadState("networkidle");
  const restarted = await a.restart();
  const requests = observe(page);
  await page.reload();
  await expect(rows(page)).toContainText("Marker A");
  expect(requests.splice(0).map((r) => new URL(r.url()).search)).toEqual([
    "?view=" + view.id,
  ]);
  const currentA = await viewsApi(context.request, a.origin);
  expect(currentA.headers).not.toEqual(apiA.headers);
  await page.waitForLoadState("networkidle");
  const b = await restarted.replaceLibrary();
  expect(b.origin).toBe(a.origin);
  b.seed((db) => insertPapers(db, ["Sample B"]));
  const apiB = await viewsApi(context.request, b.origin);
  const other = await apiB.create("Only B", { query: "Sample" });
  const leaks: string[] = [];
  const capture = (r: Request) => {
    if (/Marker|Only A|Only%20A/i.test(r.url() + (r.headers()["x-folio-query"] ?? "") + (r.postData() ?? "")))
      leaks.push(r.method());
  };
  page.on("request", capture);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.getByText("无法打开此视图")).toBeVisible();
  expect(leaks).toEqual([]);
  expect(
    requests.splice(0).every((r) => new URL(r.url()).search === "?view=" + view.id),
  ).toBe(true);
  await page.reload();
  await expect(page.getByText("无法打开此视图")).toBeVisible();
  expect(requests.splice(0).map((r) => new URL(r.url()).search)).toEqual([
    "?view=" + view.id,
  ]);
  expect(leaks).toEqual([]);
  page.off("request", capture);
  const stale = await context.request.patch(apiB.path + "/" + other.id, {
    headers: currentA.headers,
    data: { name: "Stale" },
  });
  expect(stale.status()).toBe(403);
  expect(await apiB.list()).toMatchObject([{ name: "Only B" }]);
  await button(page, "查看全部文献").click();
  await expect(rows(page)).toContainText("Sample B");
  await expect(search(page)).toHaveValue("");
  await button(page, "常用视图").click();
  await expect(button(page, "打开视图「Only B」")).toBeVisible();
  await expect(button(page, "打开视图「Only A」")).toHaveCount(0);
  await button(page, "打开视图「Only B」").click();
  await expect(active(page)).toContainText("Only B");
  await expect(search(page)).toHaveValue("Sample");
  const restartedB = await b.restart();
  const reopenedB = await viewsApi(context.request, restartedB.origin);
  expect(reopenedB.headers).not.toEqual(apiB.headers);
  const checkedB = page.waitForResponse(
    (r) => r.url() === b.origin + "/api/papers?view=" + other.id && r.ok(),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await checkedB;
  await expect(rows(page)).toContainText("Sample B");
  await expect(search(page)).toHaveValue("Sample");
  expect(await reopenedB.list()).toEqual([other]);
  await button(page, "常用视图").click();
  await button(page, "全部文献").click();
  await expect(page).toHaveURL(b.origin + "/library");
  await page.waitForLoadState("networkidle");
  const restored = await restartedB.restorePrevious();
  expect(restored.origin).toBe(a.origin);
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
  await openView(page, "Only A");
  await expect(rows(page)).toContainText("Marker A");
});

for (const event of ["online", "focus"]) {
  test(
    "a port switch blocks temporary query replay on " + event,
    async ({ page, openLibrary }) => {
      const a = await openLibrary();
      a.seed((db) => insertPapers(db, ["Obsidian", "Granite"]));
      await page.goto(a.origin + "/library");
      await search(page).fill("Obsidian");
      await expect(rows(page)).toHaveCount(1);
      await page.waitForLoadState("networkidle");
      const b = await a.replaceLibrary();
      b.seed((db) => insertPapers(db, ["Basalt"]));
      const requests = observe(page);
      await page.evaluate((name) => window.dispatchEvent(new Event(name)), event);
      await expect(rows(page)).toContainText("Basalt");
      await expect(search(page)).toHaveValue("");
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.every((r) =>
        !new URL(r.url()).searchParams.get("q") && !r.headers()["x-folio-query"],
      )).toBe(true);
    },
  );
}

test("legacy upgrade, local authorization, restart and deletion preserve papers and PDF bytes", async ({
  context,
  page,
  openLibrary,
}) => {
  const prior = process.env.OPENFOLIO_PREVIOUS_ENGINE;
  const original = await openLibrary(prior);
  const { request } = context;
  const { origin } = original;
  original.seed((db) => insertPapers(db, ["Field notes", "Data"]));
  await attach(request, origin, 0);
  const document = origin + "/api/papers/paper-0";
  const snapshot = async () => {
    const pdf = await request.get(document + "/pdf");
    expect(pdf.status()).toBe(200);
    return {
      rows: await (await request.get(origin + "/api/papers")).json(),
      pdf: await pdf.body(),
    };
  };
  const before = await snapshot();
  original.seed((db) => {
    if (!prior) db.exec("DROP TABLE library_views");
    const hasViews = db.prepare("SELECT 1 FROM sqlite_master WHERE name='library_views'").get();
    expect(Boolean(hasViews)).toBe(Boolean(prior && /^0\.1[01234]\./.test(original.version)));
  });
  const upgraded = await original.restart();
  // The only permitted difference is the versioned root. Check both copies,
  // the precise new attachment addresses and every other API field.
  const expected = { ...before, rows: structuredClone(before.rows) };
  if (prior) {
    const originalRoot = /^0\.1[01234]\./.test(original.version)
      ? dirname(dirname(original.directory)) : original.directory;
    expect(upgraded.directory).toBe(join(originalRoot, "v0.15", basename(upgraded.directory)));
    expect(basename(upgraded.directory)).toMatch(/^[a-f0-9]{32}$/);
    for (const paper of expected.rows) {
      for (const [field, dir] of [["pdfPath", "pdfs"], ["parsedMdPath", "parsed"]]) {
        if (!paper[field]) continue;
        const file = basename(paper[field]);
        const old = join(original.directory, dir, file);
        expect(paper[field]).toBe(old);
        paper[field] = join(upgraded.directory, dir, file);
        expect(readFileSync(paper[field])).toEqual(readFileSync(old));
      }
    }
  }
  const api = await viewsApi(request, origin);
  expect(await api.list()).toEqual([]);
  expect(await snapshot()).toEqual(expected);
  const view = await api.create("Local", { pdfFilter: "ready" });
  expect(view.matchCount).toBe(1);
  for (const headers of [
    { ...api.headers, origin: "https://example.org" },
    { ...api.headers, "sec-fetch-site": "cross-site" },
    { ...api.headers, "sec-fetch-site": "same-site" },
    { ...api.headers, "X-Library-Session": randomUUID() },
    {},
  ]) {
    const target = api.path + "/" + view.id;
    const responses = [
      await request.post(api.path, {
        headers,
        data: { name: "Blocked", criteria: view.criteria },
      }),
      await request.patch(target, { headers, data: { name: "Blocked" } }),
      await request.delete(target, { headers }),
    ];
    for (const response of responses) expect([401, 403]).toContain(response.status());
    expect(await api.list()).toEqual([view]);
  }
  await upgraded.restart();
  await page.goto(origin + "/library?view=" + view.id);
  await expect(rows(page)).toHaveCount(1);
  await button(page, "常用视图").click();
  await button(page, "删除视图「Local」").click();
  await expect(page.getByRole("dialog")).toContainText("论文和附件都会保留");
  await button(page, "删除视图").click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page).toHaveURL(origin + "/library");
  expect(await (await viewsApi(request, origin)).list()).toEqual([]);
  expect(await snapshot()).toEqual(expected);
  console.log("Upgrade and deletion", {
    prior: prior ? original.version : "fixture",
    papers: before.rows.length,
    pdfBytes: before.pdf.length,
  });
});

test("cross-page results survive malformed storage, missing groups and a narrow dark layout", async ({
  page,
  context,
  openLibrary,
}) => {
  const a = await openLibrary();
  const hits = [0, 22, 47, 64];
  a.seed((db) => {
    insertPapers(
      db,
      Array.from({ length: 65 }, (_, i) => "Reference " + i),
    );
    db.exec("UPDATE papers SET importance = 1");
    for (const index of hits)
      db.prepare("UPDATE papers SET importance = 3 where id = ?").run("paper-" + index);
  });
  const api = await viewsApi(context.request, a.origin);
  const longName = "Long view ".repeat(6).trim();
  const view = await api.create(longName, { importanceFilter: "2+" });
  const missing = await api.create("Unavailable group", { collectionFilter: "removed" });
  expect(missing.matchCount).toBe(0);
  const filtered = await context.request.get(a.origin + "/api/papers?importance=2%2B");
  expect(filtered.status()).toBe(200);
  expect(await filtered.json()).toHaveLength(4);
  const corrupt = randomUUID();
  a.seed((db) => {
    const add = db.prepare("insert into library_views values (?, ?, ?, ?, ?)");
    const stamp = new Date().toISOString();
    add.run(randomUUID(), "Bad JSON", "{", stamp, stamp);
    add.run(corrupt, "Bad time", JSON.stringify(view.criteria), stamp, "invalid");
    add.run("../bad", "Bad ID", JSON.stringify(view.criteria), stamp, stamp);
  });
  expect(await api.list()).toHaveLength(2);
  await page.setViewportSize({ width: 768, height: 820 });
  await page.addInitScript(() => {
    localStorage.setItem("folio-theme", "dark");
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw Error("Blocked");
      },
    });
  });
  const requests = observe(page);
  await page.goto(a.origin + "/library?view=" + corrupt);
  await expect(page.getByText("无法打开此视图")).toBeVisible();
  await page.goto(a.origin + "/library?view=" + missing.id);
  await expect(page.getByText("没有符合条件的论文")).toBeVisible();
  await expect(page.locator('[data-active-chip="collection"]')).toContainText("不可用");
  await page.goto(a.origin + "/library?view=" + view.id);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(rows(page)).toHaveCount(4);
  for (const n of hits)
    await expect(page.locator('[data-library-row="paper-' + n + '"]')).toBeVisible();
  expect(requests.every((r) => new URL(r.url()).searchParams.has("view"))).toBe(true);
  await button(page, "更多筛选").click();
  await expect(stars(page)).toHaveValue("2+");
  await page.keyboard.press("Escape");
  for (const width of [1024, 768, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await page.screenshot({ path: test.info().outputPath("library-" + width + ".png") });
    await button(page, "常用视图").click();
    await expect(button(page, "打开视图「" + longName + "」")).toContainText("4 篇");
    const overflow = await page.evaluate(() =>
      [
        document.documentElement,
        document.querySelector("dialog")!,
        document.querySelector("[data-library-control-bar]")!,
        document.querySelector("[data-active-saved-view]")!,
      ].map((e) => e.scrollWidth - e.clientWidth),
    );
    await page.screenshot({ path: test.info().outputPath("menu-" + width + ".png") });
    expect(overflow).toEqual([0, 0, 0, 0]);
    await page.keyboard.press("Escape");
  }
});

test("a stale save dialog sends no name or conditions to the replacement engine", async ({
  page,
  context,
  openLibrary,
}) => {
  const a = await openLibrary();
  a.seed((db) => insertPapers(db, ["Amber", "Basalt"]));
  await page.goto(a.origin + "/library");
  await search(page).fill("Amber");
  await expect(rows(page)).toHaveCount(1);
  await button(page, "保存为视图").click();
  await page.getByLabel("视图名称").fill("A private draft");
  await page.waitForLoadState("networkidle");
  const b = await a.replaceLibrary();
  const apiB = await viewsApi(context.request, b.origin);
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" || /Amber|private/i.test(r.url())) sent.push(r.method());
  });
  await button(page, "保存").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("文库已切换");
  expect(sent).toEqual([]);
  expect(await apiB.list()).toEqual([]);
});

test("a broken group list never widens a collection view or a scoped snapshot", async ({
  page,
  context,
  openLibrary,
}) => {
  const a = await openLibrary();
  const api = await viewsApi(context.request, a.origin);
  a.seed((db) => {
    insertPapers(db, ["River", "Coast"]);
    db.exec(`
      INSERT INTO paper_collections VALUES ('group', 'Local');
      INSERT INTO paper_collection_items VALUES ('group', 'paper-0');
    `);
  });
  const view = await api.create("Group", { collectionFilter: "group" });
  await page.goto(a.origin + "/library");
  await button(page, "按分组筛选").click();
  await page
    .getByRole("region", { name: "文献分组" })
    .getByRole("button", { name: /^Local/ })
    .click();
  await expect(rows(page)).toHaveCount(1);
  a.seed((db) => db.exec("INSERT INTO paper_collections VALUES ('invalid', '')"));
  const requests = observe(page);
  await page.reload();
  await expect(page.locator('[data-active-chip="collection"]')).toContainText("不可用");
  await expect(rows(page)).toHaveCount(0);
  expect(requests).toHaveLength(0);
  await page.goto(a.origin + "/library?view=" + view.id);
  await expect(page.locator('[data-active-chip="collection"]')).toContainText("不可用");
  await expect(rows(page)).toHaveCount(0);
  expect(requests.map((r) => new URL(r.url()).search)).toEqual(["?view=" + view.id]);
  a.seed((db) => db.exec("DELETE FROM paper_collections WHERE id='invalid'"));
  await page.reload();
  await expect(rows(page)).toContainText("River");
  await expect(rows(page)).toHaveCount(1);
});

test("a visible saved view follows steward approval, manual edits, restart and undo", async ({
  page,
  context,
  openLibrary,
}) => {
  const library = await openLibrary();
  const { origin } = library;
  const { request } = context;
  const direction = async (name: string, slug: string, keywords: string[]) => {
    const response = await request.post(origin + "/api/directions", {
      data: { name, slug, keywords },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).id as string;
  };
  const target = await direction("光谱分析", "spectra", ["spectrometry"]);
  const manual = await direction("手动分类", "manual", []);
  library.seed((db) =>
    insertPapers(
      db,
      Array.from({ length: 8 }, (_, i) => "Spectrometry sample " + i),
    ),
  );
  const api = await viewsApi(request, origin);
  const view = await api.create("Samples", { directionFilter: target });
  const requests = observe(page);
  const count = page.locator("[data-library-count]");
  const choice = button(page, "打开视图「Samples」");
  const open = button(page, "常用视图");
  const receipt = page.getByRole("region", { name: "文献方向回执" });
  const prompt = page.getByRole("textbox", { name: "发消息给助手" });
  const showAssistant = async () => {
    if (!(await prompt.isVisible()))
      await page.getByRole("button", { name: /^(?:openFOLIO )?助手$/ }).click();
    await expect(prompt).toBeVisible();
  };
  // Keep the menu visible while the actual mutation finishes. Closing and
  // reopening it would hide a stale count by causing a new mount.
  const checkMutation = async (
    action: "confirm" | "undo",
    label: string,
    before: number,
    after: number,
  ) => {
    const captured = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route(
      "**/api/steward/runs/*/" + action,
      async (route) => {
        captured.resolve();
        await release.promise;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await button(page, label).click();
      await captured.promise;
      await open.click();
      await expect(choice).toContainText(before + " 篇");
    } finally {
      release.resolve();
    }
    await expect(count).toHaveText("共 " + after + " 篇");
    await expect(choice).toContainText(after + " 篇");
    await page.keyboard.press("Escape");
  };
  await page.goto(origin + "/library?view=" + view.id);
  await expect(count).toHaveText("共 0 篇");
  await showAssistant();
  await button(page, "补齐文献研究方向").click();
  const picker = page.getByRole("alertdialog", { name: "审阅文献方向" });
  await expect(picker.getByRole("checkbox")).toHaveCount(8);
  await picker.getByRole("button", { name: "全选", exact: true }).click();
  await picker.getByRole("checkbox", { name: /sample 7/ }).uncheck();
  await checkMutation("confirm", "批准 7 篇", 0, 7);
  await expect(receipt).toContainText("已写入 7 篇 · 跳过 0 篇 · 未选 1 篇");
  await button(page, "卡片视图").click();
  const toggle = page.locator('[data-tag-direction-btn="paper-0"]');
  await toggle.click();
  const option = (id: string) => page.locator('[data-tag-option="' + id + '"]');
  await option(manual).click();
  await expect(option(manual)).toHaveAttribute("aria-pressed", "true");
  await option(target).click();
  await expect(count).toHaveText("共 6 篇");
  await open.click();
  await expect(choice).toContainText("6 篇");
  await page.keyboard.press("Escape");
  await expect(choice).toHaveCount(0);
  const restarted = await library.restart();
  const fresh = await viewsApi(request, restarted.origin);
  expect(fresh.headers).not.toEqual(api.headers);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  // A restart issues a new session even for the same data. Reopen the
  // persisted receipt from that session before allowing an undo.
  await expect(page.locator("[data-steward-panel]").getByRole("alert")).toContainText("刷新");
  await expect(receipt).toHaveCount(0);
  await page.reload();
  await expect(count).toHaveText("共 6 篇");
  await showAssistant();
  await checkMutation("undo", "撤销本次方向修改", 6, 0);
  await expect(receipt).toContainText("已撤销 6 篇 · 保留 1 篇");
  expect(await fresh.list()).toMatchObject([{ id: view.id, matchCount: 0 }]);
  const records = await (await request.get(origin + "/api/papers")).json();
  expect(records).toHaveLength(8);
  for (const record of records)
    expect(record.directionIds).toEqual(record.id === "paper-0" ? [manual] : []);
  expect(requests.every((r) => new URL(r.url()).search === "?view=" + view.id)).toBe(true);
});

test("a late session check cannot forward a pending preview after an online library switch", async ({
  page,
  openLibrary,
  context,
}) => {
  const a = await openLibrary();
  a.seed((db) => insertPapers(db, ["Topaz", "Ruby"]));
  const api = await viewsApi(context.request, a.origin);
  const view = await api.create("Minerals", { statusFilter: "unread" });
  await page.goto(a.origin + "/library?view=" + view.id);
  await expect(rows(page)).toHaveCount(2);
  const captured = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    "**/api/collections",
    async (route) => {
      if (route.request().method() !== "HEAD") return route.continue();
      const response = await route.fetch();
      expect(response.headers()["x-library-session"]).toBe(
        api.headers["X-Library-Session"],
      );
      captured.resolve();
      await release.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  const sent: string[] = [];
  const requested = observe(page);
  try {
    await search(page).fill("Topaz");
    await captured.promise;
    const b = await a.replaceLibrary();
    b.seed((db) => insertPapers(db, ["Basalt"]));
    page.on("request", (req) => {
      if (/Topaz|Minerals/i.test(req.url() + (req.headers()["x-folio-query"] ?? "") + (req.postData() ?? "")))
        sent.push(req.method());
    });
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByText("无法打开此视图")).toBeVisible();
  } finally {
    release.resolve();
  }
  await page.waitForLoadState("networkidle");
  expect(sent).toEqual([]);
  expect(requested.length).toBeGreaterThan(0);
  expect(requested.every((r) => new URL(r.url()).search === "?view=" + view.id)).toBe(true);
  await expect(rows(page)).toHaveCount(0);
});
