import type { NextConfig } from "next";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

// Keep both Linux libc variants when the deployment libc is unknown. Never
// discard a custom locally compiled build/Release binding.
const prebuilds = "node_modules/better-sqlite3/prebuilds";
const targets = new Set([`${process.platform}-${process.arch}.node`]);
if (process.platform === "linux") targets.add(`linuxmusl-${process.arch}.node`);
const foreign = (existsSync(prebuilds) ? readdirSync(prebuilds) : [])
  .filter((name) => name.endsWith(".node") && !targets.has(name))
  .map((name) => `${prebuilds}/${name}`);
const checkout = ["docs", "desktop", "tests"];
const buildOnly = [
  ...checkout.map((name) => `./${name}/**/*`),
  ...foreign.map((file) => "./" + file),
];
const pdfJsFiles = [
  "./node_modules/pdfjs-dist/package.json",
  "./node_modules/pdfjs-dist/legacy/build/pdf.mjs",
  "./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
];
const devSuite = process.env.FOLIO_E2E_DEV;
const config: NextConfig = {
  ...(devSuite === "desk" || devSuite === "workspace" ? {
    distDir: `.next/e2e-${devSuite}`,
    typescript: { tsconfigPath: `.next/e2e-${devSuite}.json` },
  } : {}),
  output: "standalone",
  // The embedded server runs inside a signed, read-only application bundle.
  experimental: { isrFlushToDisk: process.env.OPENFOLIO_DESKTOP_BUILD !== "1" },
  images: { unoptimized: process.env.OPENFOLIO_DESKTOP_BUILD === "1" },
  devIndicators: false,
  serverExternalPackages: ["better-sqlite3"],
  compiler: {
    // Next 16.5 applies route excludes to pages but copies instrumentation
    // independently. Keep its NFT hash vector and indexed symlinks aligned.
    async runAfterProductionCompile({ distDir, projectDir }) {
      const file = join(distDir, "server", "instrumentation.js.nft.json");
      if (!existsSync(file)) return;
      const trace: {
        files: string[];
        fileHashes?: string[];
        symlinks?: [number, string][];
      } = JSON.parse(readFileSync(file, "utf8"));
      const kept = new Map<number, number>();
      trace.files = trace.files.filter((ref, i) => {
        const path = relative(projectDir, resolve(dirname(file), ref)).replaceAll("\\", "/");
        if (checkout.some((root) => path.startsWith(root + "/")) || foreign.includes(path))
          return false;
        kept.set(i, kept.size);
        return true;
      });
      trace.fileHashes = trace.fileHashes?.filter((_, i) => kept.has(i));
      trace.symlinks = trace.symlinks?.flatMap(([i, path]) =>
        kept.has(i) ? [[kept.get(i)!, path] as [number, string]] : []);
      writeFileSync(file, JSON.stringify(trace));
    },
  },
  outputFileTracingExcludes: {
    "/**": buildOnly,
    "next-server": buildOnly,
    instrumentation: buildOnly,
  },
  outputFileTracingIncludes: {
    "/api/**": ["./src/server/db/migrations/**/*", "./drizzle/**/*.sql", "./drizzle/meta/_journal.json"],
    "/api/papers/\\[id\\]/download": pdfJsFiles,
    "/api/desk": pdfJsFiles,
    "/api/radar/\\[id\\]/triage": pdfJsFiles,
    "/api/reading-plans": pdfJsFiles,
    "/api/reading-plans/\\[id\\]": pdfJsFiles,
  },
};
export default config;
