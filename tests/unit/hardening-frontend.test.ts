import shellZh from "@/i18n/messages/shell/zh-CN";
import shellEn from "@/i18n/messages/shell/en-US";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { formatHttpErrorMessage, request } from "@/components/api";
import { fetchBackfillTimelineItems } from "@/components/backfill/evolution-timeline";
import { primaryPages } from "@/components/layout/navigation";
import { createRetryableLoader } from "@/components/reader/pdf-viewer";
import { parseRadarFeedMetaHeader } from "@/components/triage/use-radar-pages";

const ROOT = resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("API request() resilience & AbortSignal support", () => {
  const okSchema = z.object({ ok: z.boolean() });

  it("forwards AbortSignal to fetch", async () => {
    const controller = new AbortController();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const res = await request("/api/ping", okSchema, "GET", undefined, {
      signal: controller.signal,
    });
    expect(res).toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/ping",
      expect.objectContaining({ signal: controller.signal }),
    );
  });

  it("returns readable business error instead of SyntaxError on HTML 502 response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("<html><body>502 Bad Gateway</body></html>", {
        status: 502,
        headers: { "Content-Type": "text/html" },
      }),
    );

    let thrown: unknown;
    try {
      await request("/api/papers", okSchema);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(SyntaxError);
    expect((thrown as Error).message).toContain("502");
  });

  it("returns readable business error on empty 500 body", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("", { status: 500 }),
    );

    await expect(request("/api/papers", okSchema)).rejects.toThrow(/500/);
  });

  it("preserves structured API error message for JSON 4xx responses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: "INVALID_INPUT", message: "参数不合法" },
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(request("/api/papers", okSchema)).rejects.toThrow("参数不合法");
  });

  it("returns readable error when 200 OK body is non-JSON", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("plain text", { status: 200 }),
    );

    await expect(request("/api/papers", okSchema)).rejects.toThrow(/无效响应/);
  });

  it("formats HTTP status fallbacks cleanly", () => {
    expect(formatHttpErrorMessage(404)).toContain("不存在");
    expect(formatHttpErrorMessage(403)).toContain("403");
    expect(formatHttpErrorMessage(503)).toContain("503");
  });
});

describe("use-radar-pages X-Folio-Feed-Meta safe parser", () => {
  it("parses valid metadata headers", () => {
    const meta = parseRadarFeedMetaHeader(
      JSON.stringify({
        total: 120,
        lowCount: 18,
        pageSize: 40,
        hasMore: true,
        nextCursor: "cursor-2",
      }),
      40,
    );
    expect(meta).toEqual({
      total: 120,
      lowCount: 18,
      pageSize: 40,
      hasMore: true,
      nextCursor: "cursor-2",
    });
  });

  it("falls back safely when header is missing, malformed, or schema-invalid", () => {
    expect(parseRadarFeedMetaHeader(null, 12)).toMatchObject({
      total: 12,
      lowCount: 0,
      hasMore: false,
      nextCursor: null,
    });
    expect(parseRadarFeedMetaHeader("{not-valid-json", 7)).toMatchObject({
      total: 7,
      hasMore: false,
      nextCursor: null,
    });
    expect(parseRadarFeedMetaHeader(JSON.stringify({ foo: 1 }), 5)).toMatchObject(
      {
        total: 5,
        hasMore: false,
        nextCursor: null,
      },
    );
  });
});

describe("PdfViewer retryable pdf.js loader cache", () => {
  it("clears rejected cache so subsequent retries can succeed", async () => {
    let attempts = 0;
    const load = createRetryableLoader(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("chunk load failed");
      return { ok: true, attempt: attempts };
    });

    await expect(load()).rejects.toThrow("chunk load failed");
    const recovered = await load();
    expect(recovered).toEqual({ ok: true, attempt: 2 });

    // Once resolved, cache is reused without re-invoking loader
    const cached = await load();
    expect(cached).toBe(recovered);
    expect(attempts).toBe(2);
  });
});

describe("EvolutionTimeline lightweight endpoint with 404 fallback", () => {
  it("prefers GET /api/backfill/timeline and accepts compact envelope payloads", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            {
              id: "tl-1",
              title: "Compact Timeline Paper",
              venueId: "v-clim",
              publishedAt: "2024-06-01",
              citationCount: 88,
              aiScore: 91,
              matchedDirectionIds: ["d-kt"],
              triageStatus: "new",
              authors: ["Alice"],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const items = await fetchBackfillTimelineItems(
      "/api/backfill/timeline?year=2024",
      "/api/radar?stream=backfill&year=2024",
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith("/api/backfill/timeline?year=2024");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: "tl-1",
      title: "Compact Timeline Paper",
      citationCount: 88,
      authors: ["Alice"],
      authorProfiles: [],
      matchedScholarIds: [],
    });
  });

  it("falls back smoothly to /api/radar?stream=backfill on 404", async () => {
    const fallbackItem = {
      id: "bf-fallback-1",
      uniqueKey: "doi:10.1000/fb-1",
      venueId: null,
      editionId: null,
      venueFullName: null,
      title: "Fallback Backfill Paper",
      authors: ["Bob"],
      authorProfiles: [],
      abstract: null,
      publishedAt: "2023-05-01",
      doi: "10.1000/fb-1",
      arxivId: null,
      externalUrl: "https://example.org/fb-1",
      oaPdfUrl: null,
      aiScore: 84,
      aiTldr: "Summary",
      aiTransferNote: null,
      matchedDirectionIds: [],
      matchedScholarIds: [],
      citationCount: 42,
      triageStatus: "new",
      fetchedAt: "2026-12-01T00:00:00.000Z",
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify([fallbackItem]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const items = await fetchBackfillTimelineItems(
      "/api/backfill/timeline",
      "/api/radar?stream=backfill",
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe("bf-fallback-1");
  });

  it("surfaces readable error when timeline endpoint fails with 502 HTML", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("<html>502</html>", { status: 502 }),
    );

    await expect(
      fetchBackfillTimelineItems(
        "/api/backfill/timeline",
        "/api/radar?stream=backfill",
      ),
    ).rejects.toThrow(/502/);
  });
});

describe("Frontend hardening invariants & navigation consistency", () => {
  it("unifies /scholars navigation label to 学术洞察 and exposes bilingual /reading-plans sidebar entry", () => {
    const scholarsNav = primaryPages.find((item) => item.path === "/scholars");
    expect(scholarsNav?.name).toBe("scholars");
    expect(shellZh[scholarsNav!.name]).toBe("学术洞察");
    expect(shellEn[scholarsNav!.name]).toBe("Research insights");

    const plansNav = primaryPages.find((item) => item.path === "/reading-plans");
    expect(plansNav?.name).toBe("readingPlans");
    expect(shellZh[plansNav!.name]).toBe("阅读计划");
    expect(shellEn[plansNav!.name]).toBe("Reading Plans");
  });

  it("keys ReaderShell by paperId and provides reader route error boundary", () => {
    const pageSrc = readRepoFile("src/app/reader/[id]/page.tsx");
    expect(pageSrc).toContain("<ReaderShell key={id} paperId={id} libraryScope={libraryScope} />");

    const errSrc = readRepoFile("src/app/reader/[id]/error.tsx");
    expect(errSrc).toContain('"use client"');
    expect(errSrc).toContain("reset()");
    expect(errSrc).toContain("/library");
  });

  it("stabilizes ToastContext value with useCallback and fixes AddScholarModal search deadlock", () => {
    const feedbackSrc = readRepoFile("src/components/ui/feedback.tsx");
    expect(feedbackSrc).toContain("useCallback");
    expect(feedbackSrc).toContain("<ToastContext.Provider value={showToast}>");

    const addModalSrc = readRepoFile(
      "src/components/scholars/add-scholar-modal.tsx",
    );
    expect(addModalSrc).toContain("setSearching(false)");
    expect(addModalSrc).toContain("searchError");
    expect(addModalSrc).toContain("new AbortController()");
  });

  it("guards polling and reader links in PublishersAccessCard", () => {
    const pubSrc = readRepoFile(
      "src/components/settings/publishers-access-card.tsx",
    );
    expect(pubSrc).toContain("latest?.watching ? 5000 : 0");
    expect(pubSrc).toContain("shouldRetryOnError: false");
    expect(pubSrc).toContain('import Link from "next/link"');
    expect(pubSrc).toContain("disabled={busy || !downloads}");
  });

  it("applies WCAG AA contrast fixes in dark and light stylesheets", () => {
    const insightsCss = readRepoFile(
      "src/components/scholars/insights.module.css",
    );
    expect(insightsCss).toMatch(
      /\[data-theme="dark"\]\)\s+\.heat\[data-heat="5"\]\s*\{\s*color:\s*#ffffff;/,
    );

    const globalsCss = readRepoFile("src/app/globals.css");
    expect(globalsCss).toContain("--button: #1a6fd1;");
    expect(globalsCss).not.toContain(".subbar {");
    expect(globalsCss).not.toContain(".settings-header {");

    const swipeCss = readRepoFile("src/components/triage/swipe-feed.module.css");
    expect(swipeCss).not.toContain(".abstractCard {");
    expect(swipeCss).not.toContain(".enrichHint {");
    expect(swipeCss).not.toContain(".venueFull {");
  });
});
