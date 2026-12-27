import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const { version } = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const engine = resolve(process.argv[2] || "src-tauri/engine");
// Use a physical library root even when the system temp directory is an alias.
const data = mkdtempSync(join(realpathSync(tmpdir()), "of-engine-"));
const library = join(data, "v0.13", randomBytes(16).toString("hex"));
const backup = mkdtempSync(join(tmpdir(), "of-backup-"));
const bind = createServer().listen(0, "127.0.0.1");
await once(bind, "listening");
const address = bind.address();
assert(address && typeof address !== "string");
const port = address.port;
assert.notEqual(port, 3210);
bind.close();
const base = `http://127.0.0.1:${port}`;
const token = randomBytes(32).toString("hex");
const headers = {
	cookie: "",
	authorization: `Bearer ${token}`,
	"Content-Type": "application/json",
};
const env = {
	HOSTNAME: "127.0.0.1",
	PORT: String(port),
	OPENFOLIO_ORIGINAL_ROOT: data,
	FOLIO_DATA_DIR: library,
	OPENFOLIO_LIBRARY_ROOT: library,
	FOLIO_DISABLE_SCHEDULERS: "1",
	NO_PROXY: "127.0.0.1,localhost,::1",
	NODE_USE_ENV_PROXY: "1",
};
for (const k of [
	"HOME",
	"USERPROFILE",
	"PATH",
	"APPDATA",
	"LOCALAPPDATA",
	"SystemRoot",
	"TEMP",
	"TMP",
	"TMPDIR",
	"HTTP_PROXY",
	"ALL_PROXY",
	"HTTPS_PROXY",
])
	if (process.env[k]) env[k] = process.env[k];
const node = spawn(
	join(engine, process.platform === "win32" ? "node.exe" : "node"),
	["boot.cjs"],
	{ env, cwd: engine, stdio: ["pipe", "pipe", "inherit"] },
);
const close = once(node, "close");
const out = createInterface({ input: node.stdout });
const ready = Promise.withResolvers();
const activated = Promise.withResolvers();
let writes = 0;
out.on("line", (line) => {
	if (!line.startsWith("OF:")) return;
	const msg = JSON.parse(line.slice(3));
	if (msg.op === "listening") ready.resolve();
	if (msg.op === "activated") activated.resolve();
	if (msg.op === "check_update") {
		assert.equal(msg.v, 2);
		assert(Number.isSafeInteger(msg.seq));
		node.stdin.write(
			`${JSON.stringify({
				v: 2,
				seq: msg.seq,
				kind: "result",
				payload: { current: version, latest: version, available: false },
			})}\n`,
		);
	}
	if (msg.op === "vault") {
		writes++;
		node.stdin.write(`${JSON.stringify({ seq: msg.seq, ok: true })}\n`);
	}
});
node.stdin.write(
	`${JSON.stringify({ OPENFOLIO_SESSION_TOKEN: token, keys: { backup: randomBytes(32).toString("hex") } })}\n`,
);
const api = async (path, input, method = "POST") => {
	const resp = await fetch(base + path, {
		headers,
		method: input ? method : "GET",
		body: input ? JSON.stringify(input) : undefined,
	});
	assert.equal(resp.status, 200, path);
	return resp;
};
const desk = async (input) => (await api("/api/desktop", input)).json();
try {
	await Promise.race([
		ready.promise,
		close.then(() => {
			throw Error("engine exited");
		}),
		new Promise((_, reject) =>
			setTimeout(() => reject(Error("timeout")), 10000).unref(),
		),
	]);
	for (const route of [
		"/api/health",
		"/api/models",
		"/api/desktop",
		"/api/venues",
		"/api/connector/health",
		"/api/gallery/clips",
		"/api/desk/board",
		"/triage",
	]) {
		assert.equal((await fetch(base + route)).status, 401);
	}
	assert.equal(
		(
			await fetch(`${base}/api/health`, {
				headers: { ...headers, origin: "https://example.org" },
			})
		).status,
		401,
	);
	assert.equal((await (await api("/api/health")).json()).ok, true);
	assert.equal((await fetch(`${base}/api/models`, { headers })).status, 401);
	node.stdin.write(`${JSON.stringify({ v: 2, kind: "healthy" })}\n`);
	await Promise.race([
		activated.promise,
		close,
		new Promise((_, reject) =>
			setTimeout(() => reject(Error("activation timeout")), 10000).unref(),
		),
	]);
	assert.equal(
		join(
			data,
			"v0.13",
			readFileSync(join(data, "v0.13", "entry", "current"), "utf8"),
		),
		library,
	);
	const auth = await fetch(`${base}/_session`, { method: "POST", headers });
	assert.equal(auth.status, 204);
	const cookie = auth.headers.get("set-cookie").split(";")[0];
	assert.equal(
		(await fetch(`${base}/api/health`, { headers: { cookie } })).status,
		200,
	);
	assert.equal(
		(await fetch(`${base}/_session`, { method: "POST", headers })).status,
		401,
	);
	for (const route of ["/api/health", "/api/desktop", "/triage"])
		assert.equal((await fetch(base + route, { headers })).status, 401);
	headers.authorization = "";
	headers.cookie = cookie;
	const librarySession = (
		await fetch(`${base}/api/collections`, { method: "HEAD", headers })
	).headers.get("X-Library-Session");
	assert(librarySession);
	for (const path of ["/api/gallery/clips", "/api/desk/board"]) {
		assert.equal((await fetch(base + path, { headers })).status, 403);
		const response = await fetch(base + path, {
			headers: { ...headers, "X-Library-Session": librarySession },
		});
		assert.equal(response.status, 200, path);
		const result = await response.json();
		if (path === "/api/gallery/clips") assert.equal(result.counts.all, 0);
		else assert.deepEqual(result.board.presentationOrder, []);
	}
	const checkUrl = `${base}/api/desktop/update/check`;
	assert.equal(
		(await fetch(checkUrl, { method: "POST", headers })).status,
		401,
	);
	const checked = await fetch(checkUrl, {
		method: "POST",
		headers: { ...headers, origin: base },
	});
	assert.equal(checked.status, 200);
	const info = await checked.json();
	assert.equal(info.available, false);
	assert.deepEqual(
		(await (await api("/api/desktop/update/status")).json()).info,
		info,
	);
	assert.deepEqual(await (await api("/api/desktop/import/copies")).json(), {
		activeLibrary: "",
		reclaimableBytes: 0,
		copies: [],
	});
	for (const path of ["/api/profile", "/api/desktop"]) {
		const workspace = await (await api(path)).json();
		assert.equal(workspace.onboardingCompleted, false);
		assert.equal(workspace.totalPapersCount, 0);
	}
	assert.equal(
		(await (await api("/api/radar/counts?stream=backfill")).json()).totalAll,
		0,
	);
	assert.equal((await (await api("/api/models/routing")).json()).ready, false);
	assert.equal((await api("/api/news?cachedOnly=1")).status, 200);
	node.stdin.write(`${JSON.stringify({ v: 2, kind: "resumed" })}\n`);

	const first = await fetch(`${base}/triage`, { headers });
	const policy = first.headers.get("content-security-policy") || "";
	const nonce = policy.match(/script-src 'self' 'nonce-([^']+)'/);
	assert(nonce);
	assert(
		!policy
			.split(";")
			.find((x) => x.includes("script-src"))
			?.includes("unsafe-inline"),
	);
	const html = await first.text();
	assert(html.includes(`nonce="${nonce[1]}"`));
	const again = await fetch(`${base}/triage`, { headers });
	assert(!again.headers.get("content-security-policy")?.includes(nonce[1]));
	// Invalid/oversized parent frames must not crash the engine or poison the next frame.
	node.stdin.write("{invalid}\n");
	node.stdin.write(`${"a".repeat(530000)}\n`);
	node.stdin.write(
		`${JSON.stringify({ v: 2, kind: "result", seq: 0, payload: {} })}\n`,
	);
	assert.equal((await api("/api/health")).status, 200);
	if (process.env.OF_BROWSER)
		await (await import("./browser.mjs")).verifyBrowser(engine, base, cookie);
	await api("/api/backup", { targetDir: backup }, "PATCH");
	const { snapshot } = await (await api("/api/backup", {})).json();
	const restored = await (
		await api("/api/backup", { snapshot, confirm: true }, "PUT")
	).json();
	assert(restored.restartRequired);
	assert.equal(
		readFileSync(join(library, "next-library"), "utf8"),
		restored.library,
	);
	console.log("Encrypted restore copy verified");
	const { code } = await desk({ action: "pair" });
	const extHeaders = {
		origin: "chrome-extension://abc",
		"x-folio-connector": code.split(".")[1],
	};
	assert.equal(
		(await fetch(checkUrl, { method: "POST", headers: extHeaders })).status,
		401,
	);
	assert.equal(
		(await fetch(`${base}/api/connector/health`, { headers: extHeaders }))
			.status,
		200,
	);
	assert.equal(
		(await fetch(`${base}/api/models`, { headers: extHeaders })).status,
		401,
	);
	assert.equal(
		(
			await fetch(`${base}/api/connector/health`, {
				headers: { origin: extHeaders.origin },
			})
		).status,
		401,
	);
	const secret = randomBytes(28).toString("hex");
	for (const path of [
		"/api/desktop/update/check",
		"/api/desktop/import/start",
		"/api/publishers/downloads",
		"/api/memory",
		"/api/automations",
	]) {
		assert.equal(
			(await fetch(base + path, { headers: extHeaders })).status,
			401,
		);
	}
	const saved = await api(
		"/api/models",
		{ providerUpdate: { id: "deepseek", apiKey: secret } },
		"PUT",
	);
	assert(!(await saved.text()).includes(secret));
	assert(
		!readFileSync(join(library, "ai-models.json"), "utf8").includes(secret),
	);
	assert.equal(writes, 1);
	await api(
		"/api/models",
		{
			providerUpdate: { id: "deepseek", baseUrl: "https://api.example.org/v1" },
		},
		"PUT",
	);
	assert.equal(writes, 2);
	const afterChange = await (await api("/api/models")).json();
	assert.equal(
		afterChange.providers.find((p) => p.id === "deepseek").hasKey,
		false,
	);
	await api(
		"/api/models",
		{ providerUpdate: { id: "deepseek", clearKey: true } },
		"PUT",
	);
	assert.equal(writes, 3);
	const state = await desk();
	assert.equal(
		state.app.version,
		JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		).version,
	);
	console.log("authorization, SQLite and vault transport passed", {
		version: state.app.version,
		accounts: state.accounts.map(({ id, installed }) => ({ id, installed })),
		proxyConfigured: Boolean(state.proxy.effective),
	});
	if (process.env.OF_LIVE) {
		const agy = { mode: "agy", model: "gemini-4-neon-low" };
		console.log(
			"agy models",
			(await desk({ action: "models" })).models?.length,
		);
		await Promise.all(
			[agy, { mode: "codex" }].map(async (selection) => {
				const result = await desk({ action: "test", selection });
				console.log(selection.mode, {
					ok: result.ok,
					elapsedMs: result.elapsedMs,
				});
				assert.equal(result.ok, true, selection.mode);
			}),
		);
		await desk({ action: "save", selection: agy });
	}
	const started = Date.now();
	const stream = await api("/api/desktop/recommend", {
		topic: "综合领域 / General discovery",
	});
	const events = (await stream.text())
		.split("\n")
		.filter((line) => line.startsWith("data: "))
		.map((line) => JSON.parse(line.slice(6)));
	const done = events.at(-1);
	console.log({
		ms: Date.now() - started,
		events: events.length,
		verificationMs: done.verificationMs,
		generated: done.generated,
		verified: done.verified,
		total: done.total,
	});
	console.log(done.rows?.map((row) => [row.abbr, row.issn, row.evidence]));
	assert(done.total >= 12 && done.total <= 25);
	assert.equal(done.checked, done.total);
	assert.equal(events.filter((e) => e.item).length, done.total);
	const unknown = {
		abbr: "Niche",
		fullName: "Niche Journal",
		kind: "journal",
		connectorType: "openalex",
		connectorConfig: { byTitle: true },
		enabled: true,
	};
	const manual = await fetch(`${base}/api/venues`, {
		method: "POST",
		headers,
		body: JSON.stringify(unknown),
	});
	assert.equal(manual.status, 201);
	const created = await manual.json();
	assert.equal(created.enabled, true);
	const changed = await api(
		`/api/venues/${created.id}`,
		{ connectorConfig: { issn: "0028-0836" } },
		"PATCH",
	);
	assert.equal((await changed.json()).connectorConfig.issn, "0028-0836");
	for (const name of ["CSUR", "Lancet", "PRL", "Proc IEEE", "AER", "Ann Stat"])
		assert(done.rows.some((v) => v.abbr === name && v.verified));
} finally {
	node.stdin.end();
	await close;
	rmSync(backup, { recursive: true, force: true });
	rmSync(data, { recursive: true, force: true });
}
