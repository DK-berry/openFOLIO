import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const ERROR_CATALOG = {
	ALREADY_RUNNING: {
		zh: {
			reason: "已有同版本 openFOLIO 正在运行",
			detail:
				"请切换到已打开的窗口；若刚刚退出旧窗口，稍候片刻后点击下方按钮重试启动。",
		},
		en: {
			reason: "Another openFOLIO window is already running",
			detail:
				"Switch to the existing window, or quit it and click Retry below.",
		},
	},
	PORT_ALLOCATION_FAILED: {
		zh: {
			reason: "无法分配本地回环端口",
			detail:
				"系统暂时未能分配可用的 127.0.0.1 端口。请关闭占用大量本地端口的程序后点击重试启动。",
		},
		en: {
			reason: "Unable to allocate a local loopback port",
			detail:
				"The system could not assign a local 127.0.0.1 port. Close apps holding local ports and click Retry.",
		},
	},
	PORT_CONFLICT: {
		zh: {
			reason: "本地服务端口冲突（已自动重试）",
			detail:
				"多次尝试绑定本地回环端口均被其他进程占用。请稍候片刻后点击「重试启动」。",
		},
		en: {
			reason: "Local service port conflict (after automatic retries)",
			detail:
				"Binding a local loopback port conflicted on every attempt. Wait a moment and click Retry.",
		},
	},
	LIBRARY_PLAN_FAILED: {
		zh: {
			reason: "文库入口或目录校验未通过",
			detail:
				"未能安全定位当前代际文库。请保留原库、副本和入口文件，核对目录完整性与读写权限后重试。",
		},
		en: {
			reason: "Library entry validation failed",
			detail:
				"Unable to locate the active library safely. Keep all libraries and entry files intact, check permissions and click Retry.",
		},
	},
	ENGINE_SPAWN_FAILED: {
		zh: {
			reason: "内置学术引擎未能启动",
			detail:
				"本地引擎进程启动失败。请检查应用安装完整性或系统安全拦截后点击重试启动。",
		},
		en: {
			reason: "Embedded research engine failed to start",
			detail:
				"The local engine process could not start. Check app integrity and security prompts, then click Retry.",
		},
	},
	ENGINE_HEALTH_FAILED: {
		zh: {
			reason: "本地引擎健康检查未通过",
			detail:
				"引擎已启动但未在超时前通过健康检查。请检查磁盘空间与数据库完整性后点击重试启动。",
		},
		en: {
			reason: "Local engine health check failed",
			detail:
				"The engine started but did not pass the health check. Check free disk space and database integrity, then click Retry.",
		},
	},
	SESSION_FAILED: {
		zh: {
			reason: "本地会话建立失败",
			detail:
				"窗口与本地引擎的安全会话握手未完成。请点击「重试启动」重新建立连接。",
		},
		en: {
			reason: "Local session handshake failed",
			detail:
				"The window could not establish a secure session with the local engine. Click Retry to reconnect.",
		},
	},
	ENGINE_START_FAILED: {
		zh: {
			reason: "无法安全打开文库",
			detail:
				"若刚导入或恢复，请勿假定切换成功。保留原库、副本和入口文件，完全退出所有版本后重开，核对当前文库。若仍失败，请检查磁盘空间、文库和附件完整性。",
		},
		en: {
			reason: "Unable to open your library safely",
			detail:
				"An import or restore may not have taken effect. Keep all libraries and entry files. Quit all versions, reopen and check the selected library. If this persists, check free space and the integrity of your library and attachments.",
		},
	},
};

export const DEFAULT_ERROR_CODE = "ENGINE_START_FAILED";

export function renderErrorScript() {
	return `(() => {
	const CATALOG = ${JSON.stringify(ERROR_CATALOG)};
	const DEFAULT_CODE = ${JSON.stringify(DEFAULT_ERROR_CODE)};
	const lang = document.documentElement.lang === "en" ? "en" : "zh";
	const raw = new URLSearchParams(location.search).get("code") || "";
	const code = Object.hasOwn(CATALOG, raw) ? raw : DEFAULT_CODE;
	const copy = CATALOG[code][lang];
	const codeEl = document.getElementById("error-code");
	const reasonEl = document.getElementById("error-reason");
	const detailEl = document.getElementById("error-detail");
	const retryEl = document.getElementById("retry-btn");
	if (codeEl) codeEl.textContent = (lang === "en" ? "Error code: " : "错误码：") + code;
	if (reasonEl) reasonEl.textContent = copy.reason;
	if (detailEl) detailEl.textContent = copy.detail;
	if (retryEl) {
		retryEl.addEventListener("click", () => {
			retryEl.setAttribute("aria-busy", "true");
			retryEl.setAttribute("aria-disabled", "true");
		});
	}
})();
`;
}

export function renderStartCss() {
	return ":root{color-scheme:light dark;--bg:#f7f7f5;--ink:#18181b;--muted:#646873;--line:rgba(15,23,42,.08);--accent:#0066cc;--track:rgba(15,23,42,.08);--badge-bg:rgba(15,23,42,.06);--btn-ink:#ffffff}@media(prefers-color-scheme:dark){:root{--bg:#0b0d11;--ink:#f2f4f8;--muted:#9aa4b2;--line:rgba(255,255,255,.1);--accent:#58a6ff;--track:rgba(255,255,255,.12);--badge-bg:rgba(255,255,255,.08);--btn-ink:#0b0d11}}*{box-sizing:border-box;margin:0}body{min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,'SF Pro Text','PingFang SC',system-ui,sans-serif;-webkit-font-smoothing:antialiased;user-select:none}.splash{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;padding:32px;max-width:540px}.mark-wrap{width:76px;height:76px;display:grid;place-items:center}.mark-wrap img{display:block;width:76px;height:76px;border-radius:18px;filter:drop-shadow(0 12px 24px rgba(15,23,42,.2))}@media(prefers-color-scheme:dark){.mark-wrap img{box-shadow:0 0 0 1px rgba(255,255,255,.12),0 14px 32px rgba(0,0,0,.55);filter:none}}h1{margin-top:8px;font-size:22px;font-weight:650;letter-spacing:-.03em;line-height:1.2}.slogan{font-size:14.5px;font-weight:550;letter-spacing:-.01em;color:var(--ink);opacity:.88}.subtitle{margin-top:2px;font-size:13px;color:var(--muted)}.track{width:184px;height:4px;border-radius:999px;background:var(--track);overflow:hidden;margin-top:8px}.bar{width:46%;height:100%;border-radius:999px;background:var(--accent);animation:slide 1.4s cubic-bezier(.4,0,.2,1) infinite}.footnote{margin-top:16px;font-size:11.5px;color:var(--muted);opacity:.8;line-height:1.55}.error-code{margin-top:6px;padding:4px 10px;border-radius:999px;border:1px solid var(--line);background:var(--badge-bg);color:var(--muted);font:600 12px/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;user-select:text}.error-reason{margin-top:4px;font-size:15px;font-weight:600;color:var(--ink)}.error-detail{font-size:13px;color:var(--muted);line-height:1.6}.actions{margin-top:14px;display:flex;justify-content:center}.retry-btn{display:inline-flex;align-items:center;justify-content:center;padding:8px 18px;border-radius:8px;background:var(--accent);color:var(--btn-ink);font-size:13.5px;font-weight:600;text-decoration:none;cursor:pointer;transition:opacity .15s ease}.retry-btn:hover{opacity:.9}.retry-btn[aria-disabled='true']{opacity:.6;pointer-events:none}@keyframes slide{0%{transform:translateX(-110%)}100%{transform:translateX(260%)}}@media(prefers-reduced-motion:reduce){.bar{animation:none;width:62%;margin:0 auto}}";
}

export function renderShellPages() {
	/** @type {Record<string, string>} */
	const files = {};
	for (const [
		lang,
		localeKey,
		slogan,
		loading,
		privacy,
		retryLabel,
		retryHref,
	] of [
		[
			"zh-CN",
			"zh",
			"你的本地开源科研雷达",
			"正在启动本地科研文献库与学术引擎…",
			"文库保存在本机。联网检索、云端大模型与云盘备份会按需发送相关内容。",
			"重试启动",
			"index.html?retry=1",
		],
		[
			"en",
			"en",
			"Your local, open-source research radar",
			"Starting your library and research tools…",
			"Your library stays on this device. Online searches, cloud models and cloud backups send relevant content as needed.",
			"Retry",
			"index-en.html?retry=1",
		],
	]) {
		const isEn = localeKey === "en";
		const fallback = ERROR_CATALOG[DEFAULT_ERROR_CODE][isEn ? "en" : "zh"];
		const codeLabel = isEn
			? `Error code: ${DEFAULT_ERROR_CODE}`
			: `错误码：${DEFAULT_ERROR_CODE}`;
		const html = (body, script = "") =>
			`<!doctype html><html lang="${lang}"><head><meta charset=utf-8><meta name="viewport" content="width=device-width,initial-scale=1"><title>openFOLIO · ${slogan}</title><link rel="stylesheet" href="start.css"></head><body><main class="splash"><div class="mark-wrap"><img src="mark.png" width="76" height="76" alt="openFOLIO"></div><h1>openFOLIO</h1>${body}</main>${script}</body></html>`;
		files[isEn ? "index-en.html" : "index.html"] = html(
			`<p class="slogan">${slogan}</p><p class="subtitle">${loading}</p><div class="track" aria-hidden="true"><div class="bar"></div></div><p class="footnote">${privacy}</p>`,
		);
		files[isEn ? "error-en.html" : "error-zh.html"] = html(
			`<div class="error-code" id="error-code">${codeLabel}</div><p class="error-reason" id="error-reason">${fallback.reason}</p><p class="error-detail" role="alert" id="error-detail">${fallback.detail}</p><div class="actions"><a class="retry-btn" id="retry-btn" href="${retryHref}">${retryLabel}</a></div>`,
			`<script src="error.js"></script>`,
		);
	}
	files["error.js"] = renderErrorScript();
	files["start.css"] = renderStartCss();
	return files;
}

export function writeShellPages(dir) {
	for (const [name, content] of Object.entries(renderShellPages())) {
		writeFileSync(join(dir, name), content);
	}
}
