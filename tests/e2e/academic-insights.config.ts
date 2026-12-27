import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const port = Number(process.env.PLAYWRIGHT_PORT);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 13210) {
  throw new Error("Set PLAYWRIGHT_PORT to an unused isolated port.");
}
const dataDir = (process.env.FOLIO_INSIGHTS_E2E_DIR ??= mkdtempSync(
  join(tmpdir(), "folio-insights-e2e-"),
));
const baseURL = `http://127.0.0.1:${port}`;
const command = process.env.PLAYWRIGHT_PRODUCTION === "1" ? "start" : "dev";

export default defineConfig({
  testDir: ".",
  testMatch: "academic-insights.spec.ts",
  workers: 1,
  use: { locale: "zh-CN", baseURL, trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: {
    command: `next ${command} -H 127.0.0.1 -p ${port}`,
    cwd: process.cwd(),
    url: baseURL + "/api/health",
    env: {
      FOLIO_DB_PATH: join(dataDir, "insights.sqlite"),
      FOLIO_DATA_DIR: dataDir,
      FOLIO_DISABLE_LLM: "1",
    },
    reuseExistingServer: false,
    timeout: 90_000,
  },
});
