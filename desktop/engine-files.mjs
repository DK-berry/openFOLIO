import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// A standalone trace can include the checkout itself on Windows. Admit
// runtime roots only, before following links (especially absolute junctions).
const nextFiles = new Set([
	"BUILD_ID",
	"app-path-routes-manifest.json",
	"build-manifest.json",
	"package.json",
	"prerender-manifest.json",
	"required-server-files.json",
	"routes-manifest.json",
]);
// Keep the traced production module families, plus Sharp and Playwright
// until build.mjs records their separate removal totals. Never ship an
// incidental second dependency tree from a developer checkout.
const families = new Set([
	"@emnapi/runtime",
	"@next/env",
	"@swc/helpers",
	"client-only",
	"detect-libc",
	"next",
	"pdfjs-dist",
	"playwright-core",
	"react",
	"react-dom",
	"semver",
	"styled-jsx",
	"tslib",
	"scheduler",
	"playwright",
	"sharp",
]);
const buildOnly =
	/(?:^|\/)(?:\.git|\.cache|\.bin|\.turbo|\.env(?:\..*)?)(?:\/|$)|\.(?:nft\.json|map|tsbuildinfo|[cm]?tsx?|rs|cc|cpp|h|pdb|log)$/i;
export function runtimePath(path) {
	const file = path.replaceAll("\\", "/");
	if (buildOnly.test(file)) return false;
	const [top, sub] = file.split("/");
	if (!file || file === "server.js" || file === "package.json") return true;
	if (top === "node_modules") {
		if (!sub) return true;
		if (sub === "better-sqlite3") {
			const entry = file.split("/").slice(2).join("/");
			return (
				!entry ||
				entry === "package.json" ||
				/^(LICENSE|NOTICE)(?:\.\w+)?$/i.test(entry) ||
				/^lib(?:\/|$)/.test(entry) ||
				/^prebuilds(?:\/[\w-]+\.node)?$/.test(entry)
			);
		}
		if (sub === "@img") return true;
		if (!sub.startsWith("@")) return families.has(sub);
		const pkg = file.split("/")[2];
		return pkg
			? families.has(`${sub}/${pkg}`)
			: ["@next", "@swc", "@emnapi"].includes(sub);
	}
	if (top !== ".next") return false;
	return (
		!sub ||
		sub === "server" ||
		sub === "static" ||
		sub === "node_modules" ||
		nextFiles.has(sub)
	);
}
export function stagedPath(path) {
	const file = path.replaceAll("\\", "/");
	if (
		buildOnly.test(file) ||
		/^node_modules\/(?:@img|sharp|playwright)(?:\/|$)/.test(file)
	)
		return false;
	return (
		runtimePath(file) ||
		/^(?:node(?:\.exe)?|boot\.cjs|(?:drizzle|src\/server\/db\/migrations)\/(?:[^/]+\.sql|meta\/_journal\.json)|data\/presets\/[^/]+\.seed\.json|extensions\/folio-connector\/.+|public\/.+)$/.test(
			file,
		)
	);
}
export function normalized(text) {
	return text.replace(/\\+/g, "/").toLowerCase();
}
// PostCSS contains "match:/a/...". Rust strings can adjoin a drive letter.
export function containsBuildPath(text, root) {
	const content = normalized(text);
	return (
		content.includes(normalized(root)) ||
		/\b[a-z]:\/a\/[\w.-]+\/[\w.-]+\b|[a-z]:\/(?:users\/runneradmin|hostedtoolcache)\b/.test(
			content,
		)
	);
}
export function inspectEngine(engine, root) {
	let bytes = 0,
		files = 0;
	for (const file of readdirSync(engine, {
		recursive: true,
		encoding: "utf8",
	})) {
		const path = join(engine, file);
		const stat = statSync(path);
		if (!stat.isFile()) continue;
		if (!stagedPath(file)) throw Error(`Unexpected release file: ${file}`);
		if (
			/\.(?:[cm]?js|css|json|html?|txt|md|rsc|meta|body|svg|xml|jsonc)$/i.test(
				file,
			)
		) {
			if (containsBuildPath(readFileSync(path, "utf8"), root))
				throw Error(`Build path in release file: ${file}`);
		}
		bytes += stat.size;
		files++;
	}
	for (const file of [
		"server.js",
		"boot.cjs",
		".next/BUILD_ID",
		"node_modules/playwright-core/browsers.json",
		"drizzle/meta/_journal.json",
		"src/server/db/migrations/meta/_journal.json",
	])
		statSync(join(engine, file));
	console.log("Engine verified", { files, bytes });
}
