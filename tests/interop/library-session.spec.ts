import { expect, type Page, type Request } from "@playwright/test";
import { test } from "./engine";
import { insertPapers } from "./papers";

function observeLists(page: Page, origin: string) {
  const requests: Request[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.origin === origin &&
      url.pathname === "/api/papers" &&
      request.method() === "GET"
    )
      requests.push(request);
  });
  return () =>
    Promise.all(
      requests.splice(0).map(async (request) => {
        const response = await request.response();
        if (!response?.ok()) throw Error("Library list failed");
        const body = await response.body();
        return {
          filtered: Boolean(request.headers()["x-folio-query"] || new URL(request.url()).searchParams.get("q")),
          rows: JSON.parse(body.toString()).length,
          bytes: body.length,
        };
      }),
    );
}

function controls(page: Page) {
  return {
    rows: page.locator("[data-library-row]"),
    search: page.getByLabel("搜索论文", { exact: true }),
  };
}

test("a stale steward confirmation cannot clear either library on a reused port", async ({
  page,
  context,
  openLibrary,
}) => {
  const first = await openLibrary();
  const chat = first.origin + "/api/steward/chat";
  const history = async () => {
    const response = await context.request.get(chat);
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const seed = async (message: string) => {
    expect((await context.request.post(chat, { data: { message } })).ok()).toBe(true);
    return history();
  };
  const before = await seed("合成会话甲");
  await page.goto(first.origin + "/library");
  const open = page.getByRole("button", { name: /^(?:openFOLIO )?助手$/ });
  await open.click();
  const panel = page.locator("[data-steward-panel]");
  await expect(panel).toContainText("合成会话甲");
  await panel.getByRole("button", { name: "清空聊天记录" }).click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: "清空聊天记录" });
  await expect(confirm).toBeVisible();
  await page.waitForLoadState("networkidle");
  const second = await first.replaceLibrary();
  expect(second.origin).toBe(first.origin);
  const other = await seed("合成会话乙");
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.url().startsWith(chat) && r.method() !== "GET") writes.push(r.method());
  });
  await confirm.click();
  await expect(panel.getByRole("alert")).toContainText("文库已切换，请刷新");
  await expect(panel).not.toContainText("合成会话");
  expect(writes).toEqual([]);
  expect(await history()).toEqual(other);
  await page.reload();
  await open.click();
  await expect(panel).toContainText("合成会话乙");
  await expect(panel).not.toContainText("合成会话甲");
  await second.restorePrevious();
  expect(await history()).toEqual(before);
});

// Hold only the chosen request. The authenticated engine still supplies the data.
async function holdList(page: Page, origin: string, query: string) {
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  await page.route(
    (url) => url.origin === origin && url.pathname === "/api/papers",
    async (route) => {
      const request = route.request();
      // Released engines sent q in the URL. Current clients keep it in a header.
      const url = new URL(request.url());
      const lookup = request.headers()["x-folio-query"] ?? encodeURIComponent(url.searchParams.get("q") ?? "");
      if (lookup !== encodeURIComponent(query)) return route.fallback();
      started.resolve();
      await gate.promise;
      // Keep a single final handler, including the fixture's origin check.
      await route.fallback();
    },
  );
  return { started: started.promise, release: gate.resolve };
}

test("restoring a keyword sends only the selective query for 15,000 papers", async ({
  page,
  openLibrary,
}) => {
  const library = await openLibrary();
  library.seed((db) => insertPapers(db, ["Marker 0", "Marker 1", "Record 2"]));
  const { rows, search } = controls(page);
  await page.goto(library.origin + "/library");
  await expect(rows).toHaveCount(3);
  await search.fill("Marker");
  await expect(rows).toHaveCount(2);
  await page.goto("about:blank");
  library.seed((db) =>
    insertPapers(
      db,
      Array.from({ length: 14_997 }, (_, i) => "Record " + (i + 3)),
      3,
    ),
  );
  let collectionReads = 0;
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url() === library.origin + "/api/collections")
      collectionReads++;
  });
  const lists = observeLists(page, library.origin);
  const held = await holdList(page, library.origin, "Marker");
  await page.goto(library.origin + "/library");
  await held.started;
  try {
    await expect(search).toHaveValue("Marker");
    await expect(page.getByRole("status", { name: "正在载入…", exact: true })).toBeVisible();
    await expect(rows).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: /还没有收藏论文|没有符合条件的论文/ }),
    ).toHaveCount(0);
  } finally {
    held.release();
  }
  await expect(rows).toHaveCount(2);
  const responses = await lists();
  console.log("Restored library lists", responses);
  expect(collectionReads).toBe(1);
  expect(responses).toMatchObject([{ filtered: true, rows: 2 }]);
  expect(responses[0].bytes).toBeLessThan(2048);
});

for (const entry of ["reload", "link", "back"]) {
  test(`same port and tab isolate the new library on ${entry}`, async ({
    page,
    openLibrary,
    context,
  }) => {
    const a = await openLibrary();
    a.seed((db) => insertPapers(db, ["Marker", "Other"]));
    const { rows, search } = controls(page);
    const directions = page.getByLabel("按类别筛选", { exact: true });
    const tag = async (name: string) => {
      const response = await context.request.post(a.origin + "/api/directions", {
        data: { name, slug: "sample" },
      });
      expect(response.status()).toBe(201);
    };
    await tag("Granite");
    await page.goto(a.origin + "/library");
    await expect(rows).toHaveCount(2);
    await expect(directions).toContainText("Granite");
    await search.fill("Marker");
    await expect(rows).toHaveCount(1);
    if (entry !== "reload") {
      await page.locator('nav a[href="/triage"]').click();
      await expect(page).toHaveURL(a.origin + "/triage");
    }
    // The old engine is about to exit. Let its in-flight scripts finish first.
    await page.waitForLoadState("networkidle");
    const b = await a.replaceLibrary();
    expect(b.origin).toBe(a.origin);
    b.seed((db) => insertPapers(db, ["Basalt"]));
    await tag("Quartz");
    const lists = observeLists(page, b.origin);
    const held = await holdList(page, b.origin, "");
    if (entry === "back") await page.goBack();
    else if (entry === "link") await page.locator('nav a[href="/library"]').click();
    else await page.reload();
    try {
      await expect(search).toHaveValue("");
      await held.started;
      expect(await rows.count()).toBe(0);
    } finally {
      held.release();
    }
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Basalt");
    expect(await lists()).toMatchObject([{ filtered: false, rows: 1 }]);
    expect(await directions.textContent()).not.toContain("Granite");
    await expect(directions).toContainText("Quartz");
    await page.getByRole("button", { name: "按分组筛选" }).click();
    await expect(
      page
        .getByRole("region", { name: "文献分组" })
        .getByRole("button", { name: /全部分组/ }),
    ).toContainText("1");
  });
}

test("Chinese composition, reload, back and explicit clear preserve query semantics", async ({
  page,
  openLibrary,
  context,
}) => {
  const library = await openLibrary();
  library.seed((db) => insertPapers(db, ["岩层分析", "水样分析", "Sediment"]));
  const { rows, search } = controls(page);
  const lists = observeLists(page, library.origin);
  await page.clock.install();
  await page.goto(library.origin + "/library");
  await expect(rows).toHaveCount(3);
  expect(await lists()).toMatchObject([{ filtered: false, rows: 3 }]);

  const cdp = await context.newCDPSession(page);
  await search.focus();
  await cdp.send("Input.imeSetComposition", {
    text: "yanceng",
    selectionStart: 7,
    selectionEnd: 7,
  });
  await expect(search).toHaveValue("yanceng");
  await page.clock.runFor(400);
  expect(await lists()).toEqual([]);
  await cdp.send("Input.insertText", { text: "岩层" });
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("岩层分析");
  expect(await lists()).toMatchObject([{ filtered: true, rows: 1 }]);

  await page.reload();
  await expect(search).toHaveValue("岩层");
  await expect(rows).toHaveCount(1);
  expect(await lists()).toMatchObject([{ filtered: true, rows: 1 }]);
  await rows.getByRole("link", { name: "岩层分析" }).click();
  await expect(page).toHaveURL(library.origin + "/reader/paper-0");
  await page.goBack();
  await expect(search).toHaveValue("岩层");
  await expect(rows).toHaveCount(1);
  const back = await lists();
  expect(back.length).toBeLessThanOrEqual(1);
  expect(back.every((r) => r.filtered && r.rows === 1)).toBe(true);
  await expect(rows.getByRole("link", { name: "岩层分析" })).toBeFocused();
  await search.clear();
  await expect(rows).toHaveCount(3);
  expect(await lists()).toMatchObject([{ filtered: false, rows: 3 }]);
  await page.reload();
  await expect(search).toHaveValue("");
  await expect(rows).toHaveCount(3);
  expect(await lists()).toMatchObject([{ filtered: false, rows: 3 }]);
});

test("returning to a row respects a search field the user already focused", async ({
  page,
  openLibrary,
}) => {
  const library = await openLibrary();
  library.seed((db) => insertPapers(db, ["Quartz", "Basalt"]));
  const { rows, search } = controls(page);
  await page.goto(library.origin + "/library");
  await rows.getByRole("link", { name: "Quartz" }).click();
  await expect(page).toHaveURL(library.origin + "/reader/paper-0");
  // Focus as soon as the rows mount, before the scroll restoration frame.
  const focusSearch = () => {
    const observer = new MutationObserver(() => {
      if (location.pathname !== "/library" || !document.querySelector("[data-library-row]")) return;
      const input = document.querySelector<HTMLInputElement>('input[type="search"]');
      if (!input) return;
      observer.disconnect();
      input.focus();
    });
    observer.observe(document, { childList: true, subtree: true });
  };
  await page.addInitScript(focusSearch);
  await page.evaluate(focusSearch);
  await page.goBack();
  await expect(rows).toHaveCount(2);
  await page.evaluate(() => new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(search).toBeFocused();
  await page.keyboard.type("Basalt");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Basalt");
});

test("a late earlier response cannot replace a newer result", async ({
  page,
  openLibrary,
}) => {
  const library = await openLibrary();
  library.seed((db) => insertPapers(db, ["Quartz", "Basalt"]));
  const { rows, search } = controls(page);
  await page.goto(library.origin + "/library");
  await expect(rows).toHaveCount(2);
  const held = await holdList(page, library.origin, "Quartz");
  const lists = observeLists(page, library.origin);
  await search.fill("Quartz");
  await held.started;
  try {
    await search.fill("Basalt");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Basalt");
  } finally {
    held.release();
  }
  expect(await lists()).toMatchObject([
    { filtered: true, rows: 1 },
    { filtered: true, rows: 1 },
  ]);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(rows).toContainText("Basalt");
  await expect(search).toHaveValue("Basalt");
});

test("corrupt and unavailable session storage fall back to normal browsing", async ({
  page,
  openLibrary,
}) => {
  const library = await openLibrary();
  library.seed((db) => insertPapers(db, ["Quartz", "Basalt"]));
  const { rows, search } = controls(page);
  await page.goto(library.origin + "/library");
  await expect(rows).toHaveCount(2);
  const lists = observeLists(page, library.origin);
  for (const raw of ["{", JSON.stringify({ query: "Quartz" })]) {
    await page.evaluate(
      (value) => sessionStorage.setItem("openfolio:library-state", value),
      raw,
    );
    await page.reload();
    await expect(search).toHaveValue("");
    await expect(rows).toHaveCount(2);
    expect(await lists()).toMatchObject([{ filtered: false, rows: 2 }]);
  }
  await page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("Storage disabled", "SecurityError");
      },
    });
  });
  await page.reload();
  await expect(rows).toHaveCount(2);
  await search.fill("Basalt");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Basalt");
  expect(await lists()).toMatchObject([
    { filtered: false, rows: 2 },
    { filtered: true, rows: 1 },
  ]);
});

test("a changed keyword hides the previous empty state during debounce", async ({
  page,
  openLibrary,
}) => {
  const library = await openLibrary();
  library.seed((db) => insertPapers(db, ["Basalt"]));
  const { rows, search } = controls(page);
  const empty = page.getByRole("heading", { name: "没有符合条件的论文" });
  await page.clock.install();
  await page.goto(library.origin + "/library");
  await expect(rows).toHaveCount(1);
  await search.fill("Quartz");
  await expect(empty).toBeVisible();
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000));
  await search.fill("Basalt");
  await page.clock.runFor(80);
  expect(await empty.count()).toBe(0);
  await page.clock.runFor(120);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Basalt");
});

test("an unrelated forbidden response never reloads the library", async ({ page, openLibrary }) => {
  const library = await openLibrary();
  library.seed((db) => insertPapers(db, ["Sample"]));
  let documents = 0;
  page.on("request", (r) => {
    if (r.isNavigationRequest()) documents++;
  });
  await page.route(library.origin + "/api/collections", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ status: 403 })
      : route.fallback(),
  );
  await page.goto(library.origin + "/library");
  await expect(page.getByRole("heading", { name: "无法载入数据" })).toBeVisible();
  expect(documents).toBe(1);
  await page.unroute(library.origin + "/api/collections");
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(controls(page).rows).toContainText("Sample");
  expect(documents).toBe(1);
});

test("Back from a saved first paper never restores the old search into a replacement library", async ({
  page, openLibrary,
}) => {
  const first = await openLibrary();
  const query = page.locator("[data-first-paper-input]");
  const requests: string[] = [];
  await page.route("**/api/papers/search**", (route) => {
    const req = route.request();
    if (req.method() !== "GET") return route.continue();
    requests.push(req.url());
    return route.fulfill({ json: { results: [{
      uniqueKey: "doi:10.5555/granite", doi: "10.5555/granite", title: "Granite evidence",
      authors: [], matchedDirectionIds: [], inLibrary: false, inRadar: false,
    }], unavailableSources: [] } });
  });
  await page.goto(first.origin + "/directions");
  await query.fill("Granite evidence");
  await page.locator("[data-first-paper-search-btn]").click();
  await page.locator("[data-first-paper-read-btn]").click();
  await page.locator("[data-first-paper-record]").click();
  await expect(page).toHaveURL(/\/reader\//);
  await page.waitForLoadState("networkidle");
  const second = await first.replaceLibrary();
  expect(second.origin).toBe(first.origin);
  await page.goBack();
  await expect(page).toHaveURL(first.origin + "/directions");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Granite evidence")).toHaveCount(0);
  await expect(page.locator("[data-first-paper-item]")).toHaveCount(0);
  await page.reload();
  await expect(query).toHaveValue("");
  expect(requests).toHaveLength(1);
});
