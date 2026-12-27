import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openRepository, type Repository } from "@/server/db";
import { paperInput } from "@/shared";
import {
  classifyAccess,
  hasConcreteInstitutionalProof,
  persistentBackgroundLaunchOptions,
} from "@/server/publishers/browser";
import {
  clearPublisherSession,
  deriveCleanBrowserUserAgent,
  downloadPublisherPdfInBrowser,
  getPublisherState,
  saveManualPublisherSession,
  startInteractivePublisherLogin,
  testPublisherSession,
} from "@/server/publishers/session";
import {
  getDownloadsBridgeStatus,
  resetDownloadsBridgeForTests,
  scanAndImportDownloadedPdfs,
  startDownloadsWatcher,
  stopDownloadsWatcher,
} from "@/server/publishers/downloads-bridge";
import { POST as loginRoute } from "@/app/api/publishers/[id]/login/route";
import { PUT as sessionRoute } from "@/app/api/publishers/[id]/session/route";

const browserMocks = vi.hoisted(() => ({
  installed: false,
  persistent: vi.fn(),
  launch: vi.fn(),
  open: vi.fn(),
}));

vi.mock("node:child_process", async (actual) => {
  const real = await actual<typeof import("node:child_process")>();
  return { ...real, execFile: browserMocks.open };
});

vi.mock("node:fs", async (actual) => {
  const real = await actual<typeof import("node:fs")>();
  return {
    ...real,
    existsSync: (path: Parameters<typeof real.existsSync>[0]) => {
      if (
        typeof path === "string" &&
        /(?:Microsoft Edge|Google Chrome|Brave|Arc|Chromium)/i.test(path)
      ) {
        return browserMocks.installed && /edge/i.test(path);
      }
      return real.existsSync(path);
    },
  };
});

vi.mock("playwright-core", () => ({
  chromium: {
    launchPersistentContext: browserMocks.persistent,
    launch: browserMocks.launch,
  },
}));

function buildPdfWithMetadata(options: {
  titleLines: string[];
  doi?: string;
  pageCount?: number;
}): Buffer {
  const pageCount = options.pageCount ?? 1;
  const xmp = options.doi
    ? `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/">
      <prism:doi>${options.doi}</prism:doi>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`
    : null;

  const esc = (s: string) => s.replace(/[()\\]/g, "\\$&");
  const firstPageStream = [
    "BT",
    "/F1 12 Tf",
    "72 720 Td",
    "16 TL",
    ...options.titleLines.map((line, i) =>
      i === 0 ? `(${esc(line)}) Tj` : `T* (${esc(line)}) Tj`,
    ),
    "T* (Abstract: Synthetic verified publication body text.) Tj",
    "ET",
  ].join("\n");

  const objects: string[] = [];
  const catalogNum = 1;
  const pagesNum = 2;
  const fontNum = 3;
  const metaNum = xmp ? 4 : null;
  let nextNum = xmp ? 5 : 4;

  const pageNums: number[] = [];
  const contentNums: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    pageNums.push(nextNum++);
    contentNums.push(nextNum++);
  }

  objects[catalogNum] =
    `${catalogNum} 0 obj << /Type /Catalog /Pages ${pagesNum} 0 R${
      metaNum ? ` /Metadata ${metaNum} 0 R` : ""
    } >> endobj`;
  objects[pagesNum] =
    `${pagesNum} 0 obj << /Type /Pages /Kids [${pageNums
      .map((n) => `${n} 0 R`)
      .join(" ")}] /Count ${pageCount} >> endobj`;
  objects[fontNum] =
    `${fontNum} 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj`;
  if (metaNum && xmp) {
    objects[metaNum] =
      `${metaNum} 0 obj << /Type /Metadata /Subtype /XML /Length ${Buffer.byteLength(xmp)} >>\nstream\n${xmp}\nendstream\nendobj`;
  }
  for (let i = 0; i < pageCount; i++) {
    const pNum = pageNums[i]!;
    const cNum = contentNums[i]!;
    const stream =
      i === 0
        ? firstPageStream
        : `BT /F1 12 Tf 72 720 Td (Page ${i + 1} content) Tj ET`;
    objects[pNum] =
      `${pNum} 0 obj << /Type /Page /Parent ${pagesNum} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontNum} 0 R >> >> /Contents ${cNum} 0 R >> endobj`;
    objects[cNum] =
      `${cNum} 0 obj << /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream\nendobj`;
  }

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 1; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += objects[i] + "\n";
  }
  const xrefPos = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length} /Root ${catalogNum} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

function jsonRequest(body: unknown, method = "POST") {
  return new Request("http://127.0.0.1:13210/api/publishers/elsevier/test", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const elsevierCtx = { params: Promise.resolve({ id: "elsevier" }) };

let workDir: string;
let repo: Repository;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "folio-publisher-neon-"));
  vi.stubEnv("FOLIO_DATA_DIR", workDir);
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  browserMocks.installed = false;
  browserMocks.persistent.mockReset();
  browserMocks.launch.mockReset();
  browserMocks.open.mockReset();
  repo = openRepository(join(workDir, "app.db"));
  resetDownloadsBridgeForTests();
});

afterEach(async () => {
  resetDownloadsBridgeForTests();
  await clearPublisherSession("elsevier").catch(() => undefined);
  repo.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(workDir, { recursive: true, force: true });
});

describe("institutional access proof recognition", () => {
  it.each([
    "Example University Institutional Access",
    "Brought to you by Example University",
    "Access through Example University",
    "MIT Libraries Institutional Access",
    "Access provided by Example University",
    "Access granted by Peking University",
    "You have institutional access",
    "由示例大学提供机构访问权限",
    "Sign in · Example University Institutional Access",
  ])("recognizes concrete institutional proof: %s", (text) => {
    expect(hasConcreteInstitutionalProof(text)).toBe(true);
    expect(
      classifyAccess(200, "https://www.sciencedirect.com/", text, 3),
    ).toMatchObject({ ok: true, reason: "institutional" });
  });

  it.each([
    "Access provided by your institution",
    "Access granted by an institution",
    "Access provided by the institution",
    "Brought to you by your institution",
    "Access through your institution",
    "Access through an institution",
    "Sign in for institutional access via your library",
    "Check institutional access",
    "Get institutional access",
    "Institutional access",
    "No institutional access",
    "Without institutional access",
    "Sample Institution…",
  ])("rejects generic or non-proof institutional text: %s", (text) => {
    expect(hasConcreteInstitutionalProof(text)).toBe(false);
  });

  it("classifies Cloudflare hard-block body text as blocked, never guest or no-subscription", () => {
    const res = classifyAccess(
      200,
      "https://www.sciencedirect.com/",
      "There was a problem providing the content you requested Please contact our support team",
      2,
    );
    expect(res).toMatchObject({ ok: false, reason: "blocked" });
  });
});

describe("per-publisher institutional portal URL support", () => {
  it("persists portalUrl, opens managed login at portalUrl, supports open_portal, and rejects invalid URLs", async () => {
    browserMocks.installed = true;
    const portal = "https://library.example.org/resources";

    const badScheme = await sessionRoute(
      jsonRequest({ portalUrl: "javascript:alert(1)" }, "PUT"),
      elsevierCtx,
    );
    expect(badScheme.status).toBe(400);

    const badCreds = await sessionRoute(
      jsonRequest({ portalUrl: "https://user:pass@library.example.org/" }, "PUT"),
      elsevierCtx,
    );
    expect(badCreds.status).toBe(400);

    const saved = await sessionRoute(
      jsonRequest(
        { institutionName: "示例大学", portalUrl: portal },
        "PUT",
      ),
      elsevierCtx,
    );
    expect(saved.status).toBe(200);
    expect(getPublisherState("elsevier")).toMatchObject({
      institutionName: "示例大学",
      portalUrl: portal,
      loginUrl: "https://www.sciencedirect.com/",
    });

    const makePage = (url = portal) =>
      Object.assign(new EventEmitter(), {
        goto: vi.fn().mockResolvedValue(null),
        bringToFront: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
        url: vi.fn().mockReturnValue(url),
      });
    const pages: Array<ReturnType<typeof makePage>> = [];
    const initialPage = makePage(portal);
    pages.push(initialPage);
    const context = Object.assign(new EventEmitter(), {
      pages: () => pages,
      newPage: vi.fn(async () => {
        const next = makePage("about:blank");
        pages.push(next);
        return next;
      }),
      cookies: vi.fn(async () => []),
      close: vi.fn().mockResolvedValue(undefined),
    });
    browserMocks.persistent.mockResolvedValueOnce(context);

    const started = await loginRoute(jsonRequest({ mode: "managed" }), elsevierCtx);
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({
      mode: "managed",
      status: "browser_opened",
      loginUrl: portal,
    });
    expect(initialPage.goto).toHaveBeenCalledWith(
      portal,
      expect.objectContaining({ waitUntil: "domcontentloaded" }),
    );

    const startedAt = getPublisherState("elsevier").loginState?.startedAt;
    const reopenedPortal = await loginRoute(
      jsonRequest({ action: "open_portal", startedAt }),
      elsevierCtx,
    );
    expect(reopenedPortal.status).toBe(200);
    expect(context.newPage).toHaveBeenCalledOnce();
    expect(pages[1]?.goto).toHaveBeenCalledWith(
      portal,
      expect.objectContaining({ waitUntil: "domcontentloaded" }),
    );

    await loginRoute(jsonRequest({ action: "cancel", startedAt }), elsevierCtx);

    const cleared = await sessionRoute(
      jsonRequest({ portalUrl: "" }, "PUT"),
      elsevierCtx,
    );
    expect(cleared.status).toBe(200);
    expect(getPublisherState("elsevier").portalUrl).toBeNull();
  });
});

describe("persistent profile reuse and clean Edge UA", () => {
  it("builds persistent background launch options with --headless=new, sandbox, downloads, and clean UA", () => {
    const ua =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0";
    const opts = persistentBackgroundLaunchOptions(
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      ua,
    );
    expect(opts).toMatchObject({
      headless: false,
      chromiumSandbox: true,
      acceptDownloads: true,
      userAgent: ua,
      ignoreDefaultArgs: ["--enable-automation"],
    });
    expect(opts.args).toContain("--headless=new");
    expect(opts.args).toContain("--disable-blink-features=AutomationControlled");
    expect(
      deriveCleanBrowserUserAgent(
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "Mozilla/5.0 HeadlessChrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0",
      ),
    ).toBe("Mozilla/5.0 Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0");
  });

  it("reuses the persistent profile for testPublisherSession and downloadPublisherPdfInBrowser after browser login", async () => {
    browserMocks.installed = true;
    const cleanUa =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0";

    // Step 1: Complete interactive browser login so profile & method="browser" exist.
    const publisherTab = Object.assign(new EventEmitter(), {
      goto: vi.fn().mockResolvedValue(null),
      bringToFront: vi.fn().mockResolvedValue(undefined),
      url: vi.fn().mockReturnValue("https://www.sciencedirect.com/"),
      evaluate: vi.fn().mockResolvedValue({
        signal: "institutional",
        documentTime: 10,
        userAgent: cleanUa,
      }),
    });
    const loginContext = Object.assign(new EventEmitter(), {
      pages: () => [publisherTab],
      newPage: vi.fn(),
      cookies: vi.fn(async () => [
        { domain: ".sciencedirect.com", name: "sd_sess", value: "active" },
      ]),
      close: vi.fn().mockResolvedValue(undefined),
    });
    browserMocks.persistent.mockResolvedValueOnce(loginContext);
    await startInteractivePublisherLogin("elsevier", "managed");
    const complete = await loginRoute(
      jsonRequest({ action: "complete" }),
      elsevierCtx,
    );
    expect(complete.status).toBe(200);

    // Step 2: testPublisherSession in production mode gets 403 on Node fetch -> reuses persistent profile!
    vi.stubEnv("NODE_ENV", "production");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Denied", { status: 403 })),
    );
    const bgPage = {
      goto: vi.fn(async () => ({ status: () => 200 })),
      url: () => "https://www.sciencedirect.com/",
      title: async () => "ScienceDirect",
      evaluate: vi.fn(async () => ({
        signal: "institutional",
        documentTime: 20,
        userAgent: cleanUa,
      })),
    };
    const bgClose = vi.fn().mockResolvedValue(undefined);
    browserMocks.persistent.mockResolvedValueOnce({
      pages: () => [bgPage],
      newPage: vi.fn(),
      close: bgClose,
    });

    const tested = await testPublisherSession("elsevier");
    expect(tested).toMatchObject({ ok: true, reason: "institutional" });
    expect(browserMocks.launch).not.toHaveBeenCalled();
    expect(browserMocks.persistent).toHaveBeenCalledTimes(2);
    expect(browserMocks.persistent).toHaveBeenLastCalledWith(
      join(workDir, "publisher-sessions", "profiles", "elsevier"),
      expect.objectContaining({
        headless: false,
        acceptDownloads: true,
        userAgent: cleanUa,
        ignoreDefaultArgs: ["--enable-automation"],
        args: expect.arrayContaining([
          "--headless=new",
          "--disable-blink-features=AutomationControlled",
        ]),
      }),
    );
    expect(bgClose).toHaveBeenCalledOnce();
  });

  it("reuses a temporary tab inside an open managed browser for PDF download without locking the profile", async () => {
    browserMocks.installed = true;
    const pdfBytes = buildPdfWithMetadata({
      titleLines: ["Live Tab Download"],
      doi: "10.5555/example.2026.0002",
    });
    const loginTab = Object.assign(new EventEmitter(), {
      goto: vi.fn().mockResolvedValue(null),
      bringToFront: vi.fn().mockResolvedValue(undefined),
      url: vi.fn().mockReturnValue("https://www.sciencedirect.com/"),
    });
    const tempTab = Object.assign(new EventEmitter(), {
      route: vi.fn().mockResolvedValue(undefined),
      goto: vi.fn(async () => ({ status: () => 200 })),
      url: vi.fn().mockReturnValue("https://www.sciencedirect.com/"),
      title: vi.fn().mockResolvedValue("ScienceDirect"),
      evaluate: vi
        .fn()
        .mockResolvedValueOnce("Example University Institutional Access")
        .mockResolvedValueOnce([pdfBytes.toString("base64")]),
      close: vi.fn().mockResolvedValue(undefined),
    });
    const activeContext = Object.assign(new EventEmitter(), {
      pages: () => [loginTab],
      newPage: vi.fn().mockResolvedValue(tempTab),
      cookies: vi.fn(async () => []),
      close: vi.fn().mockResolvedValue(undefined),
    });
    browserMocks.persistent.mockResolvedValueOnce(activeContext);
    await startInteractivePublisherLogin("elsevier", "managed");

    const stages: string[] = [];
    const bytes = await downloadPublisherPdfInBrowser(
      "https://www.sciencedirect.com/science/article/pii/S000000002600002X/pdfft",
      5 * 1024 * 1024,
      (stage) => stages.push(stage),
    );
    expect(bytes?.equals(pdfBytes)).toBe(true);
    expect(stages).toEqual(["launching", "started", "pdf_received"]);
    expect(tempTab.close).toHaveBeenCalledOnce();
    expect(activeContext.close).not.toHaveBeenCalled();
    expect(browserMocks.launch).not.toHaveBeenCalled();
  });
});

describe("local downloads auto-match and verified PDF import bridge", () => {
  beforeEach(() => {
    vi.setSystemTime(statSync(workDir).mtime);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("imports a strictly verified DOI-matched fixture PDF, skips mismatched/partial files, and preserves original files", async () => {
    const downloadsDir = join(workDir, "downloads");
    mkdirSync(downloadsDir, { recursive: true });

    const archiveDoi = "10.5555/example.2026.0002";
    const archiveTitle =
      "Portable Metadata Indexes for Reproducible Archive Searches";
    const archivePaper = repo.addPaper(
      paperInput.parse({
        uniqueKey: `doi:${archiveDoi}`,
        title: archiveTitle,
        authors: ["Author A"],
        doi: archiveDoi,
        externalUrl: `https://doi.org/${archiveDoi}`,
      }),
    );

    const titleOnlyPaper = repo.addPaper(
      paperInput.parse({
        uniqueKey: "title:unique-title-only-paper",
        title: "Comparing Storage Formats for Large Image Collections",
        authors: ["Author B"],
        externalUrl: "https://example.org/storage",
      }),
    );

    // 1. Synthetic 3-page fixture PDF with DOI metadata
    const archiveFile = join(downloadsDir, "1-s2.0-S000000002600002X-main.pdf");
    writeFileSync(
      archiveFile,
      buildPdfWithMetadata({
        titleLines: [
          "Portable Metadata Indexes",
          "for Reproducible Archive Searches",
        ],
        doi: archiveDoi,
        pageCount: 3,
      }),
    );

    // 2. Title-only matching PDF (no DOI metadata)
    const titleFile = join(downloadsDir, "storage-formats.pdf");
    writeFileSync(
      titleFile,
      buildPdfWithMetadata({
        titleLines: [
          "Comparing Storage Formats for",
          "Large Image Collections",
        ],
        pageCount: 2,
      }),
    );

    // 3. Unrelated PDF (must be skipped, never attached!)
    writeFileSync(
      join(downloadsDir, "unrelated-paper.pdf"),
      buildPdfWithMetadata({
        titleLines: ["Completely Unrelated Quantum Chemistry Study"],
        doi: "10.1016/j.other.2026.999999",
      }),
    );

    // 4. Incomplete browser download & non-PDF files (must be ignored!)
    writeFileSync(
      join(downloadsDir, "in-progress.pdf.crdownload"),
      "%PDF-1.4\npartial",
    );
    writeFileSync(join(downloadsDir, "fake.pdf"), "<html>not a pdf</html>");

    // Disable external pdftotext in this test so builtin parser is deterministic
    browserMocks.open.mockImplementation((...args: unknown[]) => {
      const cb = args.at(-1);
      if (typeof cb === "function") cb(new Error("no pdftotext"));
    });

    const result = await scanAndImportDownloadedPdfs(repo, {
      dir: downloadsDir,
      forceRescan: true,
    });

    expect(result.ok).toBe(true);
    expect(result.imported).toHaveLength(2);
    expect(result.imported).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          paperId: archivePaper.id,
          doi: archiveDoi,
          fileName: "1-s2.0-S000000002600002X-main.pdf",
          pageCount: 3,
          matchKind: "doi",
        }),
        expect.objectContaining({
          paperId: titleOnlyPaper.id,
          fileName: "storage-formats.pdf",
          pageCount: 2,
          matchKind: "title",
        }),
      ]),
    );

    const updatedArchive = repo.getPaper(archivePaper.id)!;
    expect(updatedArchive.pdfStatus).toBe("ready");
    expect(updatedArchive.pdfPath).toBeTruthy();
    expect(existsSync(updatedArchive.pdfPath!)).toBe(true);
    expect(updatedArchive.metadata.pdfBrowserMatch).toBe("doi");
    expect(updatedArchive.metadata.pageCount).toBe(3);

    // Original files in ~/Downloads are never deleted or modified.
    expect(existsSync(archiveFile)).toBe(true);
    expect(existsSync(titleFile)).toBe(true);

    // Status reflects 0 pending papers and recent imports.
    const status = getDownloadsBridgeStatus(repo, downloadsDir);
    expect(status.pendingPaperCount).toBe(0);
    expect(status.recentImports).toHaveLength(2);

    // Watcher starts and stops cleanly.
    const watchRes = await startDownloadsWatcher(repo, { dir: downloadsDir });
    expect(watchRes.status.watching).toBe(true);
    const stopped = stopDownloadsWatcher();
    expect(stopped.watching).toBe(false);
  });

  it("refuses to import when two pending papers share an identical title", async () => {
    const downloadsDir = join(workDir, "downloads-ambig");
    mkdirSync(downloadsDir, { recursive: true });

    const duplicateTitle = "Ambiguous Shared Title Across Two Pending Records";
    const p1 = repo.addPaper(
      paperInput.parse({
        uniqueKey: "title:dup-1",
        title: duplicateTitle,
        authors: ["A"],
        externalUrl: "https://example.org/1",
      }),
    );
    const p2 = repo.addPaper(
      paperInput.parse({
        uniqueKey: "title:dup-2",
        title: duplicateTitle,
        authors: ["B"],
        externalUrl: "https://example.org/2",
      }),
    );

    writeFileSync(
      join(downloadsDir, "ambiguous.pdf"),
      buildPdfWithMetadata({ titleLines: [duplicateTitle] }),
    );

    const result = await scanAndImportDownloadedPdfs(repo, {
      dir: downloadsDir,
      forceRescan: true,
    });
    expect(result.imported).toHaveLength(0);
    expect(repo.getPaper(p1.id)?.pdfPath).toBeNull();
    expect(repo.getPaper(p2.id)?.pdfPath).toBeNull();
  });
});

describe("saveManualPublisherSession preserves portalUrl across updates", () => {
  it("keeps portalUrl when updating institutionName or cookies", async () => {
    await saveManualPublisherSession("elsevier", {
      portalUrl: "https://library.example.org/resources",
    });
    await saveManualPublisherSession("elsevier", {
      institutionName: "示例大学",
    });
    expect(getPublisherState("elsevier")).toMatchObject({
      institutionName: "示例大学",
      portalUrl: "https://library.example.org/resources",
    });
  });
});
