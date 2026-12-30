import {
  chromium,
  expect,
  test,
  type BrowserContext,
  type Worker,
} from "@playwright/test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildFixturePdf } from "../fixtures/reader-pdf";

type ReaderResult = { title: string; pagesCount: number; readerUrl: string };

async function withExtension(
  baseURL: string,
  run: (browser: BrowserContext, worker: Worker) => Promise<void>,
) {
  const temp = await mkdtemp(join(tmpdir(), "folio-connector-mv3-"));
  const extension = join(temp, "extension");
  try {
    await cp(resolve("extensions/folio-connector"), extension, {
      recursive: true,
    });
    const { hostname, port } = new URL(baseURL);
    expect(hostname).toBe("127.0.0.1");
    expect(["", "3210", "13210"]).not.toContain(port);
    await Promise.all(
      ["background.js", "popup.js"].map(async (name) => {
        const script = join(extension, name);
        const content = await readFile(script, "utf8");
        // Fail before launch if either default cannot be redirected to the fixture.
        expect(content.match(/\b13210\b/g), name).toHaveLength(1);
        await writeFile(script, content.replace(/\b13210\b/, port));
      }),
    );
    const browser = await chromium.launchPersistentContext(
      join(temp, "profile"),
      {
        channel: "chromium",
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    try {
      const worker =
        browser.serviceWorkers()[0] ??
        (await browser.waitForEvent("serviceworker"));
      await run(browser, worker);
    } finally {
      await browser.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function sendArticle(worker: Worker, url: string) {
  return worker.evaluate(async (url) => {
    const scope = globalThis as unknown as {
      chrome: {
        tabs: {
          query: (input: { url: string }) => Promise<Array<{ id: number }>>;
        };
        scripting: {
          executeScript: (input: object) => Promise<Array<{ result: unknown }>>;
        };
      };
      importPaper: (paper: unknown) => Promise<
        Partial<ReaderResult> & {
          ok: boolean;
          registered?: boolean;
          pageDownload?: boolean;
          detail?: string;
        }
      >;
    };
    const [tab] = await scope.chrome.tabs.query({ url });
    const [metadata] = await scope.chrome.scripting.executeScript({
      target: { tabId: tab!.id },
      files: ["content.js"],
    });
    return scope.importPaper(metadata!.result);
  }, url);
}

test("unpacked Chromium extension still sends an ordinary arXiv PDF directly", async ({
  baseURL,
  request,
}, testInfo) => {
  await withExtension(baseURL!, async (browser, worker) => {
    const article = "https://arxiv.org/abs/2612.12345";
    const title = "A public arXiv calibration fixture";
    let pdfRequests = 0;
    await browser.route("https://arxiv.org/**", (route) => {
      if (route.request().url() === article) {
        return route.fulfill({
          contentType: "text/html",
          body: `<meta name="citation_title" content="${title}">`,
        });
      }
      pdfRequests++;
      return route.fulfill({
        contentType: "application/pdf",
        body: buildFixturePdf([title, "Second page"]),
      });
    });
    const page = await browser.newPage();
    await page.goto(article);
    const start = performance.now();
    const result = await sendArticle(worker, article);
    await testInfo.attach("direct-send-ms", {
      contentType: "text/plain",
      body: String(Math.round(performance.now() - start)),
    });
    expect(result).toMatchObject({ ok: true, title, pagesCount: 2 });
    expect(pdfRequests).toBe(1);
    expect((await request.get(result.readerUrl!)).status()).toBe(200);
  });
});

test("a completed browser download immediately imports the registered article and persists its reader link", async ({
  baseURL,
  request,
}) => {
  const downloadsDir = process.env.FOLIO_DOWNLOADS_DIR;
  test.skip(!downloadsDir, "Requires a test-owned Folio download directory.");
  const article =
    "https://www.sciencedirect.com/science/article/pii/S0000000026000010";
  const filename = "1-s2.0-S0000000026000010-main.pdf";
  const title =
    "Index Layouts for Reproducible File Search in Shared Archives";
  const doi = "10.5555/example.2026.0001";
  const downloadUrl = "https://pdf.sciencedirectassets.com/" + filename;
  await request.post("/api/publishers/downloads", {
    data: { action: "stop_watch" },
  });
  try {
    await withExtension(baseURL!, async (browser, worker) => {
      let assetRequests = 0;
      await browser.route(article, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<meta name="citation_title" content="${title}">
          <meta name="citation_doi" content="${doi}">
          <a href="${downloadUrl}">Download PDF</a>`,
        }),
      );
      await browser.route(downloadUrl, (route) => {
        assetRequests++;
        return route.fulfill({
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": `attachment; filename=${filename}`,
          },
          body: buildFixturePdf([title, "Second page"]),
        });
      });
      const page = await browser.newPage();
      const cdp = await browser.newCDPSession(page);
      await cdp.send("Browser.setDownloadBehavior", {
        behavior: "allow",
        downloadPath: downloadsDir!,
      });
      await page.goto(article);
      expect(await sendArticle(worker, article)).toMatchObject({
        pageDownload: true,
        registered: true,
      });
      expect(assetRequests).toBe(0);

      await page.getByRole("link", { name: "Download PDF" }).click();
      const readStatus = () =>
        worker.evaluate(
          async (paper) => {
            const scope = globalThis as unknown as {
              downloadState: (
                paper: object,
              ) => Promise<{ result?: ReaderResult } | null>;
            };
            return (await scope.downloadState(paper))?.result ?? null;
          },
          { doi, pageUrl: article },
        );
      await expect.poll(readStatus).toMatchObject({ title, pagesCount: 2 });
      const result = await readStatus();
      expect(result?.readerUrl).toMatch(/^\/reader\/[^/]+$/);
      expect((await request.get(result!.readerUrl)).status()).toBe(200);
      expect(assetRequests).toBe(1);
      const popup = await browser.newPage();
      await page.bringToFront();
      await popup.goto(new URL("popup.html", worker.url()).href);
      await expect(popup.locator("header strong")).toHaveText(
        "openFOLIO Connector",
      );
      await expect(
        popup.locator('header img[src="icons/folio-128.png"]'),
      ).toBeVisible();
      // Extension messages use Chrome's UI language, independent of the
      // Playwright page locale. Check both catalogs and the exact live link.
      const messages = {
        zh_CN: "✅ 已自动入库（共 2 页）· 在 openFOLIO 打开精读 ↗",
        en_US: "Saved automatically (2 pages) · Open in openFOLIO ↗",
      };
      for (const [locale, message] of Object.entries(messages)) {
        const file = resolve("extensions/folio-connector/_locales", locale, "messages.json");
        const catalog = JSON.parse(await readFile(file, "utf8"));
        expect(catalog.savedAutoReader.message.replace("$PAGES$", "2")).toBe(message);
      }
      // On macOS getUILanguage() can differ from the extension's loaded
      // catalog. Require the link and the independent status to agree.
      const status = popup.locator('#connection[data-connected="true"]');
      await expect(status).toHaveText(/^(已连接本机 openFOLIO|Connected to local openFOLIO)$/);
      const name = await status.innerText() === "Connected to local openFOLIO"
        ? messages.en_US : messages.zh_CN;
      await expect(popup.getByRole("link", { name, exact: true })).toHaveAttribute(
        "href", baseURL + result!.readerUrl,
      );
    });
  } finally {
    await request.post("/api/publishers/downloads", {
      data: { action: "start_watch" },
    });
  }
});

test("isolated Folio settings and connector import work across themes and widths", async ({
  page,
  request,
  context,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/settings?tab=publishers");

  const card = page.locator("#publishers");
  await expect(
    card.getByRole("heading", { name: "PDF 获取与浏览器插件" }),
  ).toBeVisible();
  await expect(
    card.getByRole("heading", { name: "openFOLIO Connector（Edge / Chrome）" }),
  ).toBeVisible();
  await expect(card).toContainText("extensions/folio-connector");
  const copy = card.getByRole("button", { name: "复制插件目录路径" });
  await copy.click();
  await expect(card.getByRole("button", { name: "已复制" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
    /extensions\/folio-connector$/,
  );
  await expect(
    card.getByRole("switch", { name: "自动监听下载目录" }),
  ).toBeChecked();
  if (process.env.FOLIO_DOWNLOADS_DIR) {
    await expect(card).toContainText("监听中");
    const watching = card.getByRole("switch", { name: "自动监听下载目录" });
    await watching.click();
    await expect(watching).not.toBeChecked();
    await page.reload();
    await expect(card).toContainText("已关闭");
    await watching.click();
    await expect(watching).toBeChecked();
    await expect(card).toContainText("监听中");
  }
  await expect(
    card.getByRole("button", { name: "立即扫描一次" }),
  ).toBeVisible();
  for (const label of [
    "粘贴 cURL",
    "粘贴 Cookie",
    "用 Microsoft Edge 登录",
    "验证已保存会话",
    "WebVPN 前缀",
  ]) {
    await expect(card).not.toContainText(label);
  }

  const libraryUrl = "https://library.example.org/resources";
  const bookmark = card.getByRole("textbox", { name: "学校图书馆入口网址" });
  await bookmark.fill(libraryUrl);
  await card.getByRole("button", { name: "保存入口" }).click();
  await expect(
    card.getByRole("link", { name: "在浏览器打开 ↗" }),
  ).toHaveAttribute("href", libraryUrl);
  await page.reload();
  await expect(bookmark).toHaveValue(libraryUrl);

  for (const [width, theme] of [
    [1440, "light"],
    [1440, "dark"],
    [1024, "light"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(
      (value) =>
        window.dispatchEvent(
          new CustomEvent("folio:set-theme", { detail: { theme: value } }),
        ),
      theme,
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.locator("kbd")).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width + 2);
    await card.screenshot({
      path: testInfo.outputPath(`pdf-settings-${width}-${theme}.png`),
      animations: "disabled",
    });
  }

  const origin = "chrome-extension://abc";
  const preflight = await request.fetch("/api/connector/import", {
    method: "OPTIONS",
    headers: { Origin: origin, "Access-Control-Request-Method": "POST" },
  });
  expect(preflight.status()).toBe(204);
  expect(preflight.headers()["access-control-allow-origin"]).toBe(origin);
  const title = "Connector PDF reading fixture";
  const response = await request.post("/api/connector/import", {
    headers: { Origin: origin },
    multipart: {
      title,
      doi: "10.1001/folio-connector-e2e",
      sourceUrl: "https://example.org/article",
      file: {
        name: "connector.pdf",
        mimeType: "application/pdf",
        buffer: buildFixturePdf([title, "Second page of the study"]),
      },
    },
  });
  expect(response.status(), await response.text()).toBe(200);
  const imported = await response.json();
  expect(imported).toMatchObject({ ok: true, pagesCount: 2, title });
  expect(imported.readerUrl).toBe(`/reader/${imported.paperId}`);

  await page.goto(imported.readerUrl);
  const firstCanvas = page.locator('[data-pdf-page="1"] canvas');
  await expect(firstCanvas).toBeVisible();
  expect(
    await firstCanvas.evaluate((canvas: HTMLCanvasElement) => canvas.width),
  ).toBeGreaterThan(100);
  await expect(page.locator("kbd")).toHaveCount(0);
  for (const key of ["j", "k", "s", "x"]) {
    await page.keyboard.press(key);
    await expect(page).toHaveURL(new RegExp(imported.readerUrl + "$"));
    await expect(firstCanvas).toBeVisible();
  }
  expect(errors).toEqual([]);
});
