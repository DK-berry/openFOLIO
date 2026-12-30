import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { inspectEngine, normalized, runtimePath } from "./engine-files.mjs";

const override = process.env.OPENFOLIO_NODE_BINARY;
const nvm = join(
	process.env.NVM_DIR || join(homedir(), ".nvm"),
	"versions/node",
);
const candidates = override
	? [resolve(override)]
	: [
			process.execPath,
			...(existsSync(nvm)
				? readdirSync(nvm)
						.filter((n) => n.startsWith("v24."))
						.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
						.map((n) => join(nvm, n, "bin/node"))
				: []),
			"/opt/homebrew/opt/node@24/bin/node",
			"/usr/local/opt/node@24/bin/node",
		];
const binary = candidates.find((file) => {
	if (!existsSync(file)) return false;
	try {
		return (
			execFileSync(
				file,
				[
					"-p",
					"[process.versions.node.split('.')[0],process.release.lts,process.features.tls,process.arch,process.platform].join(':')",
				],
				{ encoding: "utf8" },
			).trim() === `24:Krypton:true:${process.arch}:${process.platform}`
		);
	} catch {
		return false;
	}
});
if (!binary)
	throw Error(
		"Install official Node 24 LTS for this architecture or set OPENFOLIO_NODE_BINARY to its executable",
	);
if (realpathSync(binary) !== realpathSync(process.execPath)) {
	execFileSync(binary, ["build.mjs"], { stdio: "inherit" });
	process.exit(0);
}
const digest = createHash("sha256")
	.update(readFileSync(process.execPath))
	.digest("hex");
console.log("Bundling Node", process.version, "SHA-256", digest);
process.env.OPENFOLIO_DESKTOP_BUILD = "1";
const root = resolve("..");
if (readdirSync(root).some((n) => n.startsWith(".env") && n !== ".env.example"))
	throw Error("Package from a clean checkout without env files");
const runtime = process.platform === "win32" ? "node.exe" : "node";
const engine = resolve("src-tauri/engine");
const run = (args, cwd = root) =>
	execFileSync(process.execPath, args, { cwd, stdio: "inherit" });
run(["node_modules/next/dist/bin/next", "build"]);

for (const dir of ["dist", engine]) {
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir);
}
const copy = (from, to) =>
	cpSync(resolve(root, from), join(engine, to), {
		recursive: true,
		dereference: true,
	});
const standalone = join(root, ".next/standalone");
cpSync(standalone, engine, {
	recursive: true,
	dereference: true,
	filter: (source) => {
		const file = relative(standalone, source).replaceAll("\\", "/");
		return file !== ".next/node_modules" && runtimePath(file);
	},
});
// Never embed the checkout or the developer home directory in the artifact.
const server = join(engine, "server.js");
const roots = new Set([root, root.replaceAll("\\", "/")]);
let entry = readFileSync(server, "utf8");
for (const dir of roots)
	entry = entry.replaceAll(JSON.stringify(dir), "__dirname");
writeFileSync(server, entry);

// Next's trace manifest retains appDir and bundler roots independently of
// server.js. The sidecar always runs with the standalone directory as cwd.
const trace = join(engine, ".next/required-server-files.json");
const traced = JSON.stringify(
	JSON.parse(readFileSync(trace, "utf8")),
	(_, value) =>
		typeof value === "string" && normalized(value) === normalized(root)
			? "."
			: value,
);
for (const dir of roots) {
	const fragment = JSON.stringify(dir).slice(1, -1);
	if (
		traced.includes(fragment) ||
		readFileSync(server, "utf8").includes(fragment)
	)
		throw Error("Standalone metadata contains the build path");
}
writeFileSync(trace, traced);

// No Draft Mode cookies reach Next. The application uses HTTP route handlers
// exclusively. Refuse to strip Server Function material if that ever changes.
for (const name of ["prerender-manifest.json", "server/preview-props.json"]) {
	const file = join(engine, ".next", name);
	const manifest = JSON.parse(readFileSync(file, "utf8"));
	const preview = manifest.preview ?? manifest;
	delete preview.previewModeSigningKey;
	delete preview.previewModeEncryptionKey;
	writeFileSync(file, JSON.stringify(manifest));
}
const actions = join(engine, ".next/server/server-reference-manifest");
const manifest = JSON.parse(readFileSync(`${actions}.json`, "utf8"));
if (
	Object.keys(manifest.node).length ||
	Object.keys(manifest.edge).length ||
	!manifest.encryptionKey
)
	throw Error("Review standalone Server Function key handling");
const js = readFileSync(`${actions}.js`, "utf8").replaceAll(
	manifest.encryptionKey,
	"",
);
delete manifest.encryptionKey;
writeFileSync(`${actions}.json`, JSON.stringify(manifest));
writeFileSync(`${actions}.js`, js);

// Tauri resources do not retain Turbopack symlinks. Use relocatable CommonJS aliases.

const aliases = join(engine, ".next/node_modules");
mkdirSync(aliases, { recursive: true });
for (const alias of readdirSync(join(standalone, ".next/node_modules"))) {
	const target = alias.replace(/-[0-9a-f]{16}$/, "");
	if (target === alias) throw Error("Unexpected standalone alias");
	writeFileSync(
		join(aliases, `${alias}.js`),
		`module.exports=require(${JSON.stringify(target)});`,
	);
}
for (const name of [
	".next/static",
	"drizzle",
	"src/server/db/migrations",
	"data/presets",
	"extensions/folio-connector",
	"public",
]) {
	if (existsSync(join(root, name)))
		cpSync(join(root, name), join(engine, name), {
			recursive: true,
			filter: (source) =>
				!source.endsWith(".map") && !source.endsWith(".nft.json"),
		});
}
// Ignore node-gyp output even when a Windows trace includes the full package.
const sqlitePackage = "node_modules/better-sqlite3";
const prebuilds = `${sqlitePackage}/prebuilds`;
rmSync(join(engine, prebuilds), { recursive: true, force: true });
const sqlite = `${prebuilds}/${process.platform}-${process.arch}.node`;
copy(sqlite, sqlite);
for (const name of readdirSync(join(root, sqlitePackage))) {
	if (/^(LICENSE|NOTICE)(?:\.\w+)?$/i.test(name))
		copy(`${sqlitePackage}/${name}`, `${sqlitePackage}/${name}`);
}
// Only prune the staged standalone tree. The developer checkout and the
// browser test runner retain their complete dependencies.
function bytes(file) {
	if (!existsSync(file)) return 0;
	const info = statSync(file);
	return info.isDirectory()
		? readdirSync(file).reduce((sum, name) => sum + bytes(join(file, name)), 0)
		: info.size;
}
function prune(label, paths) {
	const before = bytes(engine);
	for (const file of paths)
		rmSync(join(engine, file), { recursive: true, force: true });
	console.log(label, {
		before,
		after: bytes(engine),
		removed: before - bytes(engine),
	});
}
const img = join(engine, "node_modules/@img");
const sharp = existsSync(img)
	? readdirSync(img)
			.filter((n) => n.startsWith("sharp-") || n === "colour")
			.map((n) => `node_modules/@img/${n}`)
	: [];
prune("Sharp", ["node_modules/sharp", ...sharp]);
prune(
	"Font metrics",
	["capsize-font-metrics.json", "font-utils.js"].map(
		(n) => `node_modules/next/dist/server/${n}`,
	),
);
prune("Playwright test layer", ["node_modules/playwright"]);
const registry = "node_modules/playwright-core/browsers.json";
copy(registry, registry);
prune(
	"Playwright UI",
	["dashboard", "htmlReport", "recorder", "traceViewer"].map(
		(n) => `node_modules/playwright-core/lib/vite/${n}`,
	),
);
for (const dir of ["drizzle/meta", "src/server/db/migrations/meta"]) {
	prune(
		dir,
		readdirSync(join(engine, dir))
			.filter((n) => n.endsWith("_snapshot.json"))
			.map((n) => join(dir, n)),
	);
}
copy(process.execPath, runtime);
if (
	createHash("sha256")
		.update(readFileSync(join(engine, runtime)))
		.digest("hex") !== digest
)
	throw Error("Runtime copy mismatch");
await import("./notices.mjs");
copy("desktop/boot.cjs", "boot.cjs");
inspectEngine(engine, root);
run(["scripts/check-neutral.mjs", "--dir", engine]);
execFileSync(
	join(engine, runtime),
	[
		"-e",
		`const db = new (require('better-sqlite3'))(':memory:');
		db.exec('CREATE TABLE probe(value INTEGER); INSERT INTO probe VALUES (42)');
		require('node:assert/strict').equal(db.prepare('SELECT value FROM probe').pluck().get(), 42);
		db.close();`,
	],
	{ cwd: engine },
);
for (const [lang, slogan, loading, privacy, recovery] of [
	[
		"zh-CN",
		"你的本地开源科研雷达",
		"正在启动本地科研文献库与学术引擎…",
		"文库保存在本机。联网检索、云端大模型与云盘备份会按需发送相关内容。",
		"无法安全打开文库。若刚导入或恢复，请勿假定切换成功。保留原库、副本和入口文件，完全退出所有版本后重开，核对当前文库。若仍失败，请检查磁盘空间、文库和附件完整性。",
	],
	[
		"en",
		"Your local, open-source research radar",
		"Starting your library and research tools…",
		"Your library stays on this device. Online searches, cloud models and cloud backups send relevant content as needed.",
		"Unable to open your library safely. An import or restore may not have taken effect. Keep all libraries and entry files. Quit all versions, reopen and check the selected library. If this persists, check free space and the integrity of your library and attachments.",
	],
]) {
	const html = (body) =>
		`<!doctype html><html lang="${lang}"><head><meta charset=utf-8><meta name="viewport" content="width=device-width,initial-scale=1"><title>openFOLIO · ${slogan}</title><link rel="stylesheet" href="start.css"></head><body><main class="splash"><div class="mark-wrap"><img src="mark.png" width="76" height="76" alt="openFOLIO"></div><h1>openFOLIO</h1>${body}</main></body></html>`;
	writeFileSync(
		lang === "en" ? "dist/index-en.html" : "dist/index.html",
		html(
			`<p class="slogan">${slogan}</p><p class="subtitle">${loading}</p><div class="track" aria-hidden="true"><div class="bar"></div></div><p class="footnote">${privacy}</p>`,
		),
	);
	writeFileSync(
		lang === "en" ? "dist/error-en.html" : "dist/error-zh.html",
		html(`<p role="alert">${recovery}</p>`),
	);
}
writeFileSync(
	"dist/start.css",
	":root{color-scheme:light dark;--bg:#f7f7f5;--ink:#18181b;--muted:#646873;--line:rgba(15,23,42,.08);--accent:#0066cc;--track:rgba(15,23,42,.08)}@media(prefers-color-scheme:dark){:root{--bg:#0b0d11;--ink:#f2f4f8;--muted:#9aa4b2;--line:rgba(255,255,255,.1);--accent:#58a6ff;--track:rgba(255,255,255,.12)}}*{box-sizing:border-box;margin:0}body{min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,'SF Pro Text','PingFang SC',system-ui,sans-serif;-webkit-font-smoothing:antialiased;user-select:none}.splash{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;padding:32px;max-width:540px}.mark-wrap{width:76px;height:76px;display:grid;place-items:center}.mark-wrap img{display:block;width:76px;height:76px;border-radius:18px;filter:drop-shadow(0 12px 24px rgba(15,23,42,.2))}@media(prefers-color-scheme:dark){.mark-wrap img{box-shadow:0 0 0 1px rgba(255,255,255,.12),0 14px 32px rgba(0,0,0,.55);filter:none}}h1{margin-top:8px;font-size:22px;font-weight:650;letter-spacing:-.03em;line-height:1.2}.slogan{font-size:14.5px;font-weight:550;letter-spacing:-.01em;color:var(--ink);opacity:.88}.subtitle{margin-top:2px;font-size:13px;color:var(--muted)}.track{width:184px;height:4px;border-radius:999px;background:var(--track);overflow:hidden;margin-top:8px}.bar{width:46%;height:100%;border-radius:999px;background:var(--accent);animation:slide 1.4s cubic-bezier(.4,0,.2,1) infinite}.footnote{margin-top:16px;font-size:11.5px;color:var(--muted);opacity:.8;line-height:1.55}@keyframes slide{0%{transform:translateX(-110%)}100%{transform:translateX(260%)}}@media(prefers-reduced-motion:reduce){.bar{animation:none;width:62%;margin:0 auto}}",
);
cpSync("src-tauri/icons/128x128@2x.png", "dist/mark.png");
