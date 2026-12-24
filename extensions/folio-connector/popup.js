/* global chrome, document */
let FOLIO = "http://127.0.0.1:13210";
const connection = document.querySelector("#connection");
const title = document.querySelector("#title");
const doi = document.querySelector("#doi");
const pdfState = document.querySelector("#pdf-state");
const send = document.querySelector("#send");
const feedback = document.querySelector("#feedback");
const reader = document.querySelector("#reader");
const fallback = document.querySelector("#fallback");
const diagnostic = document.querySelector("#diagnostic");
const diagnosticMessage = document.querySelector("#diagnostic-message");
const prepare = document.querySelector("#prepare-download");
const pairPanel = document.querySelector("#pair-panel");

let paper;
let connected = false;
let paired = false;
const pendingDownload =
  "openFOLIO 已准备接收。请在原页面下载 PDF，并在 10 分钟内保存到 openFOLIO 的下载目录。";

async function readPaper() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:\/\//i.test(tab.url ?? "")) return;
  const page = new URL(tab.url);
  if (/^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(page.hostname)) return;

  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"],
    });
    if (injection?.result?.recognized) return injection.result;
  } catch {
    // Chromium's native PDF viewer can hide its document from extensions.
  }

  if (
    /\.pdf$/i.test(page.pathname) ||
    (/^(?:arxiv\.org|openreview\.net)$/.test(page.hostname) &&
      /^\/pdf(?:\/|$)/.test(page.pathname)) ||
    (/(?:^|\.)sciencedirect\.com$/.test(page.hostname) &&
      /\/pdfft\/?$/.test(page.pathname))
  ) {
    const fileName = page.pathname.split("/").at(-1) || "PDF 论文";
    return {
      title: tab.title || fileName,
      pdfUrl: page.href,
      pdfUrls: [page.href],
      pageUrl: page.href,
    };
  }
}

function showFallback() {
  fallback.hidden = false;
  prepare.hidden = !connected;
}

function showReader(result, downloaded = false) {
  reader.href = FOLIO + result.readerUrl;
  if (paired) {
    reader.removeAttribute("href");
    reader.textContent = "已入库，请在 openFOLIO 桌面端打开精读";
    reader.hidden = false;
    send.hidden = true;
    fallback.hidden = true;
    diagnostic.hidden = true;
    prepare.hidden = true;
    feedback.textContent = "";
    return;
  }
  reader.textContent = `${downloaded ? "✅ 已自动入库" : "已入库"}（共 ${result.pagesCount} 页）· 在 openFOLIO 打开精读 ↗`;
  reader.hidden = false;
  send.hidden = true;
  fallback.hidden = true;
  diagnostic.hidden = true;
  prepare.hidden = true;
  feedback.textContent = "";
}

async function refreshDownloadStatus() {
  if (!paper || !connected || !reader.hidden) return;
  const status = await chrome.runtime.sendMessage({
    type: "download-status",
    paper,
  });
  if (status?.result) {
    showReader(status.result, true);
  } else if (status) {
    showFallback();
    fallback.textContent = status.message || pendingDownload;
    prepare.hidden = true;
  }
}

document.querySelector("#connect").addEventListener("click",async()=>{
  const code=document.querySelector("#pair").value.trim();
  if(!/^[1-9]\d{3,4}\.[0-9a-f]{64}$/.test(code)||Number(code.split(".")[0])===3210){
    connection.textContent="配对码无效";
    return;
  }
  await chrome.storage.session.set({folioPair:code});
  await initialize();
});
async function initialize() {
  const {folioPair}=await chrome.storage.session.get("folioPair");
  paired = Boolean(folioPair);
  if(folioPair)FOLIO="http://127.0.0.1:"+folioPair.split(".")[0];
  const [health, article] = await Promise.allSettled([
    fetch(FOLIO + "/api/connector/health", {
      redirect:"error",
      headers:folioPair?{"X-Folio-Connector":folioPair.split(".")[1]}:{},
      signal: AbortSignal.timeout(3000),
    }).then((response) => (response.ok ? response.json() : null)),
    readPaper(),
  ]);
  connected = health.status === "fulfilled" && health.value?.app === "folio";
  connection.dataset.connected = String(connected);
  connection.textContent = connected
    ? "已连接本机 openFOLIO"
    : "未连接，请粘贴桌面端配对码或检查 openFOLIO";
  if (pairPanel) {
    pairPanel.open = !connected;
  }

  paper = article.status === "fulfilled" ? article.value : undefined;
  title.textContent = paper?.title || "未识别到论文";
  if (paper?.doi) {
    doi.textContent = "DOI " + paper.doi;
    doi.hidden = false;
  }
  if (paper?.pdfUrl) {
    pdfState.textContent = "已发现 PDF";
    send.disabled = !connected;
  } else if (paper) {
    pdfState.textContent = "未发现 PDF 链接";
    showFallback();
  }
  await refreshDownloadStatus();
}

send.addEventListener("click", async () => {
  if (!paper?.pdfUrl || !connected) return;
  send.disabled = true;
  feedback.textContent = "正在获取并发送 PDF…";
  try {
    const origins = [
      ...new Set(
        paper.pdfUrls
          .map((value) => new URL(value))
          .filter((url) => url.protocol === "http:")
          .map((url) => `http://${url.hostname}/*`),
      ),
    ];
    const permitted =
      !origins.length || (await chrome.permissions.request({ origins }));
    if (!permitted) throw new Error("浏览器未允许访问 PDF 所在网站。");
    const result = await chrome.runtime.sendMessage({ type: "import", paper });
    if (result?.pageDownload && result.registered) {
      feedback.textContent = "";
      showFallback();
      fallback.textContent = pendingDownload;
      prepare.hidden = true;
      return;
    }
    if (!result?.ok) {
      diagnostic.hidden = !result?.detail;
      diagnosticMessage.textContent = result?.detail ?? "";
      if (result?.registered) fallback.textContent = pendingDownload;
      throw new Error(result?.message || "发送失败，请重试。");
    }
    showReader(result);
  } catch (error) {
    feedback.textContent = error.message;
    showFallback();
    send.disabled = false;
  }
});

prepare.addEventListener("click", async () => {
  prepare.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({
      type: "prepare-download",
      paper,
    });
    if (!result?.ok)
      throw new Error(result?.message || "无法登记下载，请重试。");
    fallback.textContent = pendingDownload;
    prepare.hidden = true;
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    prepare.disabled = false;
  }
});

chrome.storage.onChanged.addListener(() => {
  void refreshDownloadStatus().catch(() => undefined);
});

void initialize().catch(() => undefined);
