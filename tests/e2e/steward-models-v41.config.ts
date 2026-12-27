import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const dataDir = (process.env.FOLIO_STEWARD_V41_E2E_DIR ??= mkdtempSync(
  join(tmpdir(), "folio-steward-v41-e2e-"),
));
const port = 34227;
const baseURL = `http://127.0.0.1:${port}`;
const command = process.env.PLAYWRIGHT_PRODUCTION === "1" ? "start" : "dev";

export default defineConfig({
  testDir: ".",
  testMatch: "steward-models-v41.spec.ts",
  workers: 1,
  outputDir: join(dataDir, "playwright-results"),
  timeout: 60_000,
  use: { locale: "zh-CN", baseURL, actionTimeout: 8_000, trace: "retain-on-failure" },
  projects: [
    {
      name: "1440-light",
      use: { viewport: { width: 1440, height: 1000 }, colorScheme: "light" },
    },
    {
      name: "1440-dark",
      use: { viewport: { width: 1440, height: 1000 }, colorScheme: "dark" },
    },
    {
      name: "1024-light",
      use: { viewport: { width: 1024, height: 900 }, colorScheme: "light" },
    },
  ],
  webServer: {
    command: `next ${command} -H 127.0.0.1 -p ${port}`,
    url: `${baseURL}/api/health`,
    cwd: process.cwd(),
    env: {
      FOLIO_DB_PATH: join(dataDir, "fixture.sqlite"),
      FOLIO_DATA_DIR: dataDir,
      FOLIO_DISABLE_LLM: "0",
    },
    reuseExistingServer: false,
    timeout: 90_000,
  },
});
