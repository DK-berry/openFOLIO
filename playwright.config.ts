import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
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

const dbPath = process.env.FOLIO_DB_PATH!;
const dataDir = process.env.FOLIO_DATA_DIR!;
const downloadsDir = process.env.FOLIO_DOWNLOADS_DIR!;
const baseURL = `http://127.0.0.1:${port}`;
const command = process.env.PLAYWRIGHT_PRODUCTION === "1" ? "start" : "dev";

export default defineConfig({
  testDir: "./tests/e2e",
  workers: 1,
  use: { baseURL, trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: {
    command: `next ${command} -H 127.0.0.1 -p ${port}`,
    url: baseURL + "/api/health",
    env: {
      FOLIO_DB_PATH: dbPath,
      FOLIO_DATA_DIR: dataDir,
      FOLIO_DOWNLOADS_DIR: downloadsDir,
      FOLIO_CLOUD_STORAGE_DIR: join(process.env.FOLIO_E2E_ROOT!, "cloud"),
      FOLIO_ENABLE_SCHEDULES: "0",
      FOLIO_DISABLE_LLM: process.env.FOLIO_DISABLE_LLM ?? "1",
      ...(process.env.FOLIO_DISABLE_SCHEDULERS
        ? { FOLIO_DISABLE_SCHEDULERS: process.env.FOLIO_DISABLE_SCHEDULERS }
        : {}),
    },
    reuseExistingServer: false,
    timeout: 90_000,
  },
});
