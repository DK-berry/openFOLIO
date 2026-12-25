import { join, relative } from "node:path";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, lstatSync } from "node:fs";
// Code points keep the guard itself free of blocked examples.
const terms = [
  [20154, 24037, 26234, 33021, 25945, 32946],
  [26234, 33021, 25945, 32946],
  [25945, 32946, 25216, 26415],
  [65, 73, 43, 25945, 32946],
  [65, 73, 32, 105, 110, 32, 69, 100, 117, 99, 97, 116, 105, 111, 110],
  [65, 73, 69, 68],
  [73, 74, 65, 73, 69, 68],
  [69, 68, 77],
  [76, 65, 75],
  [76, 64, 83],
  [30693, 35782, 36861, 36394],
  [35748, 30693, 35786, 26029],
  [23398, 20064, 20998, 26512],
  [26234, 24935, 25945, 32946],
  [
    67, 111, 109, 112, 117, 116, 101, 114, 115, 32, 38, 32, 69, 100, 117, 99, 97, 116,
    105, 111, 110,
  ],
  [
    66, 114, 105, 116, 105, 115, 104, 32, 74, 111, 117, 114, 110, 97, 108, 32, 111, 102,
    32, 69, 100, 117, 99, 97, 116, 105, 111, 110, 97, 108, 32, 84, 101, 99, 104, 110,
    111, 108, 111, 103, 121,
  ],
  [66, 74, 69, 84],
  [69, 84, 38, 83],
  [74, 67, 65, 76],
  [101, 100, 116, 101, 99, 104],
  [116, 117, 116, 111, 114, 105, 110, 103],
  [108, 101, 97, 114, 110, 101, 114, 32, 109, 111, 100, 101, 108, 105, 110, 103],
  [76, 101, 97, 114, 110, 105, 110, 103, 32, 65, 110, 97, 108, 121, 116, 105, 99, 115],
  [75, 110, 111, 119, 108, 101, 100, 103, 101, 32, 84, 114, 97, 99, 105, 110, 103],
  [65, 73, 95, 69, 68, 85],
  [101, 100, 117, 99, 97, 116, 105, 111, 110, 97, 108],
  [25945, 32946],
  [76, 101, 97, 114, 110, 105, 110, 103, 32, 83, 99, 105, 101, 110, 99, 101, 115],
  [74, 69, 68, 77],
  [
    65, 114, 116, 105, 102, 105, 99, 105, 97, 108, 32, 73, 110, 116, 101, 108, 108, 105,
    103, 101, 110, 99, 101, 32, 105, 110, 32, 69, 100, 117, 99, 97, 116, 105, 111, 110,
  ],
  [25945, 32946, 25216, 26415, 39046, 22495, 26680, 24515, 20250, 35758],
  [69, 100, 117, 99, 97, 116, 105, 111, 110],
  [67, 83, 67, 76],
  [73, 67, 65, 76, 84],
  [73, 67, 76, 83],
  [74, 76, 65],
  [99, 108, 97, 115, 115, 114, 111, 111, 109],
  [112, 101, 100, 97, 103, 111, 103],
  [
    116, 101, 97, 99, 104, 101, 114, 45, 105, 110, 45, 116, 104, 101, 45, 108, 111, 111,
    112,
  ],
  [99, 111, 103, 110, 105, 116, 105, 118, 101, 32, 116, 117, 116, 111, 114],
  [108, 101, 97, 114, 110, 105, 110, 103, 32, 111, 117, 116, 99, 111, 109, 101, 115],
  [
    108, 101, 97, 114, 110, 105, 110, 103, 32, 101, 110, 118, 105, 114, 111, 110, 109,
    101, 110, 116,
  ],
  [26234, 33021, 23548, 23398],
  [33258, 25105, 35843, 33410, 23398, 20064],
  [35838, 22530],
  [25945, 23398, 27861],
  [65, 73, 32, 36741, 23548],
  [20803, 35748, 30693],
  [23398, 20064, 34892, 20026],
  [22823, 23398, 35838, 31243],
  [83, 52, 50, 49, 48, 50, 50, 48, 51, 56, 57],
  [99, 111, 103, 110, 105, 116, 105, 118, 101, 45, 116, 117, 116, 111, 114],
  [
    117, 110, 100, 101, 114, 103, 114, 97, 100, 117, 97, 116, 101, 32, 109, 97, 116,
    104, 101, 109, 97, 116, 105, 99, 115,
  ],
  [
    117, 110, 105, 118, 101, 114, 115, 105, 116, 121, 32, 99, 111, 117, 114, 115, 101,
    115,
  ],
  [115, 101, 108, 102, 45, 114, 101, 103, 117, 108, 97, 116, 101, 100],
  [24072, 29983, 23545, 35805],
  [
    109, 101, 116, 97, 99, 111, 103, 110, 105, 116, 105, 118, 101, 32, 102, 114, 105,
    99, 116, 105, 111, 110,
  ],
  [115, 99, 97, 102, 102, 111, 108, 100, 105, 110, 103],
  [35838, 31243],
  [25945, 24072],
  [22823, 23398, 29983, 21442, 21152, 20102],
  [26234, 33021, 23548, 24072],
  [
    65, 73, 32, 76, 101, 97, 114, 110, 105, 110, 103, 32, 83, 121, 115, 116, 101, 109,
    115,
  ],
  [115, 112, 97, 99, 101, 100, 32, 112, 114, 97, 99, 116, 105, 99, 101],
  [115, 112, 97, 99, 101, 100, 45, 112, 114, 97, 99, 116, 105, 99, 101],
  [38388, 38548, 32451, 20064],
].map((c) => String.fromCodePoint(...c));
const patterns = terms.map((s) => {
  const v = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(
    /^[A-Z@&]{2,5}$/.test(s) ? "(?<![a-z])" + v + "(?![a-z])" : v,
    "iu",
  );
});
// Numeric identifiers are checked even inside third-party and binary files.
const ids = [
  [48, 51, 54, 48, 49, 51, 49, 53],
  [48, 48, 48, 55, 49, 48, 49, 51],
  [49, 57, 51, 57, 49, 51, 56, 50],
  [49, 53, 54, 48, 52, 50, 57, 50],
  [49, 53, 54, 48, 52, 51, 48, 54],
  [50, 54, 54, 54, 57, 50, 48, 88],
  [49, 57, 50, 57, 55, 55, 53, 48],
  [50, 49, 53, 55, 50, 49, 48, 48],
  [48, 50, 54, 54, 52, 57, 48, 57],
  [48, 57, 53, 57, 52, 55, 53, 50],
  [49, 48, 52, 50, 49, 54, 50, 57],
  [49, 51, 54, 48, 50, 51, 53, 55],
  [49, 48, 52, 57, 52, 56, 50, 48],
].map((parts) => String.fromCodePoint(...parts));
const idPattern = new RegExp(
  ids.map((id) => id.slice(0, 4) + "[-‐‑–]?" + id.slice(4)).join("|"),
  "i",
);
// UTF-16 LE/BE identifiers have NULs between digits. Don't materialize a
// second full copy of the bundled runtime to remove every NUL.
const wideId = new RegExp(
  ids
    .map((id) =>
      [id.slice(0, 4), id.slice(4)]
        .map((part) => [...part].join("\\x00"))
        .join("\\x00(?:-\\x00)?"),
    )
    .join("|"),
  "i",
);
const args = process.argv.slice(2);
if (
  args.length &&
  (args.length !== 2 || args[0] !== "--dir" || !lstatSync(args[1]).isDirectory())
)
  throw Error("Expected --dir <directory>");
function* tree(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* tree(path);
    else if (entry.isFile()) yield path;
  }
}
let files = 0,
  hits = 0;
const paths = args.length
  ? tree(args[1])
  : execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
      encoding: "utf8",
    }).split("\0");
for (const file of paths) {
  if (!file || !lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
  const bytes = readFileSync(file);
  files++;
  const binary = bytes.includes(0);
  const name = args.length ? relative(args[1], file) : file;
  const text = binary
    ? bytes.toString("latin1")
    : (name + "\n" + bytes.toString("utf8")).normalize("NFKC");
  if (idPattern.test(name) || idPattern.test(text) || (binary && wideId.test(text))) {
    console.error(file + " (retired identifier)");
    hits++;
  }
  if (
    binary ||
    (args.length &&
      /(?:^|\/)node_modules\/|(?:^|\/)(?:NOTICES|LICENSE)\b/i.test(
        file.replaceAll("\\", "/"),
      ))
  )
    continue;
  // Currency codes and source-map offsets are not venue names.
  const content = args.length
    ? text
        .replace(/KZT\|[A-Z]{3}\|LBP/g, "")
        .replace(/"mappings"\s*:\s*"[A-Za-z0-9+/,;=]*"/g, "")
    : text;
  for (const [i, p] of patterns.entries()) {
    const match = p.exec(content);
    if (match) {
      console.error(
        file +
          " line " +
          text.slice(0, match.index).split("\n").length +
          " (rule " +
          (i + 1) +
          ")",
      );
      hits++;
    }
  }
}
console.log("Neutrality guard checked " + files + " files, " + hits + " findings");
if (hits) process.exitCode = 1;
