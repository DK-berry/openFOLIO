import { rmSync } from "node:fs";

// WebView2 can hold profile handles briefly after all visible processes exit.
// Recursive rm uses a linear backoff for EPERM, EBUSY and ENOTEMPTY.
export function cleanupWebView(
	data,
	failed,
	platform = process.platform,
	remove = rmSync,
	warn = console.warn,
) {
	try {
		remove(data, {
			recursive: true,
			force: true,
			...(platform === "win32" && { maxRetries: 10, retryDelay: 150 }),
		});
	} catch (error) {
		if (!failed) throw error;
		warn("WebView cleanup deferred after smoke failure");
	}
}
