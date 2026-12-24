// npm run icons -- /path/to/approved-1024px.jpg, or regenerate from the tracked master.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

const master = "assets/brand/openfolio-icon-master.png";
if (process.argv[2]) {
	const source = sharp(process.argv[2]);
	const { width, height } = await source.metadata();
	if (width !== 1024 || height !== 1024)
		throw Error("Expected the 1024px Signal Prism original");
	// Inset beyond the JPEG's white halo. Continuous corners, tangent at each join.
	const mask = Buffer.from(
		'<svg width="1024" height="1024"><path d="M512 0H320C211 0 159 0 106 30C73 48 48 73 30 106C0 159 0 211 0 320V704C0 813 0 865 30 918C48 951 73 976 106 994C159 1024 211 1024 320 1024H704C813 1024 865 1024 918 994C951 976 976 951 994 918C1024 865 1024 813 1024 704V320C1024 211 1024 159 994 106C976 73 951 48 918 30C865 0 813 0 704 0Z"/></svg>',
	);
	await source
		.extract({ left: 168, top: 168, width: 688, height: 688 })
		.resize(1024)
		.ensureAlpha()
		.composite([{ input: mask, blend: "dest-in" }])
		.png()
		.toFile(master);
}
const dir = mkdtempSync(join(tmpdir(), "prism-"));
try {
	execFileSync(process.execPath, [
		"node_modules/@tauri-apps/cli/tauri.js",
		"icon",
		master,
		"-o",
		dir,
	]);
	for (const name of readdirSync("src-tauri/icons"))
		if (/\.(png|ico|icns)$/.test(name))
			copyFileSync(join(dir, name), join("src-tauri/icons", name));
	for (const size of [16, 32, 48, 128])
		await sharp(master)
			.resize(size)
			.sharpen({ sigma: 0.65, m1: 1.4, m2: 2 })
			.png()
			.toFile(`../extensions/folio-connector/icons/folio-${size}.png`);
	copyFileSync("icon.svg", "../src/app/icon.svg");
} finally {
	rmSync(dir, { recursive: true, force: true });
}
