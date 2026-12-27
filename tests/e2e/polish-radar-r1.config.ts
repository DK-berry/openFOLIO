import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const dataDir = (process.env.FOLIO_RADAR_E2E_DIR ??= mkdtempSync(
  join(tmpdir(), "folio-radar-e2e-"),
));
const port = process.env.PLAYWRIGHT_PORT ?? "34127";
if (Number(port) === 13210) throw new Error("Use an isolated Playwright port.");
const baseURL = `http://127.0.0.1:${port}`;
const command = process.env.PLAYWRIGHT_PRODUCTION === "1" ? "start" : "dev";

export default defineConfig({
  testDir: ".",
  testMatch: "polish-radar-r1.spec.ts",
  workers: 1,
  timeout: 60_000,
  use: { locale: "zh-CN", baseURL, trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: {
    command: `next ${command} -H 127.0.0.1 -p ${port}`,
    cwd: process.cwd(),
    url: `${baseURL}/api/health`,
    env: {
      FOLIO_DB_PATH: join(dataDir, "radar.sqlite"),
      FOLIO_DATA_DIR: dataDir,
      FOLIO_DISABLE_LLM: "1",
    },
    reuseExistingServer: false,
    timeout: 90_000,
  },
});
