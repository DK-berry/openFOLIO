/* global chrome */
function msg(key, fallback, substitutions) {
  const value =
    typeof chrome !== "undefined" &&
    chrome.i18n &&
    typeof chrome.i18n.getMessage === "function"
      ? chrome.i18n.getMessage(key, substitutions)
      : "";
  if (value) return value;
  if (!substitutions) return fallback;
  const list = Array.isArray(substitutions) ? substitutions : [substitutions];
  return fallback.replace(/\$(\d+)/g, (_, idx) => String(list[Number(idx) - 1] ?? ""));
}

async function folioFetch(path, options) {
  const { folioPair } = await chrome.storage.session.get("folioPair");
  const [port, code] = folioPair?.split(".") ?? ["13210"];
  const headers = new Headers(options.headers);
  if (code) headers.set("X-Folio-Connector", code);
  return fetch("http://127.0.0.1:" + port + path, {
    ...options,
    headers,
    redirect: "error",
  });
}
const MAX_PDF_BYTES = 50 * 1024 * 1024;
const MAX_HTML_BYTES = 512 * 1024;
const ASSET_ORIGIN = "https://pdf.sciencedirectassets.com";

class CaptureError extends Error {
  constructor(message, detail, blocked = false) {
    super(message);
    this.detail = detail;
    this.blocked = blocked;
  }
}

function publisherUrl(value, base) {
  const url = URL.parse(value, base);
  return url &&
    ["https:", "http:"].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    !/^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(url.hostname)
    ? url
    : null;
}

function decodeLink(value) {
  return value
    .replace(/\\u([a-f0-9]{4})/gi, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/\\\//g, "/")
    .replace(/&amp;|&#0*38;|&#x0*26;/gi, "&");
}

function interstitialTarget(html, current, initial) {
  const tags = html.match(/<(?:meta|iframe|embed|a)\b[^>]+>/gi) ?? [];
  const attribute = (tag, name) =>
    tag.match(new RegExp("\\s" + name + "\\s*=\\s*([\"'])(.*?)\\1", "is"))?.[2];
  const assetPattern = /https:\/\/pdf\.sciencedirectassets\.com\/[^\s"'<>\\]+/i;
  const candidates = [];
  for (const tag of tags) {
    if (
      /^<meta\b/i.test(tag) &&
      /^refresh$/i.test(attribute(tag, "http-equiv") ?? "")
    ) {
      const refresh = attribute(tag, "content")?.match(
        /(?:^|;)\s*url\s*=\s*(.*?)\s*$/i,
      )?.[1];
      if (refresh) candidates.push(refresh.replace(/^['"]|['"]$/g, ""));
    }
    const source = /^<(?:iframe|embed)\b/i.test(tag)
      ? attribute(tag, "src")
      : attribute(tag, "href");
    if (
      source &&
      /(?:\.pdf(?:$|[?#])|sciencedirectassets\.com\/)/i.test(source)
    )
      candidates.push(source);
  }
  for (const match of html.matchAll(
    /(?:\bwindow\.)?\blocation(?:\s*\.\s*href)?\s*=\s*(["'])(.*?)\1|\blocation\s*\.\s*replace\(\s*(["'])(.*?)\3\s*\)/gis,
  )) {
    candidates.push(match[2] ?? match[4]);
  }
  const asset = decodeLink(html).match(assetPattern)?.[0];
  if (asset) candidates.push(asset);

  for (const value of candidates) {
    const next = publisherUrl(decodeLink(value), current);
    if (!next || next.href === current.href) continue;
    if (
      next.origin === ASSET_ORIGIN ||
      (next.origin === current.origin && next.origin === initial.origin)
    )
      return next;
  }
  return null;
}

function accessBlocked(detail) {
  return new CaptureError(
    msg(
      "errAccessBlocked",
      "当前页尚未登录或被出版商拦截。请先在原页面确认能打开 PDF，再点发送。",
    ),
    detail,
    true,
  );
}

async function readPublisherResponse(response) {
  const type = response.headers.get("content-type") ?? "";
  const reader = response.body?.getReader();
  if (!reader) return {};
  const chunks = [];
  let bytes = 0;
  let pdf;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      bytes += value.byteLength;
      if (bytes >= 1024 && pdf === undefined) {
        pdf = /^\s*%PDF-\d\.\d/.test(
          await new Blob(chunks).slice(0, 1024).text(),
        );
      }
      if (pdf === false && bytes >= MAX_HTML_BYTES) break;
      if (bytes > MAX_PDF_BYTES && pdf) {
        throw new CaptureError(
          msg("errPdfTooLarge", "PDF 文件大小不能超过 50 MiB。"),
          msg("errPdfTooLargeDetail", "PDF 超出 50 MiB"),
        );
      }
    }
    const blob = new Blob(chunks, { type: "application/pdf" });
    if (pdf ?? /^\s*%PDF-\d\.\d/.test(await blob.slice(0, 1024).text())) {
      return { pdf: blob };
    }
    const head = await blob.slice(0, MAX_HTML_BYTES).text();
    if (
      /(?:text\/html|application\/xhtml)/i.test(type) ||
      /^\s*<(?:!doctype|html|head|meta|script|iframe|embed|a)\b/i.test(head)
    ) {
      return { html: head };
    }
    return {};
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function fetchPdf(value, signal = AbortSignal.timeout(25000)) {
  const initial = publisherUrl(value);
  if (!initial)
    throw new CaptureError(
      msg("errInvalidPdfUrl", "请从出版商页面直接下载 PDF。"),
      msg("errInvalidPdfUrlDetail", "PDF 地址无效"),
    );
  const visited = new Set();
  let next = initial;
  for (let hop = 0; hop <= 3; hop++) {
    if (visited.has(next.href)) break;
    visited.add(next.href);
    const response = await fetch(next, {
      credentials: "include",
      redirect: "follow",
      signal,
    });
    if (
      [401, 403, 429].includes(response.status) ||
      response.headers.get("cf-mitigated") === "challenge"
    ) {
      await response.body?.cancel();
      throw accessBlocked(
        msg(
          "errPublisherAuthDetail",
          "出版商 HTTP $1 或要求验证",
          [String(response.status)],
        ),
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new CaptureError(
        msg("errPublisherNoPdf", "出版商未返回 PDF，请尝试页面上的下载按钮。"),
        msg("errPublisherHttpDetail", "出版商 HTTP $1", [
          String(response.status),
        ]),
      );
    }
    const current = publisherUrl(response.url || next.href);
    if (!current) {
      await response.body?.cancel();
      break;
    }
    const { pdf, html } = await readPublisherResponse(response);
    if (pdf) return pdf;
    if (!html) {
      throw new CaptureError(
        msg("errNotPdf", "出版商返回的内容不是 PDF，请在原页面下载。"),
        msg("errNotPdfDetail", "HTTP $1，没有 PDF 文件头", [
          String(response.status),
        ]),
      );
    }
    if (
      /(?:cf-turnstile|challenges\.cloudflare\.com|_cf_chl_opt|captcha|<title[^>]*>\s*(?:just a moment|access denied|verify you are human|sign in|log in)\b|<input\b[^>]*type\s*=\s*["']?password\b)/i.test(
        html,
      ) ||
      /\/(?:login|sign-in|signin)(?:\/|$)/i.test(current.pathname)
    ) {
      throw accessBlocked(
        msg("errChallengeDetail", "出版商返回登录或人机验证页面"),
      );
    }
    next = interstitialTarget(html, current, initial);
    if (!next) {
      throw new CaptureError(
        msg("errHtmlNoRedirect", "出版商返回网页，请在原页面使用 PDF 下载按钮。"),
        msg("errHtmlNoRedirectDetail", "HTTP $1，网页中没有可用的 PDF 跳转", [
          String(response.status),
        ]),
      );
    }
  }
  throw new CaptureError(
    msg("errRedirectLoop", "PDF 下载跳转未完成，请在原页面下载。"),
    msg("errRedirectLoopDetail", "中转重复或超过 3 跳"),
  );
}

async function capturePdf(urls) {
  let lastError = new CaptureError(
    msg("errNoPdfLink", "未发现可用的 PDF 链接。"),
    msg("errNoPdfLinkDetail", "页面没有 PDF 地址"),
  );
  const signal = AbortSignal.timeout(25000);
  for (const url of urls.slice(0, 12)) {
    try {
      return await fetchPdf(url, signal);
    } catch (error) {
      if (error.blocked) throw error;
      if (signal.aborted)
        throw new CaptureError(
          msg("errTimeout", "下载 PDF 超时，请在原页面下载。"),
          msg("errTimeoutDetail", "请求超过 25 秒"),
        );
      lastError =
        error instanceof CaptureError
          ? error
          : new CaptureError(
              msg(
                "errNetwork",
                "未能连接出版商，请在原页面确认 PDF 可以打开。",
              ),
              msg("errNetworkDetail", "浏览器网络请求失败"),
            );
    }
  }
  throw lastError;
}

const downloadStatePrefix = "folio-download:";
const downloadStateKey = (paper) =>
  downloadStatePrefix +
  (paper.doi?.trim().toLowerCase() || paper.pageUrl?.split("#")[0]);

async function downloadState(paper) {
  const key = downloadStateKey(paper);
  const stored = (await chrome.storage.local.get(key))[key];
  return stored?.expiresAt > Date.now() ? stored : null;
}

async function callDownloads(payload) {
  const response = await folioFetch("/api/publishers/downloads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw new Error(
      msg("errDownloadsUnavailable", "openFOLIO 暂时无法接收下载，请重试。"),
    );
  return response.json();
}

async function clearExpiredDownloads(now) {
  const active = await chrome.storage.local.get(null);
  const expired = Object.keys(active).filter(
    (key) =>
      key.startsWith(downloadStatePrefix) && active[key]?.expiresAt <= now,
  );
  if (expired.length) await chrome.storage.local.remove(expired);
}
chrome.runtime.onStartup?.addListener(() => {
  void clearExpiredDownloads(Date.now()).catch(() => undefined);
});

async function registerHint(paper) {
  const registeredAt = Date.now();
  const response = await callDownloads({
    action: "register-hint",
    doi: paper.doi || "",
    title: paper.title?.slice(0, 2048),
    sourceUrl: paper.pageUrl,
  });
  const key = downloadStateKey(paper);
  await clearExpiredDownloads(registeredAt);
  const pii = publisherUrl(paper.pageUrl)
    ?.pathname.match(/\/pii\/(S[A-Z0-9]+)(?=\/|$)/i)?.[1]
    ?.toUpperCase();
  await chrome.storage.local.set({
    [key]: {
      hintId: response.hintId,
      expiresAt: Date.parse(response.expiresAt),
      downloadDir: response.downloadDir,
      registeredAt,
      pii,
      sourceUrl: paper.pageUrl,
      pdfUrls: paper.pdfUrls ?? [],
    },
  });
  return true;
}

function needsPageDownload(paper) {
  const page = publisherUrl(paper.pageUrl);
  return Boolean(
    page &&
    !/\.pdf$/i.test(page.pathname) &&
    (/(?:^|\.)sciencedirect\.com$/i.test(page.hostname) ||
      /\/science\/article\/(?:abs\/)?pii\//i.test(page.pathname)),
  );
}

async function importPaper(paper) {
  const registered = await registerHint(paper).catch(() => false);
  if (needsPageDownload(paper)) {
    return { ok: false, pageDownload: true, registered };
  }
  let pdf;
  try {
    pdf = await capturePdf(paper.pdfUrls ?? [paper.pdfUrl].filter(Boolean));
  } catch (error) {
    return {
      ok: false,
      message: error.message,
      detail: error.detail,
      registered,
      blocked: error.blocked,
    };
  }
  const form = new FormData();
  form.set("file", pdf, "paper.pdf");
  if (paper.doi) form.set("doi", paper.doi);
  if (paper.title) form.set("title", paper.title.slice(0, 2048));
  form.set("sourceUrl", paper.pageUrl);
  const response = await folioFetch("/api/connector/import", {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(90000),
  });
  const result = await response.json();
  if (!response.ok || !result.ok)
    throw new Error(
      result.message ||
        msg("errImportUnavailable", "openFOLIO 暂时无法入库，请重试。"),
    );
  return result;
}

function normalizedPath(path) {
  const normalized = path
    .replace(/\\/g, "/")
    .replace(/\/$/, "")
    .normalize("NFC");
  return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized;
}

async function importCompletedDownload(downloadId) {
  const [download] = await chrome.downloads.search({ id: downloadId });
  if (
    !download?.filename ||
    download.byExtensionId ||
    !/\.pdf$/i.test(download.filename)
  )
    return;
  const slash = Math.max(
    download.filename.lastIndexOf("/"),
    download.filename.lastIndexOf("\\"),
  );
  const filename = download.filename.slice(slash + 1);
  const directory = normalizedPath(download.filename.slice(0, slash));
  const pii = filename
    .match(/^1-s2\.0-(S[A-Z0-9]+)-main(?: \(\d+\))?\.pdf$/i)?.[1]
    ?.toUpperCase();
  const sources = [download.referrer, download.url, download.finalUrl]
    .filter(Boolean)
    .map((url) => url.split("#")[0]);
  const started = Date.parse(download.startTime);
  const states = await chrome.storage.local.get(null);
  const candidates = Object.entries(states).filter(
    ([key, state]) =>
      key.startsWith(downloadStatePrefix) &&
      !state.result &&
      started >= state.registeredAt &&
      state.expiresAt > Date.now() &&
      state.downloadDir &&
      directory === normalizedPath(state.downloadDir) &&
      (!pii || !state.pii || pii === state.pii) &&
      ((pii && pii === state.pii) ||
        [state.sourceUrl, ...state.pdfUrls].some((url) =>
          sources.includes(url.split("#")[0]),
        )),
  );
  if (candidates.length !== 1) return;
  const [[key, state]] = candidates;
  try {
    const { imported } = await callDownloads({
      action: "scan",
      filename,
      hintId: state.hintId,
    });
    const result = imported[0];
    const current = (await chrome.storage.local.get(key))[key];
    if (current?.hintId !== state.hintId) return;
    await chrome.storage.local.set({
      [key]: {
        ...current,
        ...(result
          ? {
              result,
              sourceUrl: "",
              pdfUrls: [],
              downloadDir: "",
              expiresAt: Date.now() + 24 * 60 * 60 * 1000,
            }
          : {
              message: msg(
                "errDownloadUnmatched",
                "文件已下载，openFOLIO 未能核对论文。可在设置页查看或手动入库。",
              ),
            }),
      },
    });
  } catch {
    const current = (await chrome.storage.local.get(key))[key];
    if (current?.hintId === state.hintId) {
      await chrome.storage.local.set({
        [key]: {
          ...current,
          message: msg(
            "errDownloadScanFailed",
            "文件已下载，本机 openFOLIO 暂时无法完成入库。可以在设置页立即扫描。",
          ),
        },
      });
    }
  }
}

chrome.downloads.onChanged.addListener((download) => {
  if (download.state?.current === "complete") {
    void importCompletedDownload(download.id).catch(() => undefined);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.url !== chrome.runtime.getURL("popup.html")) return;
  const work =
    message?.type === "import"
      ? importPaper(message.paper)
      : message?.type === "prepare-download"
        ? registerHint(message.paper).then(() => ({ ok: true }))
        : message?.type === "download-status"
          ? downloadState(message.paper)
          : undefined;
  if (!work) return;
  void work.then(sendResponse).catch((error) =>
    sendResponse({
      ok: false,
      message:
        error instanceof TypeError
          ? msg("errLocalConnectFailed", "未能连接本机 openFOLIO。")
          : error.message,
    }),
  );
  return true;
});
