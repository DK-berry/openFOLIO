import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { cleanupWebView } from "./cleanup.mjs";
import { marker, safeTail, waitForReady } from "./smoke-state.mjs";
import { observeWindows } from "./windows-tree.mjs";

// Use a physical library root even when the system temp directory is an alias.
const data = mkdtempSync(join(realpathSync(tmpdir()), "of-webview-"));
const ready = join(data, "ready.json"),
	pages = join(data, "pages.txt");
const dead = (pid) => {
	try {
		process.kill(pid, 0);
		return false;
	} catch (e) {
		return e.code === "ESRCH";
	}
};
const checks = join(data, "checks.txt");
const requiredApis = [
	"/api/backfill/status",
	"/api/memory",
	"/api/models/routing",
	"/api/tasks",
	"/api/automations",
	"/api/desktop/update/status",
	"/api/desktop/import/copies",
];
const routes = [
	"/triage",
	"/backfill",
	"/library",
	"/pulse",
	"/venues",
	"/insights",
	"/settings",
];
let failed = false;
try {
	for (const mode of ["first", "restart", "kill"]) {
		for (const file of [
			ready,
			pages,
			checks,
			join(data, "phase.json"),
			join(data, "failed.json"),
			join(data, "failures.txt"),
		])
			rmSync(file, { force: true });
		// Do not restore an interrupted previous test run or alter the user's saved windows.
		const args =
			process.platform === "darwin"
				? [
						"-ApplePersistenceIgnoreState",
						"YES",
						"-NSQuitAlwaysKeepsWindows",
						"NO",
					]
				: [];
		const profile = join(data, `webview-${mode}`);
		const started = performance.now();
		let readyAt = 0,
			stage = "ready",
			stderr = "",
			timings = {};
		const child = spawn(realpathSync(process.argv[2]), args, {
			env: {
				...process.env,
				OPENFOLIO_SMOKE: "1",
				OPENFOLIO_DATA_DIR: data,
				...(process.platform === "win32"
					? { WEBVIEW2_USER_DATA_FOLDER: profile }
					: {}),
			},
			stdio: ["ignore", "ignore", "pipe"],
		});
		child.stderr.on("data", (chunk) => {
			stderr = (stderr + chunk).slice(-8192);
		});
		const exit = once(child, "exit");
		const windowsCI = process.platform === "win32";
		let limit;
		try {
			const info = await Promise.race([
				waitForReady(data, child, windowsCI ? 60000 : 30000),
				exit.then(() => {
					throw Error("smoke exit");
				}),
			]);
			readyAt = performance.now();
			timings = {
				windowMs: info.windowMs,
				spawnMs: info.spawnMs,
				engineMs: info.engineMs,
				healthMs: info.healthMs,
			};
			stage = "pages";
			limit = setTimeout(
				() => {
					stage = "pages timeout";
					child.kill("SIGKILL");
				},
				windowsCI ? 90000 : 45000,
			);
			assert.notEqual(info.port, 3210);
			assert.equal(
				(
					await fetch(`http://127.0.0.1:${info.port}/api/health`, {
						signal: AbortSignal.timeout(10000),
					})
				).status,
				401,
			);
			// A point sample at readiness, excluding WebKit helpers.
			const rssKiB = (pid) =>
				Number(
					execFileSync("/bin/ps", ["-o", "rss=", "-p", String(pid)], {
						encoding: "utf8",
					}),
				);
			if (process.platform === "darwin") {
				info.shellRssKiB = rssKiB(child.pid);
				info.nodeRssKiB = rssKiB(info.pid);
				assert(info.shellRssKiB > 0 && info.nodeRssKiB > 0);
			}
			const windows =
				process.platform === "win32"
					? observeWindows(profile, child.pid, info.pid)
					: undefined;
			if (windows)
				console.log(JSON.stringify({ mode, workingSet: windows.workingSet }));
			if (mode === "kill") child.kill("SIGKILL");
			const [code] = await exit;
			assert(!marker(data, "failed"), "smoke failed");
			if (mode !== "kill") {
				assert.equal(code, 0);
				const responses = new Set(
					readFileSync(checks, "utf8").trim().split("\n"),
				);
				for (const route of requiredApis)
					assert(responses.has(`${route} 200`), route);
				console.log({ mode, status200: requiredApis, minYear: 2000 });
				assert.deepEqual(
					readFileSync(pages, "utf8").trim().split("\n"),
					routes,
				);
			}
			for (let i = 0; i < 80 && !dead(info.pid); i++) await delay(50);
			assert(!existsSync(join(data, "failures.txt")), "unexpected HTTP 5xx");
			assert(dead(child.pid) && dead(info.pid), "residual process");
			console.log({
				mode,
				pagesMs: Math.round(performance.now() - readyAt),
				shell: child.pid,
				...info,
				proxy: Boolean(info.proxy),
				routes: mode === "kill" ? [] : routes,
				...(await windows?.verifyExit()),
				residual: 0,
				serverErrors: 0,
			});
		} catch (error) {
			const reason =
				/^(?:smoke (?:failed|exit|timeout)|invalid smoke marker)$/.test(
					error.message,
				)
					? error.message
					: "smoke check failed";
			const now = performance.now();
			const failure = marker(data, "failed"),
				phase = marker(data, "phase");
			console.error(
				JSON.stringify({
					mode,
					reason,
					stage,
					phase,
					failure,
					...timings,
					totalMs: Math.round(now - started),
					readyMs: readyAt ? Math.round(readyAt - started) : null,
					pagesMs: readyAt ? Math.round(now - readyAt) : null,
					code: child.exitCode,
					signal: child.signalCode,
					stderr: safeTail(stderr),
				}),
			);
			throw Error(reason);
		} finally {
			clearTimeout(limit);
			if (child.pid && !dead(child.pid)) {
				child.kill("SIGKILL");
				await exit.catch(() => {});
			}
		}
	}
} catch (error) {
	failed = true;
	throw error;
} finally {
	cleanupWebView(data, failed);
}
