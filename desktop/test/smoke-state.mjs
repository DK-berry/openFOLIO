import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export function marker(root, name) {
	try {
		return JSON.parse(readFileSync(join(root, `${name}.json`), "utf8"));
	} catch (error) {
		if (["ENOENT", "EBUSY", "EPERM"].includes(error.code)) return;
		throw Error("invalid smoke marker");
	}
}

export async function waitForReady(root, child, timeoutMs) {
	const deadline = performance.now() + timeoutMs;
	for (;;) {
		if (marker(root, "failed")) throw Error("smoke failed");
		const ready = marker(root, "ready");
		if (ready) {
			if (
				!Number.isInteger(ready.port) ||
				ready.port < 1 ||
				ready.port > 65535 ||
				ready.port === 3210 ||
				!Number.isInteger(ready.pid) ||
				ready.pid <= 0
			)
				throw Error("invalid smoke marker");
			return ready;
		}
		if (child.exitCode !== null || child.signalCode !== null)
			throw Error("smoke exit");
		if (performance.now() >= deadline) throw Error("smoke timeout");
		await delay(50);
	}
}

// Keep recognized diagnostic categories only. Paths, URL query strings,
// bearer tokens and arbitrary WebView output must stay off the CI console.
export function safeTail(stderr) {
	return stderr
		.slice(-8192)
		.split(/\r?\n/)
		.filter(Boolean)
		.slice(-8)
		.map(
			(line) =>
				line.match(
					/\b(?:EADDRINUSE|ENOENT|EBUSY|EACCES|EPERM|ECONNREFUSED|SQLITE_BUSY|SQLITE_ERROR|WebView2|panicked|smoke failed|smoke marker failed)\b/i,
				)?.[0] ?? "[redacted]",
		);
}
