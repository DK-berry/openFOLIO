import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { defineConfig } from "@playwright/test";

// npx playwright test -c tests/e2e/polish-pulse-r1.config.ts
const cwd = resolve(__dirname, "../..");
if (!process.env.PLAYWRIGHT_PULSE_DB || !process.env.PLAYWRIGHT_PULSE_PORT) {
  const dir = mkdtempSync(join(tmpdir(), "folio-pulse-e2e."));
  mkdirSync(join(dir, "data"));
  process.env.PLAYWRIGHT_PULSE_DB = join(dir, "fixture.sqlite");
  process.env.PLAYWRIGHT_PULSE_PORT = execFileSync(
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
  );
}

const db = process.env.PLAYWRIGHT_PULSE_DB;
const port = process.env.PLAYWRIGHT_PULSE_PORT;
if (
  dirname(dirname(db)) !== tmpdir().replace(/\/$/, "") ||
  !basename(dirname(db)).startsWith("folio-pulse-e2e.") ||
  basename(db) !== "fixture.sqlite" ||
  !/^\d{4,5}$/.test(port) ||
  port === "13210"
) {
  throw new Error(
    "Pulse Playwright needs an isolated fixture database and a separate port",
  );
}
const baseURL = `http://127.0.0.1:${port}`;
const mode = process.env.PLAYWRIGHT_PRODUCTION === "1" ? "start" : "dev";

export default defineConfig({
  testDir: __dirname,
  testMatch: "polish-pulse-r1.spec.ts",
  outputDir: resolve(db, "../results"),
  workers: 1,
  use: { locale: "zh-CN", baseURL, trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: {
    cwd,
    command: `node node_modules/next/dist/bin/next ${mode} -H 127.0.0.1 -p ${port}`,
    url: baseURL + "/api/health",
    env: {
      FOLIO_DB_PATH: db,
      FOLIO_DATA_DIR: resolve(db, "../data"),
      FOLIO_DISABLE_LLM: "1",
    },
    reuseExistingServer: false,
    timeout: 90_000,
  },
});
