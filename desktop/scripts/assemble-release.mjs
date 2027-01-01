import { createHash } from "node:crypto";
import {
	createReadStream,
	lstatSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";

const [dir, version, flag] = process.argv.slice(2);
const signed = flag === "--signed";
const versionPattern = signed
	? /^\d+\.\d+\.\d+$/
	: /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
if (!dir || !versionPattern.test(version))
	throw Error(
		signed
			? "Expected directory and stable version"
			: "Expected directory and valid semver version",
	);
const prefix = `openFOLIO-${version}-`;
const platforms = {};
const files = [
	`openFOLIO_${version}_arm64.dmg`,
	`${prefix}windows-x86_64-setup.exe`,
];
if (signed) files.push(`${prefix}darwin-aarch64.app.tar.gz`);
const sums = [];
for (const name of files) {
	const path = join(dir, name);
	if (!lstatSync(path).isFile() || !lstatSync(path).size)
		throw Error("Invalid asset");
	const hash = createHash("sha256");
	for await (const part of createReadStream(path)) hash.update(part);
	sums.push(`${hash.digest("hex")}  ${name}`);
	if (signed && !name.endsWith(".dmg")) {
		const signature = readFileSync(`${path}.sig`, "utf8").trim();
		if (!/^[a-zA-Z0-9+/=]{80,}$/.test(signature))
			throw Error("Invalid signature");
		platforms[name.includes("windows") ? "windows-x86_64" : "darwin-aarch64"] =
			{
				signature,
				url:
					"https://github.com/DK-berry/openFOLIO/releases/download/v" +
					version +
					"/" +
					name,
			};
	}
}
writeFileSync(join(dir, "SHA256SUMS.txt"), `${sums.join("\n")}\n`);
if (signed)
	writeFileSync(
		join(dir, "latest.json"),
		`${JSON.stringify(
			{ version, pub_date: new Date().toISOString(), platforms },
			null,
			2,
		)}\n`,
	);
