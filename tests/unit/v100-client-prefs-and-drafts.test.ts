import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { GET as getPrefs, PATCH as patchPrefs } from "@/app/api/ui-preferences/route";
import {
  DELETE as deleteDraft,
  GET as getDraft,
  HEAD as headDraft,
  PUT as putDraft,
} from "@/app/api/papers/[id]/notes/draft/route";
import { noteLibraryHeader } from "@/app/api/papers/[id]/notes/contract";
import * as database from "@/server/db";
import { noteScope } from "@/server/db/note-scope";
import { librarySession } from "@/server/library-session";
import {
  CLIENT_PREFS_FILENAME,
  readClientPreferences,
  resetMemoryClientPreferencesForTests,
} from "@/server/ui-preferences";
import {
  flushClientPrefs,
  getClientPref,
  hydrateClientPrefs,
  resetClientPrefsForTests,
  setClientPref,
} from "@/lib/client-prefs";
import {
  formatThemeCookie,
  parseThemeCookieHeader,
  THEME_COOKIE,
} from "@/shared/client-prefs";
import { THEME_INIT_SCRIPT } from "@/components/theme/theme-provider";
import {
  MigrationNoticeBanner,
  resolveWorkspaceBreakpoint,
  SIDEBAR_COLLAPSE_BREAKPOINT,
} from "@/components/layout/workspace";
import { runBackup, updateBackupSettings } from "@/server/backup";
import { renderLocalized } from "./i18n-render";

const ORIGIN = "http://127.0.0.1:41234";

function prefRequest(method: "GET" | "PATCH", body?: unknown, session = librarySession) {
  return new Request(ORIGIN + "/api/ui-preferences", {
    method,
    headers: {
      origin: ORIGIN,
      "X-Library-Session": session,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("P0-2: cross-port UI preferences persistence & of_theme SSR cookie", () => {
  let root: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "folio-ui-prefs-")));
    vi.stubEnv("OPENFOLIO_ORIGINAL_ROOT", root);
    vi.stubEnv("FOLIO_DATA_DIR", root);
    resetMemoryClientPreferencesForTests();
    resetClientPrefsForTests();
  });

  afterEach(() => {
    resetMemoryClientPreferencesForTests();
    resetClientPrefsForTests();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true });
  });

  it("persists allowlisted UI preferences in client-preferences.v1.json, sets of_theme cookie, and rejects unknown keys or stale sessions", async () => {
    expect((await getPrefs(prefRequest("GET", undefined, "stale"))).status).toBe(403);
    expect((await patchPrefs(prefRequest("PATCH", { theme: "dark" }, "stale"))).status).toBe(403);
    // Reject unknown / sensitive fields
    expect(
      (await patchPrefs(prefRequest("PATCH", { apiKey: "sk-secret-12345678" }))).status,
    ).toBe(400);
    expect(
      (await patchPrefs(prefRequest("PATCH", { theme: "dark", extra: true }))).status,
    ).toBe(400);

    const saved = await patchPrefs(
      prefRequest("PATCH", {
        theme: "dark",
        ignoredUpdateVersion: "1.0.0",
        libraryViewMode: "cards",
        readerPaperTone: "original",
        lastHighlightColor: "#93C5FD",
        echoEnabled: false,
        onboardingDismissed: true,
        triageViewMode: "list",
      }),
    );
    expect(saved.status).toBe(200);
    const setCookie = saved.headers.get("set-cookie");
    expect(setCookie).toBe(formatThemeCookie("dark"));
    expect(setCookie).toContain(`${THEME_COOKIE}=dark`);
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("Max-Age=31536000");
    expect(setCookie).toContain("SameSite=Lax");
    expect(parseThemeCookieHeader(`other=1; ${setCookie!.split(";")[0]}`)).toBe("dark");

    // Stored alongside ui-preferences.v1.json without touching Rust's locale file
    const prefsFile = join(root, CLIENT_PREFS_FILENAME);
    expect(existsSync(prefsFile)).toBe(true);
    expect(existsSync(join(root, "ui-preferences.v1.json"))).toBe(false);
    expect(JSON.parse(readFileSync(prefsFile, "utf8"))).toMatchObject({
      version: 1,
      prefs: {
        theme: "dark",
        ignoredUpdateVersion: "1.0.0",
        libraryViewMode: "cards",
        readerPaperTone: "original",
        lastHighlightColor: "#93C5FD",
        echoEnabled: false,
        onboardingDismissed: true,
        triageViewMode: "list",
      },
    });

    // Simulate desktop restart on a completely different port: server GET returns all prefs
    const reloaded = await getPrefs(
      new Request("http://127.0.0.1:59876/api/ui-preferences", {
        headers: {
          origin: "http://127.0.0.1:59876",
          "X-Library-Session": librarySession,
        },
      }),
    );
    expect(reloaded.status).toBe(200);
    expect(await reloaded.json()).toEqual({
      version: 1,
      prefs: {
        theme: "dark",
        ignoredUpdateVersion: "1.0.0",
        libraryViewMode: "cards",
        readerPaperTone: "original",
        lastHighlightColor: "#93C5FD",
        echoEnabled: false,
        onboardingDismissed: true,
        triageViewMode: "list",
      },
    });
    expect(readClientPreferences().theme).toBe("dark");
  });

  it("hydrates client-prefs across simulated random-port restarts with empty localStorage and writes back via debounced PATCH", async () => {
    const storageMap = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
      clear: () => storageMap.clear(),
    };
    const doc = {
      cookie: "",
      documentElement: {
        dataset: { librarySession },
      },
    };
    const listeners = new Map<string, Set<EventListener>>();
    const win = {
      localStorage: mockStorage,
      location: { protocol: "http:" },
      addEventListener: (ev: string, fn: EventListener) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: EventListener) => {
        listeners.get(ev)?.delete(fn);
      },
    };
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/collections" && init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "X-Library-Session": librarySession },
        });
      }
      const req = new Request(ORIGIN + url, init);
      if (req.method === "GET") return getPrefs(req);
      if (req.method === "PATCH") return patchPrefs(req);
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", mockFetch);

    // Session 1 (Port A): user changes preferences
    setClientPref("theme", "dark");
    setClientPref("libraryViewMode", "gallery");
    setClientPref("readerPaperTone", "original");
    setClientPref("lastHighlightColor", "#86EFAC");
    setClientPref("echoEnabled", false);
    setClientPref("ignoredUpdateVersion", "1.2.0");
    setClientPref("onboardingDismissed", true);
    setClientPref("triageViewMode", "list");
    expect(doc.cookie).toContain(`${THEME_COOKIE}=dark`);
    await flushClientPrefs();

    // Session 2 (Port B): localStorage is wiped empty on new random port!
    storageMap.clear();
    doc.cookie = `${THEME_COOKIE}=dark`;
    resetClientPrefsForTests();

    await hydrateClientPrefs({ force: true });
    expect(getClientPref("theme", "light")).toBe("dark");
    expect(getClientPref("libraryViewMode", "compact")).toBe("gallery");
    expect(getClientPref("readerPaperTone", "soft")).toBe("original");
    expect(getClientPref("lastHighlightColor", "#FDE047")).toBe("#86EFAC");
    expect(getClientPref("echoEnabled", true)).toBe(false);
    expect(getClientPref("ignoredUpdateVersion", null)).toBe("1.2.0");
    expect(getClientPref("onboardingDismissed", false)).toBe(true);
    expect(getClientPref("triageViewMode", "swipe")).toBe("list");
  });

  it("THEME_INIT_SCRIPT reads authoritative server/cookie theme over stale reused-port localStorage while preserving fresh E2E localStorage overrides", () => {
    const runInit = (state: {
      storage?: string | null;
      cookie?: string;
      themePref?: string;
      themeSource?: string;
      systemDark?: boolean;
    }) => {
      const dataset: Record<string, string> = {};
      if (state.themePref) dataset.themePref = state.themePref;
      if (state.themeSource) dataset.themeSource = state.themeSource;
      const style: Record<string, string> = {};
      const fn = new Function(
        "localStorage",
        "document",
        "window",
        THEME_INIT_SCRIPT,
      );
      fn(
        { getItem: () => state.storage ?? null },
        {
          cookie: state.cookie ?? "",
          documentElement: { dataset, style },
        },
        {
          matchMedia: () => ({ matches: Boolean(state.systemDark) }),
        },
      );
      return { dataset, style };
    };

    // New random port: empty localStorage, of_theme=dark cookie survives across ports
    expect(runInit({ cookie: "of_theme=dark" })).toEqual({
      dataset: { theme: "dark", themePref: "dark" },
      style: { colorScheme: "dark" },
    });
    // Fallback to explicit non-default SSR data-theme-pref when cookie absent
    expect(runInit({ themePref: "dark" })).toEqual({
      dataset: { theme: "dark", themePref: "dark" },
      style: { colorScheme: "dark" },
    });
    // System theme resolves via matchMedia
    expect(runInit({ cookie: "of_theme=system", systemDark: true })).toEqual({
      dataset: { theme: "dark", themePref: "system" },
      style: { colorScheme: "dark" },
    });
    // Reused old random port: stale localStorage="light" must NOT override cross-port cookie or server theme="dark"
    expect(runInit({ storage: "light", cookie: "of_theme=dark" })).toEqual({
      dataset: { theme: "dark", themePref: "dark" },
      style: { colorScheme: "dark" },
    });
    expect(
      runInit({
        storage: "light",
        themeSource: "server",
        themePref: "dark",
      }),
    ).toEqual({
      dataset: { theme: "dark", themePref: "dark", themeSource: "server" },
      style: { colorScheme: "dark" },
    });
    // Reused old random port: stale localStorage="dark" must NOT override server-persisted "light"
    expect(
      runInit({
        storage: "dark",
        themeSource: "server",
        themePref: "light",
      }),
    ).toEqual({
      dataset: { theme: "light", themePref: "light", themeSource: "server" },
      style: { colorScheme: "light" },
    });
    // Fresh session / E2E init scripts (default SSR light without server source or cookie) still honor localStorage
    expect(runInit({ storage: "dark", themePref: "light" })).toEqual({
      dataset: { theme: "dark", themePref: "dark" },
      style: { colorScheme: "dark" },
    });
    expect(
      runInit({ storage: "system", themePref: "light", systemDark: true }),
    ).toEqual({
      dataset: { theme: "dark", themePref: "system" },
      style: { colorScheme: "dark" },
    });
  });

  it("keeps RootLayout RSC boundary clean by importing theme helpers from shared/client-prefs rather than use-client theme-provider", () => {
    const layoutSrc = readFileSync(
      join(process.cwd(), "src/app/layout.tsx"),
      "utf8",
    );
    expect(layoutSrc).toContain('from "@/shared/client-prefs"');
    expect(layoutSrc).toContain(
      'import { ThemeProvider } from "@/components/theme/theme-provider"',
    );
    expect(layoutSrc).not.toContain("parseThemePreference");
  });
});

describe("P0-2: SQLite note_drafts recovery & backup privacy boundary", () => {
  let root: string;
  let dataDir: string;
  let backupDir: string;
  let repo: database.Repository;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "folio-note-drafts-")));
    dataDir = join(root, "data");
    backupDir = join(root, "cloud");
    vi.stubEnv("FOLIO_DATA_DIR", dataDir);
    vi.stubEnv("FOLIO_DB_PATH", join(dataDir, "app.db"));
    repo = database.openRepository(join(dataDir, "app.db"));
    vi.spyOn(database, "repository").mockReturnValue(repo);
    const now = new Date().toISOString();
    repo.client
      .prepare(
        `INSERT INTO papers (id, unique_key, title, authors_json, external_url, created_at, updated_at)
         VALUES ('paper-1', 'k1', 'Sample Paper', '[]', 'https://example.org/paper-1', ?, ?)`,
      )
      .run(now, now);
  });

  afterEach(() => {
    repo.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it("persists note drafts in SQLite across library restarts, enforces X-Note-Library scope, and scrubs drafts from backups", async () => {
    const scope = noteScope(repo);
    const ctx = { params: Promise.resolve({ id: "paper-1" }) };

    // Initially empty
    const initial = await getDraft(
      new Request(ORIGIN + "/api/papers/paper-1/notes/draft", {
        headers: { [noteLibraryHeader]: scope },
      }),
      ctx,
    );
    expect(initial.status).toBe(200);
    expect(initial.headers.get(noteLibraryHeader)).toBe(scope);
    expect(await initial.json()).toEqual({ draft: null });

    // HEAD probe rejects mismatched library scope with 412
    const badHead = await headDraft(
      new Request(ORIGIN + "/api/papers/paper-1/notes/draft", {
        method: "HEAD",
        headers: { [noteLibraryHeader]: crypto.randomUUID() },
      }),
      ctx,
    );
    expect(badHead.status).toBe(412);

    // PUT persists draft into SQLite
    const saved = await putDraft(
      new Request(ORIGIN + "/api/papers/paper-1/notes/draft", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          markdown: "Unsaved insight across random port restart",
          revision: 1,
          editedAt: 1700000000000,
          libraryScope: scope,
        }),
      }),
      ctx,
    );
    expect(saved.status).toBe(200);

    // Wrong scope cannot overwrite
    const wrongPut = await putDraft(
      new Request(ORIGIN + "/api/papers/paper-1/notes/draft", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          markdown: "Should fail",
          revision: 1,
          libraryScope: crypto.randomUUID(),
        }),
      }),
      ctx,
    );
    expect(wrongPut.status).toBe(412);

    // Simulate desktop restart: close & reopen SQLite repository
    repo.close();
    repo = database.openRepository(join(dataDir, "app.db"));
    vi.spyOn(database, "repository").mockReturnValue(repo);

    const restored = await getDraft(
      new Request("http://127.0.0.1:61001/api/papers/paper-1/notes/draft", {
        headers: { [noteLibraryHeader]: scope },
      }),
      ctx,
    );
    expect(restored.status).toBe(200);
    expect(await restored.json()).toEqual({
      draft: {
        markdown: "Unsaved insight across random port restart",
        revision: 1,
        editedAt: 1700000000000,
      },
    });

    // Verify backup snapshot scrubs uncommitted note_drafts (privacy boundary)
    const { mkdirSync } = await import("node:fs");
    mkdirSync(backupDir, { recursive: true });
    await updateBackupSettings({ targetDir: backupDir });
    const summary = await runBackup();
    const snapshotDb = new Database(
      join(backupDir, "Folio-Backups", "database", summary.snapshot),
      { readonly: true, fileMustExist: true },
    );
    try {
      expect(
        snapshotDb
          .prepare("SELECT COUNT(*) FROM v3_cache WHERE key LIKE 'reader:note-draft:%'")
          .pluck()
          .get(),
      ).toBe(0);
    } finally {
      snapshotDb.close();
    }

    // DELETE cleans up draft after commit
    const removed = await deleteDraft(
      new Request(ORIGIN + "/api/papers/paper-1/notes/draft", {
        method: "DELETE",
        headers: { [noteLibraryHeader]: scope },
      }),
      ctx,
    );
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ deleted: true });
  });
});

describe("P1-6 & P1-5 UI: narrow-window sidebar breakpoint & one-time migration notice banner", () => {
  it("auto-collapses sidebar below 960px (covering 820x580) while keeping 1140px+ and 1440px+ desktop expanded", () => {
    expect(SIDEBAR_COLLAPSE_BREAKPOINT).toBe(960);
    expect(resolveWorkspaceBreakpoint(720)).toBe("phone");
    expect(resolveWorkspaceBreakpoint(820)).toBe("phone");
    expect(resolveWorkspaceBreakpoint(959)).toBe("phone");
    expect(resolveWorkspaceBreakpoint(960)).toBe("desktop");
    expect(resolveWorkspaceBreakpoint(1140)).toBe("desktop");
    expect(resolveWorkspaceBreakpoint(1440)).toBe("desktop");
  });

  it("renders a calm bilingual migration notice banner once and hides it when dismissed", () => {
    const notice = {
      runId: "11111111-1111-4111-8111-111111111111",
      kind: "upgrade" as const,
      clearedReadingPlans: 2,
      pausedWatches: 3,
      preservedTasks: 4,
    };
    const zhHtml = renderLocalized(
      createElement(MigrationNoticeBanner, {
        notice,
        dismissedId: null,
        onDismiss: () => {},
      }),
      "zh-CN",
    );
    expect(zhHtml).toContain("data-migration-notice-banner");
    expect(zhHtml).toContain("已完成跨版本文库迁移");
    expect(zhHtml).toContain("2");
    expect(zhHtml).toContain("3");

    const enHtml = renderLocalized(
      createElement(MigrationNoticeBanner, {
        notice,
        dismissedId: null,
        onDismiss: () => {},
      }),
      "en-US",
    );
    expect(enHtml).toContain("Library migrated to this version");
    expect(enHtml).toContain("2");
    expect(enHtml).toContain("3");

    // Hidden once dismissed for that migration runId
    const dismissedHtml = renderLocalized(
      createElement(MigrationNoticeBanner, {
        notice,
        dismissedId: notice.runId,
        onDismiss: () => {},
      }),
      "zh-CN",
    );
    expect(dismissedHtml).toBe("");
  });
});
