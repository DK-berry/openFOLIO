import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const pubkey = process.env.TAURI_SIGNING_PUBLIC_KEY?.trim();
if (
	!pubkey ||
	!process.env.TAURI_SIGNING_PRIVATE_KEY ||
	!Buffer.from(pubkey, "base64")
		.toString("utf8")
		.startsWith("untrusted comment:")
)
	throw Error("A Tauri updater signing pair is required");
const config = JSON.parse(
	readFileSync(
		new URL("../src-tauri/tauri.signed.conf.json", import.meta.url),
		"utf8",
	),
);
config.plugins.updater.pubkey = pubkey;
const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
const child = spawnSync(
	process.execPath,
	[
		cli,
		"build",
		"--features",
		"signed-updates",
		"--config",
		JSON.stringify(config),
	],
	{ stdio: "inherit" },
);
process.exitCode = child.status ?? 1;
