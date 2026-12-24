import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

// Capture the entire parent graph in one CIM query. Never emit command lines.
// The per-run profile also identifies late or orphaned WebView2 processes.
function snapshot(profile) {
	const command = `
 $ErrorActionPreference = 'Stop'
 $rows = Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,WorkingSetSize,CommandLine | ForEach-Object {
   [pscustomobject]@{
     pid = $_.ProcessId
     parent = $_.ParentProcessId
     name = $_.Name
     bytes = [int64]$_.WorkingSetSize
     owned = ($_.Name -ieq 'msedgewebview2.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf($env:OF_PROFILE,[StringComparison]::OrdinalIgnoreCase) -ge 0)
   }
 }
 ConvertTo-Json -InputObject @($rows) -Compress
 `;
	const rows = JSON.parse(
		execFileSync(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", command],
			{
				env: { ...process.env, OF_PROFILE: profile },
				encoding: "utf8",
				windowsHide: true,
				timeout: 10000,
			},
		),
	);
	assert(Array.isArray(rows) && rows.length > 0, "Empty process snapshot");
	return rows;
}
export function descendants(rows, tracked) {
	let previous;
	do {
		previous = tracked.size;
		for (const row of rows)
			if (row.owned || tracked.has(row.parent)) tracked.add(row.pid);
	} while (previous !== tracked.size);
	return rows.filter((row) => tracked.has(row.pid));
}
export function measureTree(rows, shell, node) {
	const webviews = rows.filter(
		(p) => p.name.toLowerCase() === "msedgewebview2.exe",
	);
	const shellBytes = rows.find((p) => p.pid === shell)?.bytes;
	const nodeBytes = rows.find(
		(p) => p.pid === node && p.name.toLowerCase() === "node.exe",
	)?.bytes;
	assert(
		shellBytes > 0 &&
			nodeBytes > 0 &&
			webviews.length &&
			webviews.every((p) => p.bytes > 0),
		"Incomplete Windows working set sample",
	);
	const sum = (ps) => ps.reduce((n, p) => n + p.bytes, 0);
	return {
		shellBytes,
		nodeBytes,
		webView2Bytes: sum(webviews),
		webView2Count: webviews.length,
		treeBytes: sum(rows),
		processes: rows.map(({ pid, parent, name, bytes }) => ({
			pid,
			parent,
			name,
			bytes,
		})),
	};
}
export function observeWindows(profile, shell, node) {
	const tracked = new Set([shell]);
	const sample = () => descendants(snapshot(profile), tracked);
	const workingSet = measureTree(sample(), shell, node);
	return {
		workingSet,
		async verifyExit() {
			const until = Date.now() + 15000;
			let rows = sample();
			while (rows.length && Date.now() < until) {
				await delay(250);
				rows = sample();
			}
			assert.deepEqual(
				rows.map((p) => [p.pid, p.name]),
				[],
				"Windows process tree still alive",
			);
			return { webView2Residual: 0, treeResidual: 0 };
		},
	};
}
