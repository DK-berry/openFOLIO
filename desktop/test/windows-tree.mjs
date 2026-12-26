import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

// Capture the entire parent graph in one CIM query. Never emit command lines.
// The per-run profile also identifies late or orphaned WebView2 processes.
export const snapshotCommand = `
 $ErrorActionPreference = 'Stop'
 $rows = Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,CreationDate,WorkingSetSize,CommandLine | ForEach-Object {
   # Windows PowerShell 5.1 needs the conditional outside this hashtable.
   $created = $null
   if ($null -ne $_.CreationDate) { $created = $_.CreationDate.ToUniversalTime().ToString('o') }
   [pscustomobject]@{
     pid = $_.ProcessId
     parent = $_.ParentProcessId
     created = $created
     name = $_.Name
     bytes = [int64]$_.WorkingSetSize
     owned = ($_.Name -ieq 'msedgewebview2.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf($env:OF_PROFILE,[StringComparison]::OrdinalIgnoreCase) -ge 0)
   }
 }
 ConvertTo-Json -InputObject @($rows) -Compress
 `;
export function snapshot(profile) {
	const rows = JSON.parse(
		execFileSync(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", snapshotCommand],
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
	// Windows retains the original parent PID even after the PID is reused.
	// Keep its lifetime bounds so late orphans still count after their parent exits.
	for (const row of rows) {
		const prior = tracked.get(row.pid);
		if (!prior) continue;
		assert(row.created, "Missing Windows process creation time");
		if (row.created !== prior.created) prior.replaced ??= row.created;
	}
	let changed;
	do {
		changed = false;
		for (const row of rows) {
			let parent = tracked.get(row.parent);
			if (!row.owned && !parent) continue;
			assert(row.created, "Missing Windows process creation time");
			const previous = tracked.get(row.pid);
			if (previous?.created === row.created) continue;
			// A newer process from this profile may already own the same PID.
			while (parent && row.created < parent.created) parent = parent.previous;
			if (
				!row.owned &&
				(!parent || (parent.replaced && row.created >= parent.replaced))
			)
				continue;
			tracked.set(row.pid, { created: row.created, previous });
			changed = true;
		}
	} while (changed);
	return rows.filter(
		(row) =>
			tracked.has(row.pid) && tracked.get(row.pid).created === row.created,
	);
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
	const first = snapshot(profile);
	const created = first.find((row) => row.pid === shell)?.created;
	assert(created, "Missing Windows shell creation time");
	const tracked = new Map([[shell, { created }]]);
	const sample = () => descendants(snapshot(profile), tracked);
	const workingSet = measureTree(descendants(first, tracked), shell, node);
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
