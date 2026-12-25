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
import { observeWindows } from "./windows-tree.mjs";

const data = mkdtempSync(join(tmpdir(), "of-webview-"));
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
		for (const file of [ready, pages, checks]) rmSync(file, { force: true });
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
		const child = spawn(realpathSync(process.argv[2]), args, {
			env: {
				...process.env,
				OPENFOLIO_SMOKE: "1",
				OPENFOLIO_DATA_DIR: data,
				...(process.platform === "win32"
					? { WEBVIEW2_USER_DATA_FOLDER: profile }
					: {}),
			},
			stdio: "ignore",
		});
		const exit = once(child, "exit");
		const limit = setTimeout(() => child.kill("SIGKILL"), 45000);
		try {
			for (
				let i = 0;
				i < 300 && !existsSync(ready) && child.exitCode === null;
				i++
			)
				await delay(50);
			const info = JSON.parse(readFileSync(ready, "utf8"));
			assert.notEqual(info.port, 3210);
			assert.equal(
				(await fetch(`http://127.0.0.1:${info.port}/api/health`)).status,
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
				shell: child.pid,
				...info,
				proxy: Boolean(info.proxy),
				routes: mode === "kill" ? [] : routes,
				...(await windows?.verifyExit()),
				residual: 0,
				serverErrors: 0,
			});
		} finally {
			clearTimeout(limit);
			if (!dead(child.pid)) child.kill("SIGKILL");
		}
	}
} catch (error) {
	failed = true;
	throw error;
} finally {
	cleanupWebView(data, failed);
}
