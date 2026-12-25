import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import spdx from "spdx-license-list/full.js";

const target = execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(
	/^host: (.+)$/m,
)?.[1];
if (!target) throw Error("Missing Rust host");
const build = process.env.OPENFOLIO_BUILD || "development";
const lines = [
	`Build ${build}`,
	"openFOLIO • Folio Community 4cecd5e",
	"https://www.sqlite.org/copyright.html • SQLite public domain",
];
const texts = new Map();
const components = [];
const read = (file) => readFileSync(file, "utf8").trim();
function index(text) {
	if (!texts.has(text)) texts.set(text, texts.size + 1);
	return texts.get(text);
}
function add(scope, name, version, license, dir, source, extra = []) {
	if (!license) throw Error(`Missing license for ${name}`);
	const files =
		dir && existsSync(dir)
			? readdirSync(dir, { withFileTypes: true })
					.filter(
						(f) =>
							f.isFile() &&
							/^(licen[sc]e|copying|notice|thirdpartynotices|copyright|unlicense)([-.].*)?$/i.test(
								f.name,
							),
					)
					.map((f) => join(dir, f.name))
			: [];
	const references = new Set(
		[...files, ...extra].map(read).filter(Boolean).map(index),
	);
	// Preserve attribution above. Also provide standard texts for packages that
	// omit license files and for optional binaries absent on this build host.
	// Keep the complete SPDX expression and the upstream exception text.
	// Only strip a WITH clause for lookup if its exact license file was indexed.
	const lookup = license.replace(
		/([\w.-]+) WITH ([\w.-]+)/g,
		(_, base, exception) => {
			const suffix = `LICENSE-${base}_WITH_${exception}`;
			if (!files.some((file) => file === join(dir, suffix) && read(file)))
				throw Error(`Missing SPDX exception for ${name}`);
			return base;
		},
	);
	for (const id of lookup.replaceAll("/", " OR ").split(/[ ()]+/)) {
		if (!id || id === "AND" || id === "OR") continue;
		if (!spdx[id]) throw Error(`Unknown SPDX license: ${id} for ${name}`);
		references.add(index(spdx[id].licenseText));
	}
	if (!references.size) throw Error(`Missing license text for ${name}`);
	components.push({
		scope,
		name,
		version,
		license,
		source,
		noticeIds: [...references],
	});
	lines.push(
		`[${scope}] ${name} ${version} ${license} ${source} ${[...references].map((i) => `#${i}`).join(", ")}`,
	);
}
const cargo = JSON.parse(
	execFileSync(
		"cargo",
		[
			"metadata",
			"--locked",
			"--all-features",
			"--filter-platform",
			target,
			"--format-version",
			"1",
		],
		{ cwd: "src-tauri", encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
	),
);
for (const pkg of cargo.packages.filter((p) => p.source)) {
	add(
		"cargo",
		pkg.name,
		pkg.version,
		pkg.license,
		dirname(pkg.manifest_path),
		`https://crates.io/crates/${pkg.name}/${pkg.version}`,
	);
}
add(
	"project",
	"openFOLIO",
	JSON.parse(read("package.json")).version,
	"MIT",
	"..",
	"https://github.com/DK-berry/openFOLIO",
);
const nodeDir =
	process.platform === "win32"
		? dirname(process.execPath)
		: dirname(dirname(process.execPath));
const nodeLicense = ["LICENSE", "LICENSE.txt", "LICENSE.md"]
	.map((n) => join(nodeDir, n))
	.find((f) => existsSync(f));
if (!nodeLicense)
	throw Error("Use a Node 24 distribution with the original LICENSE");
add(
	"runtime",
	"Node.js",
	process.version,
	"MIT",
	nodeDir,
	"https://nodejs.org/",
);
const engine = "src-tauri/engine/node_modules";
const lock = JSON.parse(read("../package-lock.json")).packages;
const staged = new Set();
for (const name of readdirSync(engine)) {
	for (const dir of name.startsWith("@")
		? readdirSync(join(engine, name)).map((s) => `${name}/${s}`)
		: [name]) {
		const file = join(engine, dir, "package.json");
		if (!existsSync(file)) continue;
		const pkg = JSON.parse(read(file));
		if (lock[`node_modules/${dir}`]?.version !== pkg.version)
			throw Error(`Untracked dependency ${dir}`);
		staged.add(dir);
	}
}
for (const [path, pkg] of Object.entries(
	/** @type {Record<string,any>} */ (lock),
)) {
	if (!path) continue;
	const name = pkg.name || path.split("node_modules/").at(-1);
	const scope =
		staged.has(name) && path === `node_modules/${name}`
			? "standalone"
			: lock[""].dependencies[name]
				? "app-dependency"
				: "lock";
	const dir = join("..", path);
	const extra = [];
	if (scope === "standalone") {
		const lib = join(dir, name === "next" ? "dist/compiled" : "lib");
		if (existsSync(lib))
			for (const f of readdirSync(lib, { recursive: true, encoding: "utf8" })) {
				if (/(?:^|[/\\.]|-)LICEN[SC]E(?:\.txt|\.md)?$/i.test(f))
					extra.push(join(lib, f));
			}
	}
	add(scope, name, pkg.version, pkg.license, dir, pkg.resolved || "npm", extra);
}
for (const [text, id] of texts) lines.push(`\n#${id}\n${text}`);
writeFileSync("src-tauri/NOTICES.txt", lines.join("\n"));
writeFileSync(
	"src-tauri/SBOM.json",
	JSON.stringify({
		build,
		target,
		nodeSha256: createHash("sha256")
			.update(readFileSync(process.execPath))
			.digest("hex"),
		components,
	}),
);
console.log(
	"SBOM",
	target,
	components.length,
	"components",
	texts.size,
	"notice texts",
);
