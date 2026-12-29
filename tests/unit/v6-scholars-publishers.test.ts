import * as outbound from "@/server/outbound";
import { fixturePdf } from "../fixtures/polish-r2-pdf";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  statSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { sql } from "drizzle-orm";
import { GET as list, POST as create } from "@/app/api/scholars/route";
import {
  GET as detail,
  PATCH as edit,
  DELETE as remove,
} from "@/app/api/scholars/[openAlexId]/route";
import { PUT as follow } from "@/app/api/scholars/[openAlexId]/follow/route";
import {
  dailySerendipity,
  jobs,
  newsItemsV6,
  scholars,
  scholarEdges,
} from "@/server/db/schema";
import { paperInput } from "@/shared";
import {
  downloadAndParsePaperPdf,
  PDF_ACCESS_ERROR,
} from "@/server/pipeline/pdf";
import { GET as publishers } from "@/app/api/publishers/route";
import { PUT as configure } from "@/app/api/publishers/[id]/session/route";
import { POST as login } from "@/app/api/publishers/[id]/login/route";
import { PUBLISHERS } from "@/server/publishers/registry";
import {
  buildPublisherRequestHeaders,
  getPublisherMetaPath,
  getPublisherSessionPath,
  detectSystemBrowsers,
  clearPublisherSession,
  getPublisherState,
  MANAGED_LOGIN_ARGS,
  managedLoginLaunchOptions,
  saveManualPublisherSession,
  testPublisherSession,
  downloadPublisherPdfInBrowser,
} from "@/server/publishers/session";
import {
  serendipityPaper,
  uiActionSchema,
  newsKindSchema,
  publisherLoginResponse,
} from "@/shared/v6";
import * as db from "@/server/db";

const browserMocks = vi.hoisted(() => ({
  launch: vi.fn(),
  persistent: vi.fn(),
  open: vi.fn(),
  installed: false,
}));
vi.mock("playwright-core", () => ({
  chromium: {
    launch: browserMocks.launch,
    launchPersistentContext: browserMocks.persistent,
  },
}));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: browserMocks.open,
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    existsSync: (path: string) =>
      /microsoft-edge|msedge\.exe|Microsoft Edge/i.test(path)
        ? browserMocks.installed
        : fs.existsSync(path),
  };
});

let repo: db.Repository;
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "folio-v6-"));
  vi.stubEnv("FOLIO_DATA_DIR", directory);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  repo = db.openRepository(":memory:");
  vi.spyOn(db, "repository").mockReturnValue(repo);
});
afterEach(() => {
  browserMocks.installed = false;
  browserMocks.launch.mockReset();
  browserMocks.persistent.mockReset();
  browserMocks.open.mockReset();
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

it("applies 0004 once to fresh and populated 0003 databases without losing records", () => {
  expect(repo.db.all(sql`select * from __drizzle_migrations`)).toHaveLength(19);
  expect(repo.db.all(sql`select * from daily_serendipity`)).toEqual([]);
  const file = join(directory, "upgrade.db");
  const client = new Database(file);
  migrate(drizzle(client), {
    migrationsFolder: join(process.cwd(), "src/server/db/migrations"),
  });
  client.exec(`
    INSERT INTO scholars(id,open_alex_id,display_name,affiliation,created_at,updated_at)
    VALUES ('s','A900022','Example Author Four','Example Institute One','2025','2025'),('extra','A5101510343','Example Author Five','Example Institute Two','2025','2025');
    INSERT INTO news_items(id,day,category,headline_zh,source_name,source_url,created_at)
    VALUES ('n','2026-12-15','AI','新闻','Source','https://example.org','2026-12-15T00:00:00Z');
  `);
  client.close();
  for (let i = 0; i < 2; i++) {
    const upgraded = db.openRepository(file);
    try {
      expect(
        upgraded.db.all(sql`select * from __drizzle_migrations`),
      ).toHaveLength(19);
      expect(
        upgraded.db.get(
          sql`select headline_zh, commentary_zh,news_kind,conference_tag from news_items`,
        ),
      ).toEqual({
        headline_zh: "新闻",
        commentary_zh: "",
        news_kind: "industry",
        conference_tag: null,
      });
      expect(
        upgraded.db.get(
          sql`select display_name,bio from scholars where id='extra'`,
        ),
      ).toEqual({ display_name: "Example Author Five", bio: "" });
      expect(
        upgraded.db.get(sql`select source from scholars where id='extra'`),
      ).toEqual({ source: "openalex" });
      expect(
        upgraded.db.get(sql`select affiliation from scholars where id='s'`),
      ).toEqual({ affiliation: "Example Institute One" });
      expect(upgraded.db.all(sql`pragma foreign_key_check`)).toEqual([]);
    } finally {
      upgraded.close();
    }
  }
});

const request = (value: unknown, method = "POST") =>
  new Request("http://localhost", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  });
const context = (openAlexId: string) => ({
  params: Promise.resolve({ openAlexId }),
});

it("creates, edits, reads and permanently deletes a manual scholar and its edges", async () => {
  const result = await create(
    request({ name: "Ada", institution: "A", category: "other" }),
  );
  expect(result.status).toBe(201);
  const { scholar } = await result.json();
  expect(scholar).toMatchObject({
    source: "manual",
    followed: true,
    bio: "",
    openAlexId: expect.stringMatching(/^manual:/),
  });
  const ctx = context(scholar.openAlexId);
  const patch = {
    name: "Ada B",
    institution: "B",
    category: "general",
    bio: "Test",
    homepageUrl: "https://example.org/",
    googleScholarUrl: null,
    githubUrl: "https://github.com/example",
    dblpUrl: "https://dblp.org/pid/foo",
    orcid: "0000-0000-9999-0021",
    followed: false,
  };
  const updated = await edit(request(patch, "PATCH"), ctx);
  expect(updated.status).toBe(200);
  const expected = {
    ...patch,
    orcid: "https://orcid.org/" + patch.orcid,
    manualFields: expect.arrayContaining(Object.keys(patch)),
  };
  const get = new Request("http://localhost");
  expect((await (await detail(get, ctx)).json()).scholar).toMatchObject(
    expected,
  );
  expect(await (await list(get)).json()).toContainEqual(
    expect.objectContaining(expected),
  );
  await create(request({ name: "Sample Coauthor", institution: "", category: "other" }));
  const other = repo.db
    .select()
    .from(scholars)
    .all()
    .find((row) => row.id !== scholar.id)!;
  repo.db
    .insert(scholarEdges)
    .values({
      sourceScholarId: scholar.id,
      targetScholarId: other.id,
      weight: 1,
      sharedWorks: [],
    })
    .run();
  expect(await (await remove(get, ctx)).json()).toEqual({
    ok: true,
    deleted: scholar.openAlexId,
  });
  expect(repo.db.select().from(scholarEdges).all()).toEqual([]);
  expect((await remove(get, ctx)).status).toBe(404);
  expect((await detail(get, ctx)).status).toBe(404);
});

const channel = (id: string) => ({ params: Promise.resolve({ id }) });
it("keeps institutions and proxy prefixes separate and imports cURL cookies without exposing credentials", async () => {
  expect(JSON.stringify(PUBLISHERS)).not.toMatch(/retired_proxy/i);
  for (const [id, institutionName, curlCommand] of [
    [
      "ieee",
      "One",
      "curl 'https://ieeexplore.ieee.org' -H 'Authorization: ignored' -H 'Cookie: sid=secret==; lang=en'",
    ],
    ["acm", "Two", 'curl "https://dl.acm.org" -b "sid=secret==; lang=en"'],
  ]) {
    const response = await configure(
      request({ institutionName, curlCommand }, "PUT"),
      channel(id),
    );
    expect(response.status).toBe(200);
    const state = await response.json();
    expect(state).toMatchObject({ cookieCount: 2, institutionName });
    expect(JSON.stringify(state)).not.toContain("secret");
    expect(statSync(getPublisherSessionPath(id)).mode & 0o777).toBe(0o600);
    expect(readFileSync(getPublisherSessionPath(id), "utf8")).not.toContain(
      "ignored",
    );
  }
  await configure(
    request(
      {
        institutionName: "Two",
        proxyPrefix: "https://proxy.example.org/login?url=",
      },
      "PUT",
    ),
    channel("acm"),
  );
  const result = await publishers().json();
  expect(result.savedInstitutions).toEqual(["One", "Two"]);
  expect(result.detectedBrowsers).toEqual(expect.any(Array));
  expect(
    result.publishers.find((s: { id: string }) => s.id === "wiley")
      .institutionName,
  ).toBe("");
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(readFileSync(getPublisherMetaPath(), "utf8")).not.toContain("secret");
  expect(buildPublisherRequestHeaders("https://dl.acm.org/x")).toEqual({
    headers: { Cookie: "sid=secret==; lang=en" },
    proxiedUrl:
      "https://proxy.example.org/login?url=https%3A%2F%2Fdl.acm.org%2Fx",
  });
  expect(
    buildPublisherRequestHeaders("https://ieeexplore.ieee.org/x").proxiedUrl,
  ).toBeNull();
  expect(
    buildPublisherRequestHeaders("https://proxy.example.org/x").headers,
  ).toEqual({});
  const bad = await configure(
    request({ curlCommand: "curl -H 'Authorization: secret'" }, "PUT"),
    channel("ieee"),
  );
  expect(bad.status).toBe(400);
  expect(await bad.text()).not.toContain("secret");
});
it("keeps the directory and login response readable for an IP-based WebVPN", async () => {
  const loginUrl = "http://127.0.0.1:3216/";
  const proxy = channel("institution_proxy");
  const saved = await configure(
    request({ proxyPrefixUrl: loginUrl }, "PUT"),
    proxy,
  );
  expect(saved.status).toBe(200);
  const directory = await publishers();
  expect(directory.status).toBe(200);
  expect((await directory.json()).publishers).toContainEqual(
    expect.objectContaining({
      id: "institution_proxy",
      loginUrl,
      testUrl: loginUrl,
    }),
  );
  const response = await login(request({}), proxy);
  expect(publisherLoginResponse.parse(await response.json()).loginUrl).toBe(
    loginUrl,
  );
});

it("detects installed browsers in priority order and returns a safe login URL when offline", async () => {
  expect(detectSystemBrowsers("linux", () => false)).toEqual([]);
  expect(
    detectSystemBrowsers(
      "linux",
      (path) => path === "/usr/bin/google-chrome",
    )[0]?.id,
  ).toBe("chrome");
  expect(
    detectSystemBrowsers("win32", (path) => path.endsWith("msedge.exe"))[0]?.id,
  ).toBe("msedge");
  const found = detectSystemBrowsers("darwin", (path) =>
    path.startsWith("/Applications/"),
  );
  expect(found.map((b) => b.id)).toEqual([
    "msedge",
    "chrome",
    "brave",
    "arc",
    "chromium",
  ]);
  for (const mode of ["managed", "default_browser"]) {
    const response = await login(request({ mode }), channel("acm"));
    expect(response.status).toBe(200);
    const result = publisherLoginResponse.parse(await response.json());
    expect(result).toMatchObject({
      mode: "default_browser",
      ok: true,
      loginUrl: "https://dl.acm.org/action/ssostart",
    });
    expect(result.message).not.toMatch(/playwright/i);
  }
});

it("falls back to the OS opener after a launch failure without exposing an error or browser path", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  browserMocks.installed = true;
  browserMocks.persistent.mockRejectedValueOnce(
    new Error("Playwright Chromium missing"),
  );
  browserMocks.open.mockImplementation((...args) => args.at(-1)(null, ""));
  const result = await (await login(request({}), channel("acm"))).json();
  expect(result).toMatchObject({
    ok: true,
    mode: "default_browser",
    status: "browser_opened",
  });
  expect(JSON.stringify(result)).not.toMatch(
    /Playwright|Chromium|executablePath/i,
  );
  expect(browserMocks.persistent).toHaveBeenCalledOnce();
  expect(browserMocks.open.mock.calls[0][1]).toContain(
    "https://dl.acm.org/action/ssostart",
  );
  await login(request({ mode: "default_browser" }), channel("acm"));
  expect(browserMocks.open).toHaveBeenCalledTimes(2);
  expect(browserMocks.persistent).toHaveBeenCalledOnce();
});

function mockManagedLogin() {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  browserMocks.installed = true;
  const page = Object.assign(new EventEmitter(), {
    goto: vi.fn().mockResolvedValue(null),
    bringToFront: vi.fn().mockResolvedValue(undefined),
    url: vi.fn(),
    evaluate: vi.fn(),
  });
  const cookies = [
    ...Array.from({ length: 4 }, (_, i) => ({
      domain: ".acm.org",
      name: "guest" + i,
      value: "initial",
    })),
    { domain: "sso.example.edu", name: "sso", value: "identity-secret" },
  ];
  const pages = [page];
  const context = Object.assign(new EventEmitter(), {
    newPage: vi.fn(),
    pages: () => pages,
    cookies: vi.fn(async () => structuredClone(cookies)),
    close: vi.fn().mockResolvedValue(undefined),
  });
  browserMocks.persistent.mockResolvedValueOnce(context);
  return { context, page, pages, cookies };
}

const scienceDirectOrigin = "https://www.sciencedirect.com";

function mockScienceDirectLogin() {
  const { context, page: identityTab, pages } = mockManagedLogin();
  const publisherTab = Object.assign(new EventEmitter(), {
    goto: vi.fn(),
    bringToFront: vi.fn().mockResolvedValue(undefined),
    url: vi
      .fn()
      .mockReturnValue(scienceDirectOrigin + "/science/article/pii/test"),
    evaluate: vi
      .fn()
      .mockResolvedValue({ signal: "institutional", documentTime: 2 }),
  });
  identityTab.url.mockReturnValue("https://id.elsevier.com/authenticate");
  pages.push(publisherTab);
  context.cookies.mockResolvedValue([
    {
      domain: ".sciencedirect.com",
      name: "sid",
      value: "new",
    },
  ]);
  return { context, identityTab, publisherTab };
}

it("opens a ScienceDirect review tab in the same login without navigating pending SSO", async () => {
  await saveManualPublisherSession("elsevier", { cookieHeader: "sid=old" });
  const original = readFileSync(getPublisherSessionPath("elsevier"), "utf8");
  const { context, page: identityTab, pages } = mockManagedLogin();
  identityTab.url.mockReturnValue("https://sso.example.test/private-fixture");
  const post = (body: object) => login(request(body), channel("elsevier"));
  await post({});
  const startedAt = getPublisherState("elsevier").loginState?.startedAt;
  const reviewTab = Object.assign(new EventEmitter(), {
    url: vi.fn().mockReturnValue(scienceDirectOrigin + "/"),
    goto: vi.fn().mockResolvedValue(null),
    bringToFront: vi.fn().mockResolvedValue(undefined),
    evaluate: vi.fn().mockResolvedValue({ signal: "guest", documentTime: 1 }),
  });
  context.newPage.mockImplementation(async () => {
    pages.push(reviewTab);
    context.emit("page", reviewTab);
    return reviewTab;
  });
  try {
    const initial = await (await publishers()).json();
    expect(
      initial.publishers.find((p: { id: string }) => p.id === "elsevier"),
    ).toMatchObject({ loginState: { scienceDirectTabs: { otherSite: 1 } } });
    expect((await post({ action: "reopen_sciencedirect" })).status).toBe(400);
    expect(
      (
        await post({
          action: "reopen_sciencedirect",
          startedAt: "2020-01-01T00:00:00.000Z",
        })
      ).status,
    ).toBe(409);
    expect(context.newPage).not.toHaveBeenCalled();
    const reopened = await post({ action: "reopen_sciencedirect", startedAt });
    expect(reopened.status).toBe(200);
    expect(await reopened.json()).toMatchObject({ status: "browser_opened" });
    expect(identityTab.goto.mock.calls.map(([url]) => url)).toEqual([
      scienceDirectOrigin + "/",
    ]);
    expect(reviewTab.goto.mock.calls.map(([url]) => url)).toEqual([
      scienceDirectOrigin + "/",
    ]);
    expect(reviewTab.bringToFront).toHaveBeenCalled();
    expect(
      (await post({ action: "reopen_sciencedirect", startedAt })).status,
    ).toBe(200);
    expect(context.newPage).toHaveBeenCalledOnce();
    expect(browserMocks.persistent).toHaveBeenCalledOnce();
    expect(context.close).not.toHaveBeenCalled();
    expect(context.cookies).not.toHaveBeenCalled();
    expect(await publishers().text()).not.toContain("private-fixture");
    expect(getPublisherState("elsevier").loginState).toMatchObject({
      startedAt,
      scienceDirectTabs: { publisher: 1, otherSite: 1 },
    });
    expect(readFileSync(getPublisherSessionPath("elsevier"), "utf8")).toBe(
      original,
    );

    // Returning through the existing SSO tab yields the newest publisher
    // document. The anonymous review tab must not win because it opened last.
    identityTab.url.mockReturnValue(scienceDirectOrigin + "/article");
    identityTab.evaluate.mockResolvedValue({
      signal: "institutional",
      documentTime: 2,
    });
    expect((await post({ action: "complete", startedAt })).status).toBe(200);
    expect(getPublisherState("elsevier")).toMatchObject({
      lastTestReason: "institutional",
      loginState: { status: "saved", startedAt },
    });
  } finally {
    await clearPublisherSession("elsevier");
  }
});

it("retries Elsevier verification in the existing managed window after a challenge", async () => {
  await saveManualPublisherSession("elsevier", { cookieHeader: "sid=old" });
  const original = readFileSync(getPublisherSessionPath("elsevier"), "utf8");
  const { context, identityTab, publisherTab } = mockScienceDirectLogin();
  publisherTab.evaluate.mockResolvedValueOnce({
    signal: "blocked",
    documentTime: 1,
    detail: "challenge_pending",
  });
  const fetcher = vi.fn(async () => new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", fetcher);
  try {
    expect((await login(request({}), channel("elsevier"))).status).toBe(200);
    const startedAt = getPublisherState("elsevier").loginState?.startedAt;
    const complete = () =>
      login(request({ action: "complete", startedAt }), channel("elsevier"));
    const blocked = await complete();
    expect(blocked.status).toBe(409);
    expect(await blocked.text()).toContain("原凭证已保留");
    expect(readFileSync(getPublisherSessionPath("elsevier"), "utf8")).toBe(
      original,
    );
    expect(getPublisherState("elsevier")).toMatchObject({
      lastAttemptReason: "blocked",
      lastAttemptDetail: "challenge_pending",
      loginState: { status: "browser_opened", startedAt },
    });
    expect(context.close).not.toHaveBeenCalled();

    const completeAfterChallenge = await complete();
    expect(completeAfterChallenge.status).toBe(200);
    expect(getPublisherState("elsevier")).toMatchObject({
      hasSession: true,
      lastTestReason: "institutional",
      lastAttemptReason: null,
      lastAttemptDetail: null,
      loginState: { status: "saved" },
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(browserMocks.launch).not.toHaveBeenCalled();
    expect(identityTab.evaluate).not.toHaveBeenCalled();
    expect(context.cookies.mock.calls).toEqual([
      [scienceDirectOrigin + "/"],
      [scienceDirectOrigin + "/"],
    ]);
    expect(
      buildPublisherRequestHeaders(scienceDirectOrigin).headers.Cookie,
    ).toBe("sid=new");
    expect(context.close).toHaveBeenCalledOnce();
  } finally {
    await clearPublisherSession("elsevier");
  }
});

it("opens the ScienceDirect account menu from Folio confirmation", async () => {
  await saveManualPublisherSession("elsevier", { cookieHeader: "sid=old" });
  const { publisherTab, context } = mockScienceDirectLogin();
  const rendered = Promise.withResolvers<unknown>();
  publisherTab.evaluate
    .mockResolvedValueOnce({
      signal: "unknown",
      documentTime: 2,
      detail: "page_loading",
    })
    .mockResolvedValueOnce({
      signal: "unknown",
      documentTime: 2,
      detail: "account_menu_closed",
    })
    .mockResolvedValueOnce({
      signal: "unknown",
      documentTime: 2,
      detail: "account_menu_closed",
    })
    .mockReturnValueOnce(rendered.promise)
    .mockResolvedValue({ signal: "authenticated", documentTime: 2 });
  const post = (body: object) => login(request(body), channel("elsevier"));
  await post({});
  try {
    const checking = post({ action: "complete" });
    await vi.waitFor(() =>
      expect(publisherTab.evaluate).toHaveBeenNthCalledWith(
        3,
        expect.any(Function),
        expect.objectContaining({ openAccountMenuFor: 2 }),
      ),
    );
    expect(context.cookies).not.toHaveBeenCalled();
    expect(
      buildPublisherRequestHeaders(scienceDirectOrigin).headers.Cookie,
    ).toBe("sid=old");
    rendered.resolve({ signal: "authenticated", documentTime: 2 });
    expect((await checking).status).toBe(200);
    expect(getPublisherState("elsevier")).toMatchObject({
      lastTestReason: "authenticated",
    });
  } finally {
    await clearPublisherSession("elsevier");
  }
});

it.each(["publisher_tab_missing", "page_read_failed", "no_visible_proof"])(
  "records the redacted Elsevier diagnosis %s without changing the active session",
  async (detail) => {
    await saveManualPublisherSession("elsevier", { cookieHeader: "sid=old" });
    const { context, publisherTab, identityTab } = mockScienceDirectLogin();
    if (detail === "publisher_tab_missing")
      publisherTab.url.mockReturnValue(
        "https://accounts.example.test/private-path",
      );
    if (detail === "page_read_failed")
      publisherTab.evaluate.mockRejectedValue(new Error("private-text"));
    if (detail === "no_visible_proof") {
      publisherTab.evaluate.mockResolvedValue({
        signal: "unknown",
        documentTime: 2,
        detail,
      });
      identityTab.url.mockReturnValue(scienceDirectOrigin + "/previous");
      identityTab.evaluate.mockResolvedValue({
        signal: "authenticated",
        documentTime: 1,
      });
    }
    const post = (body: object) => login(request(body), channel("elsevier"));
    await post({});
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
    try {
      const checking = post({ action: "complete" });
      await vi.waitFor(() => expect(publisherTab.url).toHaveBeenCalled());
      deadline.abort();
      const result = await checking;
      expect(result.status).toBe(409);
      expect(await result.text()).toContain("原凭证已保留");
      expect(getPublisherState("elsevier")).toMatchObject({
        lastAttemptReason: "unknown",
        lastAttemptDetail: detail,
        loginState: { status: "browser_opened" },
      });
      expect(await publishers().text()).not.toMatch(
        /private-text|private-path/,
      );
      expect(context.cookies).not.toHaveBeenCalled();
      if (detail === "no_visible_proof")
        expect(identityTab.evaluate).toHaveBeenCalled();
      else expect(identityTab.evaluate).not.toHaveBeenCalled();
      expect(
        buildPublisherRequestHeaders(scienceDirectOrigin).headers.Cookie,
      ).toBe("sid=old");
    } finally {
      await clearPublisherSession("elsevier");
    }
  },
);

it.each([
  "timeout",
  "cancel",
  "navigation",
  "same-document navigation",
  "newer tab",
  "sign-out",
  "cookie rotation",
  "missing cookies",
])("does not overwrite the Elsevier session after %s", async (scenario) => {
  await saveManualPublisherSession("elsevier", { cookieHeader: "sid=old" });
  const { context, publisherTab, identityTab } = mockScienceDirectLogin();
  const post = (body: object) => login(request(body), channel("elsevier"));
  await post({});
  const capture = Promise.withResolvers<unknown>();
  const timeout = new AbortController();
  if (scenario === "timeout")
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timeout.signal);
  if (scenario === "cancel" || scenario === "timeout")
    publisherTab.evaluate.mockReturnValueOnce(capture.promise);
  if (scenario === "navigation")
    publisherTab.evaluate
      .mockResolvedValueOnce({ signal: "institutional", documentTime: 2 })
      .mockResolvedValueOnce({ signal: "institutional", documentTime: 3 });
  if (scenario === "same-document navigation")
    context.cookies.mockImplementationOnce(async () => {
      publisherTab.emit("framenavigated", { parentFrame: () => null });
      return [{ domain: ".sciencedirect.com", name: "sid", value: "new" }];
    });
  if (scenario === "newer tab")
    context.cookies.mockImplementationOnce(async () => {
      identityTab.url.mockReturnValue(scienceDirectOrigin + "/");
      identityTab.evaluate.mockResolvedValue({
        signal: "guest",
        documentTime: 3,
      });
      return [{ domain: ".sciencedirect.com", name: "sid", value: "new" }];
    });
  if (scenario === "sign-out")
    publisherTab.evaluate
      .mockResolvedValueOnce({ signal: "institutional", documentTime: 2 })
      .mockResolvedValueOnce({ signal: "guest", documentTime: 2 });
  if (scenario === "cookie rotation")
    context.cookies.mockResolvedValueOnce([
      { domain: ".sciencedirect.com", name: "sid", value: "rotating" },
    ]);
  if (scenario === "missing cookies") context.cookies.mockResolvedValue([]);

  try {
    const checking = post({ action: "complete" });
    await vi.waitFor(() => expect(publisherTab.evaluate).toHaveBeenCalled());
    if (scenario === "cancel") await post({ action: "cancel" });
    if (scenario === "timeout") timeout.abort();
    const result = await checking;
    expect(result.status).toBe(409);
    if (scenario === "timeout")
      expect(await result.text()).toContain("读取登录窗口超时");
    if (["sign-out", "cookie rotation"].includes(scenario))
      expect(getPublisherState("elsevier").lastAttemptDetail).toBe(
        "session_changed",
      );
    expect(
      buildPublisherRequestHeaders(scienceDirectOrigin).headers.Cookie,
    ).toBe("sid=old");
    expect(getPublisherState("elsevier").loginState?.status).toBe(
      scenario === "cancel" ? "closed" : "browser_opened",
    );
    capture.resolve({ signal: "institutional", documentTime: 2 });
  } finally {
    await clearPublisherSession("elsevier");
  }
});

it("uses the isolated initial Edge tab and saves only publisher cookies on explicit completion", async () => {
  const { context, page, cookies } = mockManagedLogin();
  const result = await (
    await login(request({ mode: "managed" }), channel("acm"))
  ).json();
  expect(result).toMatchObject({ mode: "managed", browser: { id: "msedge" } });
  expect(result.browser).not.toHaveProperty("executablePath");
  const profile = join(directory, "publisher-sessions", "profiles", "acm");
  expect(statSync(profile).mode & 0o777).toBe(0o700);
  expect(browserMocks.persistent).toHaveBeenCalledWith(
    profile,
    expect.objectContaining({
      headless: false,
      viewport: null,
      timeout: 15000,
      executablePath: expect.stringMatching(/edge/i),
      ignoreDefaultArgs: ["--enable-automation"],
      args: expect.arrayContaining([
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-sync",
        "--disable-features=msEdgeFRE,EdgeFirstRunExperience",
        "--disable-blink-features=AutomationControlled",
        "--window-size=1280,860",
      ]),
    }),
  );
  expect(context.newPage).not.toHaveBeenCalled();
  expect(page.bringToFront).toHaveBeenCalledOnce();
  expect(page.goto).toHaveBeenCalledWith(
    "https://dl.acm.org/action/ssostart",
    expect.objectContaining({ waitUntil: "domcontentloaded" }),
  );
  expect(getPublisherState("acm").loginState?.status).toBe("browser_opened");
  cookies.push({ domain: ".acm.org", name: "sid", value: "publisher-secret" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("Signed in as Example")),
  );
  const complete = await login(request({ action: "complete" }), channel("acm"));
  expect(complete.status).toBe(200);
  const body = await complete.text();
  expect(body).not.toContain("secret");
  expect(JSON.parse(body)).toMatchObject({ mode: "managed", status: "saved" });
  expect(context.close).toHaveBeenCalledOnce();
  expect(
    (await login(request({ action: "complete" }), channel("acm"))).status,
  ).toBe(409);
  const file = getPublisherSessionPath("acm");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file, "utf8")).not.toContain("identity-secret");
  expect(
    buildPublisherRequestHeaders("https://dl.acm.org/x").headers.Cookie,
  ).toContain("sid=publisher-secret");
  expect(getPublisherState("acm")).toMatchObject({
    hasSession: true,
    lastTestOk: true,
    lastTestReason: "authenticated",
    cookieCount: 5,
  });
  expect(await publishers().text()).not.toContain("secret");
  await clearPublisherSession("acm");
  expect(existsSync(profile)).toBe(false);
  expect(existsSync(file)).toBe(false);
});

it("keeps the sandbox enabled for the managed Edge login", () => {
  const executablePath =
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
  const options = managedLoginLaunchOptions(executablePath);
  expect(options).toEqual({
    executablePath,
    headless: false,
    chromiumSandbox: true,
    viewport: null,
    timeout: 15000,
    ignoreDefaultArgs: ["--enable-automation"],
    args: [
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      "--disable-features=msEdgeFRE,EdgeFirstRunExperience",
      "--disable-blink-features=AutomationControlled",
      "--window-size=1280,860",
    ],
  });
  expect(MANAGED_LOGIN_ARGS).not.toContain("--enable-automation");
  expect(MANAGED_LOGIN_ARGS).toContain(
    "--disable-blink-features=AutomationControlled",
  );
});

it("never saves on close, even when guest cookies changed", async () => {
  const first = mockManagedLogin();
  await login(request({ mode: "managed" }), channel("acm"));
  first.context.emit("close");
  await vi.waitFor(() =>
    expect(getPublisherState("acm").loginState?.status).toBe("closed"),
  );
  expect(getPublisherState("acm").hasSession).toBe(false);
  await saveManualPublisherSession("acm", { cookieHeader: "sid=old" });
  await testPublisherSession("acm", {
    fetchImpl: async () => new Response("Access provided by University"),
  });
  expect(getPublisherState("acm").lastTestOk).toBe(true);
  const second = mockManagedLogin();
  await login(request({ mode: "managed" }), channel("acm"));
  second.cookies[0].value = "new-secret";
  second.context.emit("close");
  expect(getPublisherState("acm")).toMatchObject({
    loginState: { status: "closed" },
    cookieCount: 1,
    lastTestOk: true,
    lastTestReason: "institutional",
  });
  expect(
    buildPublisherRequestHeaders("https://dl.acm.org").headers.Cookie,
  ).toBe("sid=old");
  expect(await publishers().text()).not.toContain("secret");
  await clearPublisherSession("acm");
});

it("recovers from focus failure in the same managed window and cancels without logout", async () => {
  await saveManualPublisherSession("acm", { cookieHeader: "sid=old" });
  const { page, context } = mockManagedLogin();
  const start = () => login(request({ mode: "managed" }), channel("acm"));
  await Promise.all([start(), start()]);
  page.bringToFront.mockRejectedValueOnce(new Error("private-value"));
  const failed = await start();
  expect(failed.status).toBe(409);
  expect(await failed.text()).not.toContain("private-value");
  expect((await start()).status).toBe(200);
  expect(page.bringToFront).toHaveBeenCalledTimes(3);
  expect(browserMocks.persistent).toHaveBeenCalledOnce();
  expect(browserMocks.open).not.toHaveBeenCalled();
  expect(
    (await login(request({ action: "cancel" }), channel("acm"))).status,
  ).toBe(200);
  expect(context.close).toHaveBeenCalledOnce();
  expect(getPublisherState("acm")).toMatchObject({
    hasCookies: true,
    loginState: { status: "closed" },
  });
  await clearPublisherSession("acm");
});

it.each([
  ["Sign in", 200, "guest"],
  ["Signed in as Guest", 200, "guest"],
  ["Sign in for institutional access via your library", 200, "guest"],
  ["Access provided by your institution", 200, "unknown"],
  ["<span hidden>Sign out</span>Sign in", 200, "guest"],
  ["Just a moment", 200, "blocked"],
  ["Sign out", 403, "blocked"],
  [
    "<script>Sign out</script><!--Access provided by Example-->Home",
    200,
    "unknown",
  ],
  ["<div title='Sign out'>Publisher homepage</div>", 200, "unknown"],
  ["error", 500, "unknown"],
  ["timeout", 0, "unknown"],
] as const)(
  "verifies the candidate alone and keeps verified credentials after %s",
  async (text, status, reason) => {
    await saveManualPublisherSession("acm", { cookieHeader: "sid=old" });
    await testPublisherSession("acm", {
      fetchImpl: async () => new Response("Access provided by University"),
    });
    const original = readFileSync(getPublisherSessionPath("acm"), "utf8");
    const { context } = mockManagedLogin();
    await login(request({}), channel("acm"));
    const fetcher = vi.fn<typeof fetch>(async () => {
      if (!status) throw new Error("timeout private-value");
      return new Response(text, { status });
    });
    vi.stubGlobal("fetch", fetcher);
    const result = await login(request({ action: "complete" }), channel("acm"));
    expect(result.status).toBe(409);
    expect(await result.text()).toContain("原凭证已保留");
    const sent = new Headers(fetcher.mock.calls[0][1]?.headers).get("cookie");
    expect(sent).toContain("guest0=initial");
    expect(sent).not.toMatch(/sid=old|identity-secret/);
    expect(context.close).not.toHaveBeenCalled();
    expect(getPublisherState("acm")).toMatchObject({
      lastTestOk: true,
      lastTestReason: "institutional",
      lastAttemptReason: reason,
      loginState: { status: "browser_opened" },
    });
    expect(
      (
        await configure(
          request({ cookieHeader: "sid=private-value" }, "PUT"),
          channel("acm"),
        )
      ).status,
    ).toBe(409);
    expect(readFileSync(getPublisherSessionPath("acm"), "utf8")).toBe(original);
    expect(
      readFileSync(getPublisherMetaPath(), "utf8") +
        (await publishers().text()),
    ).not.toMatch(/private-value|sid=old|guest0|identity-secret/);
    await clearPublisherSession("acm");
  },
);

it.each(["close", "cancel", "logout"])(
  "invalidates in-flight confirmation on %s",
  async (action) => {
    await saveManualPublisherSession("acm", { cookieHeader: "sid=old" });
    const { context } = mockManagedLogin();
    await login(request({}), channel("acm"));
    const pending = Promise.withResolvers<Response>();
    const fetcher = vi.fn(() => pending.promise);
    vi.stubGlobal("fetch", fetcher);
    const complete = () =>
      login(request({ action: "complete" }), channel("acm"));
    const check = complete();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    expect((await complete()).status).toBe(409);
    if (action === "close") context.emit("close");
    else if (action === "cancel")
      await login(request({ action }), channel("acm"));
    else await clearPublisherSession("acm");
    pending.resolve(new Response("Signed in as User"));
    expect((await check).status).toBe(409);
    expect(
      buildPublisherRequestHeaders("https://dl.acm.org").headers.Cookie,
    ).toBe(action === "logout" ? undefined : "sid=old");
    await clearPublisherSession("acm");
  },
);

it("replaces a verified credential only after verifying the new one", async () => {
  await saveManualPublisherSession("acm", { cookieHeader: "sid=old" });
  const { cookies } = mockManagedLogin();
  await login(request({}), channel("acm"));
  cookies.push({ domain: ".acm.org", name: "sid", value: "new-secret" });
  const wait = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>(() => wait.promise);
  vi.stubGlobal("fetch", fetcher);
  const checking = login(request({ action: "complete" }), channel("acm"));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  const current = () =>
    buildPublisherRequestHeaders("https://dl.acm.org").headers.Cookie;
  expect(current()).toBe("sid=old");
  expect(
    new Headers(fetcher.mock.calls[0][1]?.headers).get("cookie"),
  ).toContain("sid=new-secret");
  wait.resolve(new Response("Access provided by University"));
  expect((await checking).status).toBe(200);
  expect(current()).toContain("sid=new-secret");
  expect(getPublisherState("acm")).toMatchObject({
    lastTestReason: "institutional",
    lastAttemptReason: null,
  });
  await clearPublisherSession("acm");
});

it.each([true, false])(
  "reads legacy lastTestOk=%s as unknown without proof",
  async (lastTestOk) => {
    await saveManualPublisherSession("acm", { cookieHeader: "sid=old" });
    const file = getPublisherMetaPath();
    writeFileSync(
      file,
      JSON.stringify({ publishers: { acm: { lastTestOk } } }),
    );
    expect(getPublisherState("acm")).toMatchObject({
      lastTestReason: "unknown",
      lastTestOk: false,
    });
  },
);

it("does not launch a browser in tests or with an injected fetcher, and rejects guest HTTP 200", async () => {
  browserMocks.installed = true;
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  await saveManualPublisherSession("elsevier", {
    cookieHeader: "sid=private-value",
  });
  const denied = vi.fn(async () => new Response("Denied", { status: 403 }));
  vi.stubGlobal("fetch", denied);
  expect(await testPublisherSession("elsevier")).toMatchObject({
    ok: false,
    statusCode: 403,
  });
  vi.stubEnv("NODE_ENV", "production");
  expect(
    await testPublisherSession("elsevier", { fetchImpl: denied }),
  ).toMatchObject({ ok: false, statusCode: 403 });
  const guest = await testPublisherSession("elsevier", {
    fetchImpl: async () => new Response("<h1>Sign in</h1>private-value"),
  });
  expect(guest).toMatchObject({
    ok: false,
    statusCode: 200,
    reason: "guest",
    message: expect.stringContaining("游客"),
  });
  expect(JSON.stringify(guest)).not.toContain("private-value");
  expect(getPublisherState("elsevier").lastTestOk).toBe(false);
  expect(browserMocks.launch).not.toHaveBeenCalled();
});

function mockHeadless(
  status: number,
  text: string,
  url = "https://www.sciencedirect.com/",
) {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  browserMocks.installed = true;
  vi.spyOn(outbound, "resolveOutbound").mockResolvedValue({ address: "8.8.8.8", family: 4 });
  const page = {
    goto: vi.fn(async () => ({ status: () => status })),
    url: () => url,
    title: async () => "Publisher",
    evaluate: vi.fn<() => Promise<unknown>>(async () => text),
    route: vi.fn(async () => undefined),
    unroute: vi.fn(async () => undefined),
    on: vi.fn(),
    off: vi.fn(),
  };
  const addCookies = vi.fn();
  const close = vi.fn(async () => undefined);
  browserMocks.launch.mockResolvedValueOnce({
    newContext: async () => ({ addCookies, newPage: async () => page }),
    close,
  });
  return { page, addCookies, close };
}

it.each([
  [403, 200, "Verify you are human", "/", "blocked"],
  [403, 403, "Access denied by Akamai", "/", "blocked"],
  [401, 200, "Sign in", "/", "guest"],
  [403, 200, "Enter your credentials", "/sso/start", "guest"],
  [403, 200, "Publisher homepage", "/", "blocked"],
  [403, 200, "Sign out", "/", "authenticated"],
  [
    403,
    200,
    "Sign in · Access provided by Example University",
    "/",
    "institutional",
  ],
] as const)(
  "checks HTTP %i with Edge and classifies %i %s at %s",
  async (initial, status, text, path, reason) => {
    const { page, addCookies, close } = mockHeadless(
      status,
      text + " private-value",
      "https://www.sciencedirect.com" + path,
    );
    await saveManualPublisherSession("elsevier", {
      cookieHeader: "sid=private-value",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: initial })),
    );
    const result = await testPublisherSession("elsevier");
    const verified = reason === "authenticated" || reason === "institutional";
    expect(result).toMatchObject({
      ok: verified,
      reason,
      cookieCount: 1,
    });
    expect(JSON.stringify(result)).not.toContain("private-value");
    expect(getPublisherState("elsevier")).toMatchObject({
      lastTestOk: verified,
      lastTestReason: reason,
    });
    expect(browserMocks.launch).toHaveBeenCalledWith(
      expect.objectContaining({ headless: true, timeout: 12000 }),
    );
    expect(page.goto).toHaveBeenCalledWith(
      "https://www.sciencedirect.com/",
      expect.objectContaining({ waitUntil: "domcontentloaded" }),
    );
    expect(addCookies).toHaveBeenCalledWith([
      {
        name: "sid",
        value: "private-value",
        url: "https://www.sciencedirect.com",
      },
    ]);
    expect(close).toHaveBeenCalledOnce();
  },
);

it.each(["application/pdf", "text/html"])(
  "accepts only PDF content in a bounded local browser (%s)",
  async (type) => {
    const { page, close } = mockHeadless(200, "Publisher home");
    const url = "https://www.sciencedirect.com/article.pdf";
    expect(await downloadPublisherPdfInBrowser(url, 100)).toBeNull();
    expect(browserMocks.launch).not.toHaveBeenCalled();
    await saveManualPublisherSession("elsevier", {
      cookieHeader: "sid=private-value",
    });
    const pdf = fixturePdf("Browser download\nExample").toString("utf8");
    page.evaluate
      .mockResolvedValueOnce("Publisher home")
      .mockResolvedValueOnce(type === "application/pdf" ? [Buffer.from(pdf).toString("base64")] : null);
    if (type !== "application/pdf")
      page.goto.mockResolvedValueOnce({ status: () => 200 }).mockRejectedValueOnce(new Error("No accepted PDF navigation"));
    const paper = repo.addPaper(
      paperInput.parse({
        uniqueKey: "doi:10.1000/browser-pdf",
        title: "Browser download",
        authors: ["Example"],
        oaPdfUrl: url,
        externalUrl: url,
      }),
    );
    const denied = vi.fn(
      async () =>
        new Response("Denied", {
          status: 403,
          headers: { "Content-Type": "text/html" },
        }),
    );
    vi.stubGlobal("fetch", denied);
    browserMocks.open.mockImplementation((...args) =>
      args.at(-1)(new Error("No external parser")),
    );
    const download = downloadAndParsePaperPdf(repo, paper.id);
    if (type === "application/pdf") {
      const result = await download;
      expect(result.paper.pdfStatus).toBe("ready");
      expect(readFileSync(result.paper.pdfPath!, "utf8")).toBe(pdf);
    } else {
      await expect(download).rejects.toThrow(PDF_ACCESS_ERROR);
    }
    expect(denied).toHaveBeenCalledOnce();
    expect(browserMocks.launch).toHaveBeenCalledWith(
      expect.objectContaining({ headless: true, timeout: 15000 }),
    );
    expect(close).toHaveBeenCalledOnce();
  },
);

it("records a DOI-only publisher challenge in the browser without requesting PDF bytes", async () => {
  await saveManualPublisherSession("elsevier", {
    cookieHeader: "sid=fixture-only",
  });
  const { page, close } = mockHeadless(403, "Verify you are human");
  const doi = "10.1016/j.example.challenge";
  const paper = repo.addPaper(
    paperInput.parse({
      uniqueKey: `doi:${doi}`,
      title: "A blocked article",
      authors: [],
      doi,
      externalUrl: `https://doi.org/${doi}`,
    }),
  );
  const fetcher = vi.fn(async (url: string) => {
    if (new URL(url).hostname === "api.crossref.org") {
      return Response.json({
        message: { DOI: doi, "alternative-id": ["S1234567890123456"] },
      });
    }
    return new Response("Verify you are human", {
      status: 403,
      headers: { "Content-Type": "text/html" },
    });
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(downloadAndParsePaperPdf(repo, paper.id)).rejects.toThrow(
    PDF_ACCESS_ERROR,
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(page.goto).toHaveBeenCalledOnce();
  expect(page.evaluate).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(repo.getPaper(paper.id)?.pdfPath).toBeNull();
  const job = repo.db.select().from(jobs).get();
  expect(job).toMatchObject({
    status: "failed",
    payload: {
      elsevier: {
        metadata: "crossref",
        httpStatus: 403,
        source: "publisher",
        browser: "landing_blocked",
      },
    },
  });
  expect(JSON.stringify(job)).not.toContain("fixture-only");
});

it("round trips the daily paper and V6 news columns and enforces the harness action contract", () => {
  const row = repo.db
    .insert(dailySerendipity)
    .values({
      day: "2026-12-15",
      discipline: "认知科学",
      title: "Study",
      externalUrl: "https://example.org",
      whyReadZh: "理由",
      crossDomainInsightZh: "启发",
      sharpTakeZh: "锐评",
    })
    .returning()
    .get();
  expect(serendipityPaper.parse(row)).toMatchObject({
    authors: [],
    venue: "",
    year: null,
    savedPaperId: null,
  });
  const news = repo.db
    .insert(newsItemsV6)
    .values({
      day: row.day,
      category: "AI",
      headlineZh: "标题",
      sourceName: "Source",
      sourceUrl: "https://example.org",
      newsKind: "conference",
      commentaryZh: "点评",
      conferenceTag: "ICML 2026",
    })
    .returning()
    .get();
  expect(newsKindSchema.parse(news.newsKind)).toBe("conference");
  expect(news).toMatchObject({
    commentaryZh: "点评",
    conferenceTag: "ICML 2026",
  });
  for (const type of [
    "set_theme",
    "switch_model",
    "navigate",
    "refresh_views",
    "open_url",
  ])
    expect(uiActionSchema.safeParse({ type, payload: { x: 1 } }).success).toBe(
      true,
    );
  expect(
    uiActionSchema.safeParse({ type: "execute", payload: {} }).success,
  ).toBe(false);
});

it("keeps OpenAlex follow/import usable and rejects duplicate or invalid manual inputs", async () => {
  const data = {
    name: "New",
    category: "other",
    institution: "Lab",
    openAlexId: "https://openalex.org/A1234",
  };
  const imported = await follow(
    request({ displayName: "New", affiliation: "Lab" }, "PUT"),
    context("A1234"),
  );
  expect((await imported.json()).scholar).toMatchObject({
    source: "openalex",
    openAlexId: "A1234",
  });
  expect((await create(request(data))).status).toBe(409);
  expect(
    (await create(request({ ...data, homepageUrl: "javascript:alert(1)" })))
      .status,
  ).toBe(400);
  expect((await edit(request({}, "PATCH"), context("A1234"))).status).toBe(400);
  const response = await create(
    request({
      ...data,
      openAlexId: "https://openalex.org/A1235",
      followed: false,
    }),
  );
  expect((await response.json()).scholar).toMatchObject({
    openAlexId: "A1235",
    source: "manual",
    followed: false,
  });
});
