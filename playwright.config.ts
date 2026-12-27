import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

function pickIsolatedPort(): string {
  return execFileSync(
    process.execPath,
    [
      "-e",
      `
        const net = require("node:net");
        function reserve() {
          const server = net.createServer().listen(0, "127.0.0.1", () => {
            const { port } = server.address();
            server.close(port === 13210 ? reserve : () => process.stdout.write(String(port)));
          });
        }
        reserve();
      `,
    ],
    { encoding: "utf8" },
  ).trim();
}

const port = (process.env.PLAYWRIGHT_PORT ??= pickIsolatedPort());
if (port === "13210") {
  throw new Error(
    "Refusing to run Playwright E2E on production port 13210. Unset PLAYWRIGHT_PORT or pick another port.",
  );
}

if (!process.env.FOLIO_E2E_ROOT) {
  const root = mkdtempSync(join(tmpdir(), "folio-e2e-"));
  const dataDir = join(root, "data");
  const downloadsDir = join(root, "downloads");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(downloadsDir, { recursive: true });
  process.env.FOLIO_E2E_ROOT = root;
  process.env.FOLIO_DB_PATH = join(root, "folio-e2e.sqlite");
  process.env.FOLIO_DATA_DIR = dataDir;
  process.env.FOLIO_DOWNLOADS_DIR = downloadsDir;
}

const command = process.env.PLAYWRIGHT_PRODUCTION === "1" ? "start" : "dev";
const dedicated = ["desk", "workspace"] as const;

// Direct SQLite fixtures (including triage-fresh-order) use the main
// server. The first-run workspace and the presentation queue each need
// their own server process, library session, attachments and cloud root.
function project(name: "main" | (typeof dedicated)[number]) {
  const main = name === "main";
  const root = main ? process.env.FOLIO_E2E_ROOT! : join(process.env.FOLIO_E2E_ROOT!, name);
  const data = main ? process.env.FOLIO_DATA_DIR! : join(root, "data");
  const downloads = main ? process.env.FOLIO_DOWNLOADS_DIR! : join(root, "downloads");
  mkdirSync(data, { recursive: true });
  mkdirSync(downloads, { recursive: true });
  const key = `FOLIO_E2E_PORT_${name}`;
  const serverPort = main ? port : (process.env[key] ??= pickIsolatedPort());
  if (!/^\d+$/.test(serverPort) || Number(serverPort) === 13210 ||
      Number(serverPort) < 1024 || Number(serverPort) > 65535)
    throw new Error("Invalid Playwright port");
  const baseURL = `http://127.0.0.1:${serverPort}`;
  const dev = command === "dev" && !main;
  if (dev && !process.env.TEST_WORKER_INDEX) {
    // Next dev rewrites its tsconfig to include generated types. Keep the
    // test-specific config and the per-server dev locks out of the checkout.
    mkdirSync(".next", { recursive: true });
    writeFileSync(`.next/e2e-${name}.json`, '{"extends":"../tsconfig.json"}\n');
  }
  return {
    name,
    ...(main
      ? { testIgnore: dedicated.map((suite) => `**/${suite}.spec.ts`) }
      : { testMatch: `**/${name}.spec.ts` }),
    use: { baseURL },
    webServer: {
      command: `next ${command} -H 127.0.0.1 -p ${serverPort}`,
      url: baseURL + "/api/health",
      env: {
        FOLIO_E2E_ROOT: root,
        FOLIO_E2E_DEV: dev ? name : "",
        FOLIO_DB_PATH: main ? process.env.FOLIO_DB_PATH! : join(root, "folio-e2e.sqlite"),
        FOLIO_DATA_DIR: data,
        FOLIO_DOWNLOADS_DIR: downloads,
        FOLIO_CLOUD_STORAGE_DIR: join(root, "cloud"),
        FOLIO_ENABLE_SCHEDULES: "0",
        FOLIO_DISABLE_LLM: process.env.FOLIO_DISABLE_LLM ?? "1",
        FOLIO_DISABLE_SCHEDULERS: process.env.FOLIO_DISABLE_SCHEDULERS ?? (main ? "0" : "1"),
      },
      reuseExistingServer: false,
      timeout: 90_000,
    },
  };
}

export default defineConfig({
  testDir: "./tests/e2e",
  workers: 1,
  // Existing end-to-end fixtures assert Chinese UI copy. The bilingual
  // suite explicitly selects browser languages and real preference writes.
  use: { locale: "zh-CN", trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [project("main"), ...dedicated.map(project)],
});
