import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Script } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as health,
  OPTIONS as healthOptions,
} from "@/app/api/connector/health/route";
import {
  POST as importPdf,
  OPTIONS as importOptions,
} from "@/app/api/connector/import/route";
import { POST as changeDownloads } from "@/app/api/publishers/downloads/route";
import { openRepository, type Repository } from "@/server/db";
import { MAX_PDF_BYTES } from "@/server/pipeline/pdf";
import {
  getDownloadsBridgeStatus,
  initializeDownloadsWatcher,
  resetDownloadsBridgeForTests,
} from "@/server/publishers/downloads-bridge";
import { paper as paperSchema, paperInput, radarInput } from "@/shared";
import { buildFixturePdf } from "../fixtures/reader-pdf";

let repo: Repository;
let workDir: string;
let downloadsDir: string;

vi.mock("@/server/db", async (original) => ({
  ...(await original<typeof import("@/server/db")>()),
  repository: () => repo,
}));
const revalidate = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "folio-connector-"));
  downloadsDir = join(workDir, "downloads");
  mkdirSync(downloadsDir);
  vi.stubEnv("FOLIO_DATA_DIR", join(workDir, "data"));
  vi.stubEnv("FOLIO_DOWNLOADS_DIR", downloadsDir);
  repo = openRepository(":memory:");
  revalidate.mockClear();
});

afterEach(() => {
  resetDownloadsBridgeForTests();
  repo.close();
  vi.unstubAllEnvs();
  rmSync(workDir, { recursive: true, force: true });
});

const local = "http://127.0.0.1:13210";
const extension = "chrome-extension://abc";
const originalUrl = "https://example.org/paper";
const title = "Evidence for portable file indexes";
const pdf = buildFixturePdf([title, "Second page body"]);

function savedPaper(fields: {
  uniqueKey: string;
  title?: string;
  doi?: string;
}) {
  return repo.addPaper(
    paperInput.parse({
      title,
      authors: [],
      externalUrl: originalUrl,
      ...fields,
      uniqueKey: "title:" + fields.uniqueKey,
    }),
  );
}

function upload(
  fields: Record<string, string> = {},
  bytes = pdf,
  origin = extension,
) {
  const form = new FormData();
  form.set(
    "file",
    new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
    "paper.pdf",
  );
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return importPdf(
    new Request(local + "/api/connector/import", {
      method: "POST",
      headers: { Origin: origin },
      body: form,
    }),
  );
}

describe("connector routes", () => {
  it.each([extension, "extension://abc", local, "http://localhost:13210"])(
    "allows %s and returns health without caching",
    (origin) => {
      savedPaper({ uniqueKey: "pending" });
      const request = new Request(local + "/api/connector/health", {
        headers: { Origin: origin },
      });
      const response = health(request);
      expect(response.headers.get("access-control-allow-origin")).toBe(origin);
      expect(response.headers.get("cache-control")).toBe("no-store");
      return expect(response.json()).resolves.toEqual({
        ok: true,
        app: "folio",
        pendingPaperCount: 1,
        downloadsWatching: false,
        extensionDir: resolve("extensions/folio-connector"),
      });
    },
  );

  it.each([extension, "extension://abc", local, "http://localhost:13210"])(
    "supports preflight on both routes for %s",
    (origin) => {
      const request = new Request(local, {
        method: "OPTIONS",
        headers: { Origin: origin },
      });
      for (const [handler, method] of [
        [healthOptions, "GET"],
        [importOptions, "POST"],
      ] as const) {
        const response = handler(request);
        expect(response.status).toBe(204);
        expect(response.headers.get("access-control-allow-origin")).toBe(
          origin,
        );
        expect(response.headers.get("access-control-allow-methods")).toContain(
          method,
        );
      }
    },
  );

  it.each([
    "https://evil.example",
    "chrome-extension://abc.evil.example",
    "null",
    "http://localhost:32101",
  ])("rejects %s before any upload mutation", async (origin) => {
    expect(
      health(new Request(local, { headers: { Origin: origin } })).status,
    ).toBe(403);
    const preflight = new Request(local, {
      method: "OPTIONS",
      headers: { Origin: origin },
    });
    expect(healthOptions(preflight).status).toBe(403);
    expect(importOptions(preflight).status).toBe(403);
    const response = await upload({ title }, pdf, origin);
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(repo.countPapers()).toBe(0);
  });

  it("rejects import requests without an origin and health requests on a public host", async () => {
    expect(
      (await importPdf(new Request(local, { method: "POST" }))).status,
    ).toBe(403);
    expect(
      health(
        new Request("http://evil.example/api/connector/health", {
          headers: { Origin: extension },
        }),
      ).status,
    ).toBe(403);
  });

  it("rejects malformed files with a plausible PDF header before creating or replacing papers", async () => {
    const existing = savedPaper({ uniqueKey: "explicit" });
    expect((await upload({ paperId: existing.id })).status).toBe(200);
    const previous = repo.getPaper(existing.id);
    const corrupt = Buffer.from("%PDF-1.7\nThis is not a document.\n%%EOF");
    expect((await upload({ title: "A new record" }, corrupt)).status).toBe(400);
    expect((await upload({ paperId: existing.id }, corrupt)).status).toBe(400);
    expect(repo.getPaper(existing.id)).toEqual(previous);
    expect(repo.countPapers()).toBe(1);
  });

  it("bounds the streamed multipart body even without Content-Length", async () => {
    const block = new Uint8Array(1024 * 1024);
    let bytes = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (bytes > MAX_PDF_BYTES + block.length) return controller.close();
        controller.enqueue(block);
        bytes += block.length;
      },
    });
    const request = new Request(local, {
      method: "POST",
      headers: {
        Origin: extension,
        "Content-Type": "multipart/form-data; boundary=test",
      },
      body,
      duplex: "half",
    } as RequestInit);
    expect((await importPdf(request)).status).toBe(413);
    expect(repo.countPapers()).toBe(0);
  });

  it("checks the PDF part's own 50 MiB limit", async () => {
    expect((await upload({}, Buffer.alloc(MAX_PDF_BYTES + 1))).status).toBe(
      413,
    );
  });

  it("prioritizes the explicit paperId over a different DOI match", async () => {
    const explicit = savedPaper({ uniqueKey: "explicit" });
    const other = savedPaper({ uniqueKey: "other", doi: "10.1001/other" });
    const response = await upload({ paperId: explicit.id, doi: other.doi! });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(extension);
    expect(await response.json()).toMatchObject({
      ok: true,
      matched: "paperId",
      paperId: explicit.id,
      pagesCount: 2,
      readerUrl: `/reader/${explicit.id}`,
    });
    expect(repo.getPaper(explicit.id)?.pdfStatus).toBe("ready");
    expect(repo.getPaper(other.id)?.pdfPath).toBeNull();
    expect(revalidate).toHaveBeenCalledWith(`/reader/${explicit.id}`);
    expect(revalidate).toHaveBeenCalledWith("/library");
  });

  it("matches a normalized DOI and falls back when the supplied paperId is missing", async () => {
    const paper = savedPaper({
      uniqueKey: "non-doi-key",
      doi: "https://doi.org/10.1001/MixedCase",
    });
    const response = await upload(
      { paperId: "missing", doi: " DOI:10.1001/mixedcase " },
      pdf,
      "extension://abc",
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      paperId: paper.id,
      matched: "doi",
    });
    expect(repo.getPaper(paper.id)?.pdfStatus).toBe("ready");
  });

  it("promotes a matching radar paper only after the PDF passes validation", async () => {
    const radar = repo.addRadar(
      radarInput.parse({
        uniqueKey: "title:radar-doi",
        doi: "10.1001/Radar",
        title,
        externalUrl: originalUrl,
        authors: ["Author"],
      }),
    );
    const fields = {
      doi: "https://doi.org/10.1001/radar",
      title: "Ignore the supplied title",
    };
    expect(
      (await upload(fields, Buffer.from("%PDF-1.7\ninvalid"))).status,
    ).toBe(400);
    expect(repo.getRadar(radar.id)?.triageStatus).toBe("new");
    expect(repo.countPapers()).toBe(0);
    const response = await upload(fields);
    expect(await response.json()).toMatchObject({
      ok: true,
      matched: "radar",
      title,
    });
    expect(repo.listPapers()).toEqual([
      expect.objectContaining({
        radarItemId: radar.id,
        importance: 2,
        authors: ["Author"],
        pdfStatus: "ready",
      }),
    ]);
    expect(repo.getRadar(radar.id)?.triageStatus).toBe("saved");
  });

  it("matches a unique title after case, compatibility and whitespace normalization", async () => {
    const paper = savedPaper({
      uniqueKey: "title",
      title: "Ｅvidence   for portable file indexes",
    });
    const response = await upload({ title: title.toUpperCase() });
    expect(await response.json()).toMatchObject({
      matched: "title",
      paperId: paper.id,
    });
  });

  it("creates a new paper instead of overwriting either of two existing papers with the same title", async () => {
    const first = savedPaper({ uniqueKey: "first", doi: "10.1001/first" });
    const second = savedPaper({ uniqueKey: "second", doi: "10.1001/second" });
    const response = await upload({
      title,
      doi: "10.1001/new",
      sourceUrl: originalUrl,
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({ matched: "created", title, pagesCount: 2 });
    expect(repo.getPaper(result.paperId)).toMatchObject({
      title,
      doi: "10.1001/new",
      externalUrl: originalUrl,
      importance: 2,
      pdfStatus: "ready",
    });
    expect(repo.getPaper(first.id)?.pdfPath).toBeNull();
    expect(repo.getPaper(second.id)?.pdfPath).toBeNull();
  });

  it("creates a reader-compatible paper without a DOI and reuses the same record on retry", async () => {
    savedPaper({ uniqueKey: "first" });
    savedPaper({ uniqueKey: "second" });
    const first = await (
      await upload({ title, sourceUrl: originalUrl })
    ).json();
    expect(first).toMatchObject({ ok: true, matched: "created" });
    expect(paperSchema.parse(repo.getPaper(first.paperId))).toMatchObject({
      doi: null,
      externalUrl: originalUrl,
      pdfStatus: "ready",
    });
    const second = await (
      await upload({ title, sourceUrl: originalUrl })
    ).json();
    expect(second).toMatchObject({
      ok: true,
      matched: "file",
      paperId: first.paperId,
    });
    expect(repo.countPapers()).toBe(3);
  });
});

describe("downloads watcher", () => {
  // Compare registration and file mtimes on the same filesystem clock.
  beforeEach(() => {
    vi.setSystemTime(statSync(downloadsDir).mtime);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function action(input: object, origin?: string) {
    return changeDownloads(
      new Request(local + "/api/publishers/downloads", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(origin ? { Origin: origin } : {}),
        },
        body: JSON.stringify(input),
      }),
    );
  }

  it("defaults to enabled, keeps the bookmark independent, and persists opt-out across restarts", async () => {
    expect(getDownloadsBridgeStatus(repo)).toMatchObject({
      enabled: true,
      watching: false,
      libraryUrl: "",
    });
    await initializeDownloadsWatcher(repo);
    expect(getDownloadsBridgeStatus(repo).watching).toBe(false);
    expect((await action({ action: "stop_watch" })).status).toBe(200);
    expect(
      (await action({ action: "save_library", libraryUrl: originalUrl }))
        .status,
    ).toBe(200);
    resetDownloadsBridgeForTests();
    expect(getDownloadsBridgeStatus(repo)).toMatchObject({
      enabled: false,
      watching: false,
      libraryUrl: originalUrl,
    });
    expect((await action({ action: "start_watch" })).status).toBe(200);
    expect(getDownloadsBridgeStatus(repo)).toMatchObject({
      enabled: true,
      watching: true,
      libraryUrl: originalUrl,
    });
  });

  it("imports a newly finished matching download and leaves its bytes intact", async () => {
    const paper = savedPaper({ uniqueKey: "automatic-download" });
    expect((await action({ action: "start_watch" })).status).toBe(200);
    const partial = join(downloadsDir, "article.pdf.crdownload");
    const finished = join(downloadsDir, "article.pdf");
    writeFileSync(partial, pdf);
    expect(repo.getPaper(paper.id)?.pdfStatus).toBe("none");
    renameSync(partial, finished);
    // Keep the synthetic rename newer than the watcher even on coarse file systems.
    const downloaded = new Date();
    utimesSync(finished, downloaded, downloaded);
    await vi.waitFor(
      () => {
        expect(getDownloadsBridgeStatus(repo).recentImports).toEqual([
          expect.objectContaining({
            paperId: paper.id,
            matchKind: "title",
            pageCount: 2,
          }),
        ]);
      },
      { timeout: 5000 },
    );
    expect(readFileSync(finished)).toEqual(pdf);
  }, 10000);

  it("uses an exact XMP DOI to promote an uncollected radar PDF and keeps the original", async () => {
    const doi = "10.5555/example.2026.0001";
    const radar = repo.addRadar(
      radarInput.parse({
        title,
        doi,
        uniqueKey: "doi:" + doi,
        authors: ["Fixture Author"],
        externalUrl: originalUrl,
      }),
    );
    const bytes = buildFixturePdf(
      ["Independent first-page text", "Second page"],
      doi,
    );
    const source = join(downloadsDir, "1-s2.0-S0000000026000010-main.pdf");
    expect((await action({ action: "start_watch" })).status).toBe(200);
    // Anchor the simulated rounding to the active watcher, excluding the
    // time to start it when the full suite is running concurrently.
    const roundedTime = new Date(Date.now() - 5);
    writeFileSync(source, bytes);
    utimesSync(source, roundedTime, roundedTime);
    await vi.waitFor(
      () => {
        expect(repo.listPapers()).toEqual([
          expect.objectContaining({
            radarItemId: radar.id,
            pdfStatus: "ready",
            doi,
            importance: 2,
          }),
        ]);
      },
      { timeout: 5000 },
    );
    expect(repo.getRadar(radar.id)?.triageStatus).toBe("saved");
    expect(readFileSync(source)).toEqual(bytes);
  }, 10000);

  it("uses a short-lived extension hint and an exact first-page title for an unseen paper", async () => {
    const doi = "10.5555/example.2026.0001";
    const hint = {
      action: "register-hint",
      title,
      doi,
      sourceUrl: originalUrl,
    };
    const old = join(downloadsDir, "old.pdf");
    writeFileSync(old, pdf);
    utimesSync(old, new Date(0), new Date(Date.now() - 60_000));
    expect((await action(hint, "https://evil.example")).status).toBe(403);
    expect((await action({ action: "stop_watch" }, extension)).status).toBe(
      403,
    );
    const registration = await action(hint, extension);
    expect(registration.status).toBe(200);
    expect(registration.headers.get("access-control-allow-origin")).toBe(
      extension,
    );
    const { expiresAt } = await registration.json();
    expect(Date.parse(expiresAt) - Date.now()).toBe(10 * 60_000);
    writeFileSync(
      join(downloadsDir, "misleading-name.pdf"),
      buildFixturePdf(
        ["Unrelated study title", "Second page"],
        "10.1001/unrelated",
      ),
    );
    await action({ action: "scan" });
    expect(repo.countPapers()).toBe(0);
    writeFileSync(join(downloadsDir, "1-s2.0-S0000000026000010-main.pdf"), pdf);
    vi.setSystemTime(Date.parse(expiresAt) - 1);
    await action({ action: "scan" });
    expect(repo.listPapers()).toEqual([
      expect.objectContaining({
        title,
        doi,
        externalUrl: originalUrl,
        pdfStatus: "ready",
      }),
    ]);
  });

  it("does not use a hint after its ten-minute window expires", async () => {
    const registered = await action(
      { action: "register-hint", title, sourceUrl: originalUrl },
      extension,
    );
    expect(registered.status).toBe(200);
    const { expiresAt } = await registered.json();
    writeFileSync(join(downloadsDir, "1-s2.0-S123-main.pdf"), pdf);
    vi.setSystemTime(Date.parse(expiresAt));
    expect((await action({ action: "scan" })).status).toBe(200);
    expect(repo.countPapers()).toBe(0);
  });

  it("immediately imports only the completed PDF matching the registered PII and title", async () => {
    const doi = "10.5555/example.2026.0001";
    const sourceUrl =
      "https://www.sciencedirect.com/science/article/pii/S0000000026000010";
    const filename = "1-s2.0-S0000000026000010-main.pdf";
    const registration = await action(
      { action: "register-hint", title, doi, sourceUrl },
      extension,
    );
    const { hintId } = await registration.json();
    const scopedScan = (filename: string) =>
      action({ action: "scan", filename, hintId }, extension);
    expect((await scopedScan("../" + filename)).status).toBe(400);
    expect((await scopedScan("/" + filename)).status).toBe(400);

    const other = join(downloadsDir, "1-s2.0-S0000000026000030-main.pdf");
    writeFileSync(other, pdf);
    expect(
      await (await scopedScan("1-s2.0-S0000000026000030-main.pdf")).json(),
    ).toEqual({ ok: true, imported: [] });
    const file = join(downloadsDir, filename);
    writeFileSync(
      file,
      buildFixturePdf([title, "Page two"], "10.1001/unrelated"),
    );
    expect(await (await scopedScan(filename)).json()).toEqual({
      ok: true,
      imported: [],
    });
    writeFileSync(
      file,
      buildFixturePdf(["An unrelated heading about astronomy", "Page two"]),
    );
    expect(await (await scopedScan(filename)).json()).toEqual({
      ok: true,
      imported: [],
    });
    expect(repo.countPapers()).toBe(0);

    writeFileSync(file, pdf);
    const response = await (await scopedScan(filename)).json();
    const paper = repo.listPapers()[0]!;
    expect(paper).toMatchObject({ doi, title, pdfStatus: "ready" });
    expect(response).toEqual({
      ok: true,
      imported: [
        {
          paperId: paper.id,
          title,
          pagesCount: 2,
          readerUrl: `/reader/${paper.id}`,
        },
      ],
    });
    expect(await (await scopedScan(filename)).json()).toEqual(response);
    expect(repo.countPapers()).toBe(1);
    expect(readFileSync(file)).toEqual(pdf);
  });
});

describe("unpacked extension", () => {
  const dir = resolve("extensions/folio-connector");
  it("has a valid MV3 entry point, popup, assets, and parseable JavaScript", () => {
    const manifest = JSON.parse(
      readFileSync(join(dir, "manifest.json"), "utf8"),
    );
    expect(manifest).toMatchObject({
      manifest_version: 3,
      version: "1.0.2",
      permissions: ["activeTab", "scripting", "downloads", "storage"],
      background: { service_worker: "background.js" },
      action: { default_popup: "popup.html" },
    });
    expect(manifest.host_permissions).toContain("http://127.0.0.1/*");
    expect(manifest.host_permissions).toContain("http://localhost/*");
    expect(manifest.host_permissions).toContain("https://*/*");
    expect(manifest.host_permissions).not.toContain("<all_urls>");
    for (const file of ["background.js", "popup.js", "content.js"]) {
      expect(
        () =>
          new Script(readFileSync(join(dir, file), "utf8"), { filename: file }),
      ).not.toThrow();
    }
    expect(
      readFileSync(join(dir, manifest.action.default_popup), "utf8"),
    ).toContain('src="popup.js"');
    for (const file of Object.values(manifest.icons) as string[]) {
      expect(readFileSync(join(dir, file)).subarray(1, 4).toString()).toBe(
        "PNG",
      );
    }
  });

  it.each([
    [
      "https://webvpn.example.org/proxy/science/article/pii/S000000001",
      { citation_pdf_url: "https://www.sciencedirect.com/backup.pdf" },
      "https://webvpn.example.org/proxy/science/article/pii/S000000001/pdfft?isDTMRedir=true&download=true",
    ],
    [
      "https://example.org/article",
      { citation_doi: "10.1001/source", citation_pdf_url: "/paper.pdf" },
      "https://example.org/paper.pdf",
    ],
    [
      "https://www.sciencedirect.com/science/article/pii/S000000001",
      {},
      "https://www.sciencedirect.com/science/article/pii/S000000001/pdfft?isDTMRedir=true&download=true",
    ],
    [
      "https://arxiv.org/abs/2612.12345",
      {},
      "https://arxiv.org/pdf/2612.12345",
    ],
    [
      "https://openreview.net/forum?id=Example",
      {},
      "https://openreview.net/pdf?id=Example",
    ],
    [
      "https://aclanthology.org/2026.acl-long.1.pdf",
      {},
      "https://aclanthology.org/2026.acl-long.1.pdf",
    ],
  ] as const)("finds the PDF for %s", (pageUrl, metadata, pdfUrl) => {
    const script = new Script(readFileSync(join(dir, "content.js"), "utf8"));
    const document = {
      baseURI: pageUrl,
      contentType: "text/html",
      title,
      querySelector(selector: string) {
        const name = selector.match(/name="([^"]+)"/)?.[1];
        const content = name && (metadata as Record<string, string>)[name];
        return content ? { content } : null;
      },
      querySelectorAll: () => [],
    };
    expect(
      script.runInNewContext({ document, location: { href: pageUrl }, URL }),
    ).toMatchObject({
      title,
      pageUrl,
      pdfUrl,
      recognized: true,
    });
  });

  const start = "https://www.sciencedirect.com/science/article/pii/S123/pdfft";
  const asset =
    "https://pdf.sciencedirectassets.com/1-s2.0-S123-main.pdf?token=a&pid=S123";
  const html = (value: string) =>
    new Response(value, { headers: { "Content-Type": "text/html" } });

  function loadWorker(fetch: typeof globalThis.fetch) {
    return new Script(
      readFileSync(join(dir, "background.js"), "utf8") +
        "\n({ fetchPdf, capturePdf })",
    ).runInNewContext({
      URL,
      Blob,
      AbortSignal,
      fetch,
      chrome: {
        runtime: { onMessage: { addListener() {} } },
        downloads: { onChanged: { addListener() {} } },
      },
    }) as {
      fetchPdf: (url: string) => Promise<Blob>;
      capturePdf: (urls: string[]) => Promise<Blob>;
    };
  }

  it("follows an HTML meta refresh to a signed ScienceDirect asset with browser credentials", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        html(
          '<meta content="0;url=https://pdf.sciencedirectassets.com/1-s2.0-S123-main.pdf?token=a&amp;pid=S123" http-equiv="Refresh">',
        ),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array(pdf), {
          headers: { "Content-Type": "application/octet-stream" },
        }),
      );
    const file = await loadWorker(fetch).fetchPdf(start);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(pdf);
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      start,
      asset,
    ]);
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({
      credentials: "include",
      redirect: "follow",
    });
  });

  it("resolves a relative script redirect and decodes a signed JSON-escaped asset URL", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        html('<script>window.location.replace("./interstitial");</script>'),
      )
      .mockResolvedValueOnce(
        html(
          '<script>const download = "https:\\/\\/pdf.sciencedirectassets.com\\/1-s2.0-S123-main.pdf?token=a\\u0026pid=S123";</script>',
        ),
      )
      .mockResolvedValueOnce(new Response(new Uint8Array(pdf)));
    expect((await loadWorker(fetch).fetchPdf(start)).size).toBe(pdf.length);
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      start,
      new URL("./interstitial", start).href,
      asset,
    ]);
  });

  it("tries another PDF candidate after non-PDF content and surfaces the publisher status", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response("not a PDF", {
          headers: { "Content-Type": "application/pdf" },
        }),
      )
      .mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));
    await expect(
      loadWorker(fetch).capturePdf([start, asset]),
    ).rejects.toMatchObject({
      message: expect.stringContaining("尚未登录或被出版商拦截"),
      detail: expect.stringContaining("HTTP 403"),
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    fetch.mockResolvedValueOnce(new Response("no PDF"));
    await expect(loadWorker(fetch).fetchPdf(start)).rejects.toMatchObject({
      message: expect.stringContaining("内容不是 PDF"),
    });
  });

  it("stops before following links from a challenge", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        html(`<div class="cf-turnstile"></div><a href="${asset}">PDF</a>`),
      );
    await expect(
      loadWorker(fetch).capturePdf([start, asset]),
    ).rejects.toMatchObject({ blocked: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
