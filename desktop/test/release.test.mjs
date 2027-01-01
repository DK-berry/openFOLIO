import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
	copyFileSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
	containsBuildPath,
	normalized,
	runtimePath,
	stagedPath,
} from "../engine-files.mjs";
import {
	DEFAULT_ERROR_CODE,
	ERROR_CATALOG,
	renderShellPages,
} from "../scripts/error-pages.mjs";
import { cleanupWebView } from "./cleanup.mjs";
import { safeTail, waitForReady } from "./smoke-state.mjs";
import {
	descendants,
	measureTree,
	snapshot,
	snapshotCommand,
} from "./windows-tree.mjs";

test("standalone filter rejects checkout and build products with either separator", () => {
	for (const path of [
		".next/server/app/api/route.js.nft.json",
		".next/next-server.js.nft.json",
		".next/trace",
		".next/diagnostics/build-diagnostics.json",
		".next/cache/stats.json",
		"src/app/layout.tsx",
		"src/server/backup/index.ts",
		"desktop/src-tauri/target/release/app.exe",
		"tests/e2e/reader.spec.ts",
		"test-results/screenshot.png",
		".next/server/pages/x.js.map",
		"node_modules/pkg/a.d.ts",
		"node_modules/pkg/obj.tsbuildinfo",
		"node_modules/better-sqlite3/build/config.gypi",
		"node_modules/better-sqlite3/build/binding.sln",
		"node_modules/better-sqlite3/build/better_sqlite3.vcxproj",
		"node_modules/better-sqlite3/build/test_extension.vcxproj.filters",
		"node_modules/better-sqlite3/build/Release/obj/addon.recipe",
		"node_modules/better-sqlite3/build/Release/obj/addon.lastbuildstate",
		"node_modules/better-sqlite3/build/Release/obj/addon.tlog/Cl.items.tlog",
		"node_modules/better-sqlite3/build/Release/better_sqlite3.node",
		"node_modules/better-sqlite3/deps/sqlite3/sqlite3.c",
		".github/workflows/ci.yml",
		"node_modules/typescript/lib/typescript.js",
		"node_modules/@next/swc-win32-x64-msvc/next-swc.win32-x64-msvc.node",
	]) {
		for (const file of [path, path.replaceAll("/", "\\")]) {
			assert.equal(runtimePath(file), false, file);
			assert.equal(stagedPath(file), false, file);
		}
	}
	for (const file of [
		".next/server/app/api/route.js",
		".next/static/chunks/a.js",
		"node_modules/better-sqlite3/prebuilds/win32-x64.node",
		"node_modules/better-sqlite3/lib/binding.js",
		"node_modules/better-sqlite3/LICENSE",
		"node_modules/playwright-core/lib/coreBundle.js",
		"drizzle/meta/_journal.json",
		"src/server/db/migrations/0000_foundation.sql",
		"node.exe",
	]) {
		assert(stagedPath(file.replaceAll("/", "\\")), file);
	}
	assert.equal(
		normalized(JSON.stringify("D:\\a\\repo\\repo")),
		'"d:/a/repo/repo"',
	);
});

test("Windows snapshot avoids bare conditionals between PowerShell hash fields", () => {
	assert.doesNotMatch(snapshotCommand, /^\s*created\s*=\s*if\b/im);
});

if (process.platform === "win32") {
	test("Windows PowerShell samples this process and resets missing creation times", () => {
		const rows = snapshot(join(tmpdir(), `of-snapshot-${process.pid}`));
		const self = rows.find((row) => row.pid === process.pid);
		assert(self?.bytes > 0 && Number.isFinite(Date.parse(self.created)));
		assert.equal(self.owned, false);
		// Exercise both branches in the same Windows PowerShell process.
		const fixture = `
 function Get-CimInstance {
   [pscustomobject]@{ ProcessId = 1; CreationDate = [DateTime]::UtcNow }
   [pscustomobject]@{ ProcessId = 2; CreationDate = $null }
 }
 `;
		const output = execFileSync(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", fixture + snapshotCommand],
			{ encoding: "utf8", windowsHide: true, timeout: 10000 },
		);
		const samples = JSON.parse(output);
		assert.equal(samples.length, 2);
		assert.match(samples[0].created, /Z$/);
		assert.equal(samples[1].created, null);
	});
}

test("Windows working sets include nested WebViews, exclude other profiles and retain late descendants", () => {
	const row = (pid, parent, name = "msedgewebview2.exe", owned = false) => ({
		pid,
		parent,
		created: pid,
		name,
		owned,
		bytes: pid * 100,
	});
	const ids = new Map([[1, { created: 1 }]]);
	const sample = descendants(
		[
			row(4, 3),
			row(7, 5),
			row(3, 1),
			row(2, 1, "node.exe"),
			row(1, 0, "openfolio.exe"),
		],
		ids,
	);
	const measured = measureTree(sample, 1, 2);
	assert.equal(measured.treeBytes, 1000);
	assert.equal(measured.webView2Count, 2);
	assert.equal(measured.webView2Bytes, 700);
	assert.throws(() =>
		measureTree([row(1, 0, "openfolio.exe"), row(2, 1, "node.exe")], 1, 2),
	);
	assert.deepEqual(
		descendants([row(6, 4), row(8, 0, undefined, true), row(7, 5)], ids).map(
			(p) => p.pid,
		),
		[6, 8],
	);
	assert.deepEqual(descendants([row(7, 5)], ids), []);
});

test("Windows PID reuse cannot attach an older subtree or a later unrelated process", () => {
	const root = { pid: 1, parent: 0, created: 10 };
	const node = { pid: 2, parent: 1, created: 11 };
	const helper = { pid: 3, parent: 2, created: 11 };
	const older = [
		{ pid: 4, parent: 2, created: 1 },
		{ pid: 5, parent: 4, created: 2 },
	];
	const tracked = new Map([[root.pid, { created: root.created }]]);
	assert.deepEqual(descendants([...older, helper, node, root], tracked), [
		helper,
		node,
		root,
	]);
	const replacement = { ...node, parent: 0, created: 20 };
	const unrelated = { pid: 6, parent: 2, created: 21 };
	const late = { pid: 7, parent: 2, created: 12 };
	assert.deepEqual(
		descendants([...older, replacement, unrelated, helper, late], tracked),
		[helper, late],
	);
	assert.deepEqual(
		descendants([...older, replacement, unrelated], tracked),
		[],
	);
	assert.deepEqual(descendants([unrelated, late], tracked), [late]);
	const owned = { ...replacement, created: 22, owned: true };
	assert.deepEqual(descendants([owned, unrelated], tracked), [owned]);
	assert.deepEqual(descendants([{ pid: 9, parent: 0 }], tracked), []);
	assert.throws(
		() => descendants([{ pid: 8, parent: 1 }], tracked),
		/creation time/,
	);
});

test("reused profile PIDs keep late children of both generations in either row order", () => {
	const first = { pid: 2, parent: 1, created: 11 };
	const second = { pid: 2, parent: 0, created: 20, owned: true };
	const orphan = { pid: 3, parent: 2, created: 12 };
	const current = { pid: 4, parent: 2, created: 21 };
	for (const rows of [
		[second, orphan, current],
		[current, orphan, second],
	]) {
		const tracked = new Map([[1, { created: 10 }]]);
		descendants([first], tracked);
		assert.deepEqual(descendants(rows, tracked), rows);
		assert.deepEqual(descendants([orphan, current], tracked), [
			orphan,
			current,
		]);
	}
});

test("CI build paths are rejected without flagging PostCSS regex literals", () => {
	const root = "D:\\a\\example\\example";
	const css = readFileSync(
		new URL(
			"../../node_modules/next/dist/compiled/postcss-preset-env/index.cjs",
			import.meta.url,
		),
		"utf8",
	);
	assert.equal(containsBuildPath(css, root), false);
	assert.equal(
		containsBuildPath("match:/a/sx/},(_=>{if(/ie/.test(_))", root),
		false,
	);
	for (const text of [
		root,
		JSON.stringify(`${root}\\.next`),
		"file:///D:/a/Other/Repo/server.js",
		"C:\\Users\\runneradmin\\work",
		"panicC:\\Users\\runneradmin\\.cargo\\registry\\src",
		"/Users/example/project/file",
	]) {
		assert(containsBuildPath(text, "/Users/example/project"), text);
	}
	assert(containsBuildPath(css + JSON.stringify(root), root));
});

test("desktop version agrees across package locks, shell, API and About", () => {
	const file = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
	const version = JSON.parse(file("../../package.json")).version;
	const shell = JSON.parse(file("../src-tauri/tauri.conf.json"));
	// Keep NSIS shortcuts/install paths and macOS app identities separate from earlier generations.
	assert.equal(shell.productName, "openFOLIO 0.19");
	assert.equal(shell.identifier, "org.openfolio.desktop.v019");
	assert.equal(shell.bundle.windows.nsis.installMode, "currentUser");
	if (process.env.GITHUB_REF_TYPE === "tag")
		assert.equal(process.env.GITHUB_REF_NAME, `v${version}`);
	for (const path of [
		"../package.json",
		"../src-tauri/tauri.conf.json",
		"../package-lock.json",
		"../../package-lock.json",
	]) {
		const pkg = JSON.parse(file(path));
		assert.equal(pkg.version, version, path);
		if (pkg.packages) assert.equal(pkg.packages[""].version, version, path);
	}
	assert.equal(
		file("../src-tauri/Cargo.toml").match(/^version = "([^"]+)"/m)?.[1],
		version,
	);
	assert.equal(
		file("../src-tauri/Cargo.lock").match(
			/name = "openfolio"\r?\nversion = "([^"]+)"/,
		)?.[1],
		version,
	);
	assert.equal(
		file("../../src/app/api/desktop/route.ts").match(
			/DESKTOP_VERSION = "([^"]+)"/,
		)?.[1],
		version,
	);
	assert.equal(
		file("../../src/components/settings/desktop.tsx").match(
			/versionText = .*\?\? "([^"]+)"/,
		)?.[1],
		version,
	);
	assert.equal(
		file("../../src/server/diagnostics-report.ts").match(
			/APP_VERSION = "([^"]+)"/,
		)?.[1],
		version,
	);
	assert.equal(
		file("../../src/server/desktop/update.ts").match(
			/npm_package_version\?\.trim\(\) \|\| "([^"]+)"/,
		)?.[1],
		version,
	);
});

test("assemble-release accepts community prerelease versions while keeping signed builds stable-only", () => {
	const dir = mkdtempSync(join(tmpdir(), "of-assemble-"));
	const script = fileURLToPath(
		new URL("../scripts/assemble-release.mjs", import.meta.url),
	);
	try {
		const beta = "0.19.2-beta.1";
		writeFileSync(join(dir, `openFOLIO_${beta}_arm64.dmg`), "mac-beta");
		writeFileSync(
			join(dir, `openFOLIO-${beta}-windows-x86_64-setup.exe`),
			"win-beta",
		);
		execFileSync(process.execPath, [script, dir, beta], { stdio: "pipe" });
		const sums = readFileSync(join(dir, "SHA256SUMS.txt"), "utf8");
		assert(sums.includes(`  openFOLIO_${beta}_arm64.dmg\n`));
		assert(sums.includes(`  openFOLIO-${beta}-windows-x86_64-setup.exe\n`));
		assert.throws(() =>
			execFileSync(process.execPath, [script, dir, beta, "--signed"], {
				stdio: "pipe",
			}),
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Windows profile cleanup retries locked files and preserves a prior failure", () => {
	const locked = (_path, options) => {
		assert.deepEqual(options, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 150,
		});
		throw Object.assign(Error("locked"), { code: "EPERM" });
	};
	let warnings = 0;
	const clean = (failed) =>
		cleanupWebView("synthetic", failed, "win32", locked, () => warnings++);
	assert.throws(() => clean(false), { code: "EPERM" });
	assert.doesNotThrow(() => clean(true));
	assert.equal(warnings, 1);
});

test("smoke separates ready, native failure, exit and timeout and redacts output", async () => {
	const dir = mkdtempSync(join(tmpdir(), "smoke-protocol-"));
	const running = { exitCode: null, signalCode: null };
	try {
		await assert.rejects(waitForReady(dir, running, 0), /smoke timeout/);
		await assert.rejects(
			waitForReady(dir, { ...running, exitCode: 0 }, 50),
			/smoke exit/,
		);
		await assert.rejects(
			waitForReady(dir, { ...running, signalCode: "SIGKILL" }, 50),
			/smoke exit/,
		);
		writeFileSync(
			join(dir, "ready.json"),
			JSON.stringify({ pid: 7, port: 51234 }),
		);
		assert.equal((await waitForReady(dir, running, 50)).pid, 7);
		writeFileSync(
			join(dir, "failed.json"),
			JSON.stringify({ phase: "health" }),
		);
		await assert.rejects(waitForReady(dir, running, 50), /smoke failed/);
		assert.deepEqual(
			safeTail("private string\nEADDRINUSE http://example.org/?private"),
			["[redacted]", "EADDRINUSE"],
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("WebView smoke script uses locale-independent selectors", () => {
	const script = readFileSync(
		new URL("../src-tauri/src/smoke.js", import.meta.url),
		"utf8",
	);
	assert.doesNotMatch(script, /\p{Script=Han}/u);
	assert.match(script, /data-venue-recommend-topic/);
	assert.match(script, /data-desktop-mode-switcher/);
});

test("error pages render structured allowlisted codes, retry controls and stay CSP-safe", () => {
	const pages = renderShellPages();
	for (const [file, retryHref, retryText] of [
		["error-zh.html", "index.html?retry=1", "重试启动"],
		["error-en.html", "index-en.html?retry=1", "Retry"],
	]) {
		const html = pages[file];
		assert(html.includes('<script src="error.js"></script>'), file);
		assert(!/<script(?:\s+[^>]*)?>[^<]+<\/script>/.test(html), file);
		assert(html.includes(`href="${retryHref}"`), file);
		assert(html.includes(retryText), file);
		assert(html.includes('id="error-code"'), file);
		assert(html.includes('id="error-reason"'), file);
	}

	const runErrorScript = (lang, search) => {
		const els = {
			"error-code": { textContent: "" },
			"error-reason": { textContent: "" },
			"error-detail": { textContent: "" },
			"retry-btn": {
				attrs: {},
				setAttribute(k, v) {
					this.attrs[k] = v;
				},
				addEventListener() {},
			},
		};
		vm.runInNewContext(pages["error.js"], {
			URLSearchParams,
			location: { search },
			document: {
				documentElement: { lang },
				getElementById: (id) => els[id] ?? null,
			},
		});
		return els;
	};

	const zhConflict = runErrorScript("zh-CN", "?code=PORT_CONFLICT");
	assert.equal(zhConflict["error-code"].textContent, "错误码：PORT_CONFLICT");
	assert.equal(
		zhConflict["error-reason"].textContent,
		ERROR_CATALOG.PORT_CONFLICT.zh.reason,
	);

	const enRunning = runErrorScript("en", "?code=ALREADY_RUNNING");
	assert.equal(
		enRunning["error-code"].textContent,
		"Error code: ALREADY_RUNNING",
	);
	assert.equal(
		enRunning["error-reason"].textContent,
		ERROR_CATALOG.ALREADY_RUNNING.en.reason,
	);

	const untrusted = runErrorScript(
		"zh-CN",
		"?code=sk-secret-leak-<script>alert(1)</script>",
	);
	assert.equal(
		untrusted["error-code"].textContent,
		`错误码：${DEFAULT_ERROR_CODE}`,
	);
	assert(!untrusted["error-code"].textContent.includes("sk-secret-leak"));
	assert(!untrusted["error-reason"].textContent.includes("script"));
});

test("boot.cjs forwards UPDATE_NEXT_GENERATION error code and reports EADDRINUSE bind_error", async () => {
	const dir = mkdtempSync(join(tmpdir(), "of-boot-contract-"));
	const bootSrc = new URL("../boot.cjs", import.meta.url);
	try {
		copyFileSync(bootSrc, join(dir, "boot.cjs"));
		writeFileSync(
			join(dir, "server.js"),
			`const http = require("node:http");
const server = http.createServer();
server.on("error", () => {});
server.emit("error", Object.assign(Error("in use"), { code: "EADDRINUSE" }));
(async () => {
	const results = {};
	for (const op of ["install_update", "verify_update", "check_update"]) {
		try {
			await globalThis.openfolio.native(op, {});
		} catch (err) {
			results[op] = { message: err.message, code: err.code ?? null };
		}
	}
	require("node:fs").writeFileSync(
		require("node:path").join(__dirname, "out.json"),
		JSON.stringify(results),
	);
	process.exit(0);
})();
`,
		);
		const child = spawn(process.execPath, ["boot.cjs"], {
			cwd: dir,
			env: {
				HOSTNAME: "127.0.0.1",
				PORT: "45123",
				OPENFOLIO_VAULT_STATUS: "ok",
			},
			stdio: ["pipe", "pipe", "pipe"],
		});
		const frames = [];
		const lines = createInterface({ input: child.stdout });
		lines.on("line", (line) => {
			if (!line.startsWith("OF:")) return;
			const msg = JSON.parse(line.slice(3));
			frames.push(msg);
			if (msg.op === "install_update") {
				child.stdin.write(
					`${JSON.stringify({ v: 2, seq: msg.seq, kind: "error", payload: { code: "UPDATE_NEXT_GENERATION" } })}\n`,
				);
			} else if (msg.op === "verify_update") {
				child.stdin.write(
					`${JSON.stringify({ v: 2, seq: msg.seq, kind: "error", payload: { code: "UPDATE_INTEGRITY" } })}\n`,
				);
			} else if (msg.op === "check_update") {
				child.stdin.write(
					`${JSON.stringify({ v: 2, seq: msg.seq, kind: "error", payload: { code: "NATIVE_OPERATION_FAILED" } })}\n`,
				);
			}
		});
		child.stdin.write(
			`${JSON.stringify({ OPENFOLIO_SESSION_TOKEN: "a".repeat(64), keys: {} })}\n`,
		);
		const [code] = await once(child, "exit");
		assert.equal(code, 0);
		assert(
			frames.some((f) => f.op === "bind_error" && f.code === "EADDRINUSE"),
			"expected bind_error frame",
		);
		const results = JSON.parse(readFileSync(join(dir, "out.json"), "utf8"));
		assert.deepEqual(results.install_update, {
			message: "UPDATE_NEXT_GENERATION",
			code: "UPDATE_NEXT_GENERATION",
		});
		assert.deepEqual(results.verify_update, {
			message: "UPDATE_INTEGRITY",
			code: "UPDATE_INTEGRITY",
		});
		assert.deepEqual(results.check_update, {
			message: "native operation failed",
			code: null,
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
