import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { containsBuildPath } from "../engine-files.mjs";

const bytes = readFileSync(process.argv[2]);
const revision = process.env.OPENFOLIO_BUILD;
assert.match(revision, /^[a-f0-9]{40}$/);
assert(bytes.includes(revision), "Embedded source revision not found");
for (const encoding of /** @type {const} */ (["latin1", "utf16le"])) {
	const text = bytes.toString(encoding);
	if (
		containsBuildPath(text, resolve("..")) ||
		/-----BEGIN (?:OPENSSH |RSA |EC )?PRIVATE KEY-----|gh[pousr]_[\w]{32,}|sk-[A-Za-z0-9]{32,}|OF_TEST_VALUE|OF_TEST_SERVICE|\/Users\/[^/]+\//.test(
			text,
		)
	)
		throw new Error("Unexpected credential, path or test marker");
}
console.log(
	JSON.stringify({
		revision,
		executableBytes: bytes.length,
		sha256: createHash("sha256").update(bytes).digest("hex"),
	}),
);
