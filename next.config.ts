import type { NextConfig } from "next";
const pdfJsFiles = [
  "./node_modules/pdfjs-dist/package.json",
  "./node_modules/pdfjs-dist/legacy/build/pdf.mjs",
  "./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
];
const config: NextConfig = {
  output: "standalone",
  images: { unoptimized: process.env.OPENFOLIO_DESKTOP_BUILD === "1" },
  devIndicators: false,
  serverExternalPackages: ["better-sqlite3"],
  outputFileTracingExcludes: { "/*": ["./desktop/**/*", "./tests/**/*"] },
  outputFileTracingIncludes: {
    "/api/*": ["./src/server/db/migrations/**/*"],
    "/api/papers/\\[id\\]/download": pdfJsFiles,
    "/api/radar/\\[id\\]/triage": pdfJsFiles,
  },
};
export default config;
