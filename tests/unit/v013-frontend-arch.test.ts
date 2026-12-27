import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createElement } from "react";
import { renderLocalized as renderToStaticMarkup } from "./i18n-render";
import { afterEach, describe, expect, it, vi } from "vitest";
import { libraryFetch } from "@/components/api";
import { apiContractManifest } from "@/server/api-contract-manifest";
import {
  acquireClipBlobUrl,
  CLIP_IMAGE_LRU_LIMIT,
  getClipImageRuntimeStats,
  observeClipVisibility,
  releaseClipBlobUrl,
  resetClipImageRuntimeForTests,
} from "@/components/clip-image";
import { Feedback } from "@/components/ui/feedback";
import { PanelErrorBoundary } from "@/components/ui/panel-error-boundary";
import GlobalError from "@/app/global-error";
import WorkspaceError from "@/app/(workspace)/error";
import ReaderError from "@/app/reader/[id]/error";
import PresentError from "@/app/present/error";
import { decodeHtmlEntities } from "@/shared/html-entities";

const ROOT = resolve(__dirname, "../..");

function walkFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => full.endsWith(ext))) {
      results.push(full);
    }
  }
  return results.sort();
}

function readRepo(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

afterEach(() => {
  resetClipImageRuntimeForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("v0.13.0 P0-1: unified libraryFetch gateway & zero raw fetch in business components", () => {
  it("contains zero raw fetch( calls in src/components/** outside api.ts", () => {
    const files = walkFiles(resolve(ROOT, "src/components"), [".ts", ".tsx"]);
    const violations: string[] = [];
    const rawFetchRe = /(?<![\w.])(?:window\.|globalThis\.)?fetch\s*\(/;
    const defFetchRe = /\bfunction\s+fetch\b/;

    for (const file of files) {
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      if (rel === "src/components/api.ts") continue;
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (rawFetchRe.test(line) && !defFetchRe.test(line)) {
          violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }

    expect(violations).toEqual([]);
  });

  it("guards all v0.13 protected routes with X-Library-Session and pre-write HEAD probe", async () => {
    vi.stubGlobal("document", {
      documentElement: { dataset: { librarySession: "session-v013" } },
    });
    const send = vi.fn<typeof fetch>(
      async () =>
        new Response(null, {
          status: 200,
          headers: { "X-Library-Session": "session-v013" },
        }),
    );
    vi.stubGlobal("fetch", send);

    // Match the actual server inventory, including aliases and dynamic segments.
    for (const [key, policy] of Object.entries(apiContractManifest)) {
      if (!["browser", "required", "lookup", "view-lookup", "supplied"].includes(policy.library))
        continue;
      const [method, pattern] = key.split(" ");
      const path = pattern.replace(/\[[^/]+?\]/g, "fixture") + "?page=1";
      send.mockClear();
      await libraryFetch(path, { method });
      const write = !["GET", "HEAD"].includes(method);
      expect(send, key).toHaveBeenCalledTimes(write ? 2 : 1);
      if (write) {
        expect(send.mock.calls[0]?.[0], key).toBe("/api/collections");
        expect(send.mock.calls[0]?.[1]?.method, key).toBe("HEAD");
      }
      const [calledUrl, init] = send.mock.calls.at(-1)!;
      expect(calledUrl).toBe(path);
      expect(new Headers(init?.headers).get("X-Library-Session")).toBe(
        "session-v013",
      );
      expect(init?.redirect).toBe("error");
    }

    // Verify stale session probe aborts POST before sending payload
    send.mockClear();
    send.mockResolvedValueOnce(
      new Response(null, {
        status: 200,
        headers: { "X-Library-Session": "other-session" },
      }),
    );
    await expect(
      libraryFetch("/api/tasks", { method: "POST", body: '{"kind":"reading"}' }),
    ).rejects.toThrow("文库已切换");
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[0]).toBe("/api/collections");
  });

  it("consolidates /api/work-items polling into shared useWorkItemsSummary hook", () => {
    for (const rel of [
      "src/components/layout/workspace.tsx",
      "src/components/steward/panel.tsx",
      "src/components/work/work-items-view.tsx",
    ]) {
      const src = readRepo(rel);
      expect(src).toContain("useWorkItemsSummary");
      expect(src).not.toContain('useSWR("/api/work-items"');
    }
  });
});

describe("v0.13.0 P0-2: PDF.js & Canvas memory lifecycle + streaming parallel pane", () => {
  it("resets canvas dimensions and calls pdfPage.cleanup across reader, desk, and gallery", () => {
    for (const rel of [
      "src/components/reader/pdf-page.tsx",
      "src/components/reader/parallel-pane.tsx",
      "src/components/desk/source-page.tsx",
      "src/components/gallery/gallery-api.ts",
    ]) {
      const src = readRepo(rel);
      expect(src, `${rel} must zero canvas width`).toMatch(/\.width\s*=\s*0/);
      expect(src, `${rel} must zero canvas height`).toMatch(/\.height\s*=\s*0/);
    }

    for (const rel of [
      "src/components/reader/pdf-page.tsx",
      "src/components/reader/parallel-pane.tsx",
      "src/components/reader/pdf-viewer.tsx",
      "src/components/desk/source-page.tsx",
    ]) {
      expect(readRepo(rel), `${rel} must call cleanup()`).toContain(".cleanup()");
    }
  });

  it("streams secondary parallel PDFs without arrayBuffer() and uses IntersectionObserver", () => {
    const src = readRepo("src/components/reader/parallel-pane.tsx");
    expect(src).not.toContain("arrayBuffer()");
    expect(src).toContain("new IntersectionObserver");
    expect(src).toContain("loadingTask?.destroy().catch");
    expect(src).toContain("compareAbortRef");
    expect(src).toContain("compareSeqRef");
  });
});

describe("v0.13.0 P0-3: layered Error Boundaries isolate rendering faults", () => {
  it("provides global-error, present/error, and wraps all 9 high-risk sub-panels", () => {
    expect(existsSync(resolve(ROOT, "src/app/global-error.tsx"))).toBe(true);
    expect(existsSync(resolve(ROOT, "src/app/present/error.tsx"))).toBe(true);
    expect(
      existsSync(resolve(ROOT, "src/components/ui/panel-error-boundary.tsx")),
    ).toBe(true);

    expect(readRepo("src/components/layout/workspace.tsx")).toContain(
      'panelName={t("assistantPanel")}',
    );
    expect(readRepo("src/components/layout/workspace.tsx")).toContain(
      'panelName={t("scholarDrawer")}',
    );
    expect(readRepo("src/components/desk/provider.tsx")).toContain(
      'panelName={t("deskPanel")}',
    );
    expect(readRepo("src/components/desk/sheet.tsx")).toContain(
      'panelName={t("canvasPanel")}',
    );
    expect(readRepo("src/components/reader/reader-shell.tsx")).toContain(
      'panelName={t("pdfViewerPanelName")}',
    );
    expect(readRepo("src/components/reader/reader-shell.tsx")).toContain(
      'panelName={t("parallelPanePanelName")}',
    );
    expect(readRepo("src/components/reader/reader-shell.tsx")).toContain(
      'panelName={t("studioNotesTab")}',
    );
    expect(readRepo("src/components/reader/reader-shell.tsx")).toContain(
      'panelName={t("studioAiTab")}',
    );
    expect(readRepo("src/components/gallery/figure-gallery-view.tsx")).toContain(
      'panelName={t("lightboxPanelName")}',
    );
  });

  it("never includes exception text or untrusted digests in recovery screens", () => {
    const marker = "synthetic-private-title";
    const error = Object.assign(new Error(marker), { digest: marker });
    for (const Boundary of [GlobalError, WorkspaceError, ReaderError, PresentError]) {
      const html = renderToStaticMarkup(createElement(Boundary, { error, reset: vi.fn() }));
      expect(html).toContain('role="alert"');
      expect(html).not.toContain(marker);
    }
  });

  it("captures child exceptions cleanly and renders an isolated recovery card", () => {
    const derived = PanelErrorBoundary.getDerivedStateFromError();
    expect(derived).toEqual({ failed: true });

    // Instantiate boundary in error state to verify calm recovery markup
    const boundary = new PanelErrorBoundary({
      panelName: "双文并排副窗",
      children: createElement("div", null, "ok"),
    });
    boundary.state = { failed: true, retryCount: 0 };
    const html = renderToStaticMarkup(boundary.render() as React.ReactElement);
    expect(html).toContain('data-panel-error-boundary="双文并排副窗"');
    expect(html).toContain("重试加载");
    expect(html).toContain("暂时遇到渲染异常");
  });
});

describe("v0.13.0 P0-4 & P2-2: Top-Layer Toast, semantic CSS tokens & Z-Index discipline", () => {
  it("renders Feedback toast region using native popover Top-Layer attributes", () => {
    const html = renderToStaticMarkup(
      createElement(Feedback, null, createElement("div", null, "workspace")),
    );
    expect(html).toContain('popover="manual"');
    expect(html).toContain('data-toast-top-layer="true"');
    expect(readRepo("src/components/ui/feedback.tsx")).toContain("showPopover");
  });

  it("defines semantic z-index, radius, glass, and duration tokens and removes global * theme transition", () => {
    const globals = readRepo("src/app/globals.css");
    for (const token of [
      "--z-sticky:",
      "--z-floating:",
      "--z-popover:",
      "--z-drawer:",
      "--z-modal:",
      "--z-overlay:",
      "--radius-xs:",
      "--radius-sm:",
      "--radius-md:",
      "--radius-lg:",
      "--radius-xl:",
      "--radius-pill:",
      "--glass-subtle:",
      "--glass-panel:",
      "--glass-floating:",
      "--duration-fast:",
      "--duration-base:",
      "--duration-slow:",
    ]) {
      expect(globals).toContain(token);
    }
    expect(globals).not.toContain('html[data-theme-switching="true"] *');
    expect(globals).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("replaces all high arbitrary integer z-index values (>= 10) with semantic tokens", () => {
    const cssFiles = [
      resolve(ROOT, "src/app/globals.css"),
      ...walkFiles(resolve(ROOT, "src/components"), [".css"]),
    ];
    const magicHighZ: string[] = [];
    for (const file of cssFiles) {
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      lines.forEach((line, idx) => {
        const m = /z-index\s*:\s*(\d+)\s*;/.exec(line);
        if (m && Number(m[1]) >= 10) {
          magicHighZ.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(magicHighZ).toEqual([]);
  });
});

describe("v0.13.0 P1: singleton clip observer, LRU blob eviction, dynamic splitting & lightweight html-entities", () => {
  it("does not evict an incoming image when all older clip URLs are still visible", async () => {
    vi.stubGlobal("document", { documentElement: { dataset: { librarySession: "current" } } });
    vi.stubGlobal("fetch", async () => new Response("png", { headers: { "content-type": "image/png" } }));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:visible");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const paths = Array.from({ length: CLIP_IMAGE_LRU_LIMIT + 1 }, (_, i) =>
      `/api/papers/p1/highlights/visible-${i}/image`);
    for (const path of paths) await acquireClipBlobUrl(path);
    expect(revoke).not.toHaveBeenCalled();
    releaseClipBlobUrl(paths[0]);
    expect(revoke).toHaveBeenCalledOnce();
    expect(getClipImageRuntimeStats().cacheSize).toBe(CLIP_IMAGE_LRU_LIMIT);
    for (const path of paths.slice(1)) releaseClipBlobUrl(path);
  });

  it("keeps a shared image request active when just the first consumer leaves", async () => {
    vi.stubGlobal("document", { documentElement: { dataset: { librarySession: "current" } } });
    const reply = Promise.withResolvers<Response>();
    const send = vi.fn<typeof fetch>(() => reply.promise);
    vi.stubGlobal("fetch", send);
    const path = "/api/papers/p1/highlights/shared/image";
    const first = new AbortController();
    const requests = Promise.allSettled([
      acquireClipBlobUrl(path, first.signal), acquireClipBlobUrl(path),
    ]);
    first.abort();
    reply.resolve(new Response("png", { headers: { "content-type": "image/png" } }));
    const result = await requests;
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][1]?.signal?.aborted).toBe(false);
    expect(result.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
    releaseClipBlobUrl(path);
  });

  it("uses 1 shared IntersectionObserver for 150 clip cards and evicts blob URLs beyond LRU limit", async () => {
    let instances = 0;
    class MockObserver {
      constructor() {
        instances += 1;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", MockObserver);

    const stops: Array<() => void> = [];
    for (let i = 0; i < 150; i += 1) {
      stops.push(observeClipVisibility({ id: i } as unknown as Element, () => {}));
    }
    expect(instances).toBe(1);
    expect(getClipImageRuntimeStats().observerCreateCount).toBe(1);
    stops.forEach((stop) => stop());

    // Test LRU eviction above CLIP_IMAGE_LRU_LIMIT (80)
    vi.stubGlobal("document", {
      documentElement: { dataset: { librarySession: "lru-session" } },
    });
    let seq = 0;
    const revoked: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:clip-${++seq}`);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => {
      revoked.push(u);
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Blob(["png"], { type: "image/png" }), { status: 200 })),
    );

    const totalClips = CLIP_IMAGE_LRU_LIMIT + 15;
    for (let i = 0; i < totalClips; i += 1) {
      const src = `/api/papers/p1/highlights/h-${i}/image`;
      await acquireClipBlobUrl(src);
      releaseClipBlobUrl(src);
    }

    expect(getClipImageRuntimeStats().cacheSize).toBeLessThanOrEqual(
      CLIP_IMAGE_LRU_LIMIT,
    );
    expect(revoked.length).toBeGreaterThanOrEqual(15);
  });

  it("eliminates static html-named-entities.json import while decoding full named/numeric entities", () => {
    const src = readRepo("src/shared/html-entities.ts");
    expect(src).not.toMatch(/import\s+.*html-named-entities\.json/);
    expect(
      decodeHtmlEntities("&alpha; &NotEqualTilde; &amp;quot; &#x1F680; &unknown;"),
    ).toBe('α ≂̸ " 🚀 &unknown;');
  });

  it("code-splits heavy workspace, desk, timeline, graph, and lightbox modules with next/dynamic", () => {
    for (const rel of [
      "src/components/layout/workspace.tsx",
      "src/components/desk/provider.tsx",
      "src/components/desk/sheet.tsx",
      "src/components/backfill/backfill-view.tsx",
      "src/components/scholars/scholars-view.tsx",
      "src/components/gallery/figure-gallery-view.tsx",
    ]) {
      expect(readRepo(rel), `${rel} should use next/dynamic`).toContain(
        'from "next/dynamic"',
      );
    }
  });

  it("preserves zero-shortcut redline across new v0.13 modules and preserves /library 3-tab structure", () => {
    const shortcutRe = /(?:⌘|⌥|⌃|⇧|Ctrl\+|Alt\+|Cmd\+|Shift\+|快捷键|<kbd>)/i;
    for (const rel of [
      "src/components/ui/panel-error-boundary.tsx",
      "src/components/ui/use-windowed-slice.ts",
      "src/components/layout/toolbar-portal.tsx",
      "src/components/work/use-work-items-summary.ts",
      "src/app/global-error.tsx",
      "src/app/present/error.tsx",
    ]) {
      expect(readRepo(rel)).not.toMatch(shortcutRe);
    }

    const libSrc = readRepo("src/components/library/library-view.tsx");
    expect(libSrc).toContain('data-library-gallery-tab="true"');
    expect(libSrc).not.toContain("对比矩阵");
    expect(libSrc).not.toContain("证据综合");
  });
});
