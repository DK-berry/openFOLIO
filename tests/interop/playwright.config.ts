import { defineConfig } from "@playwright/test";

// Each case boots its own authenticated engine. Never reuse a developer server.
export default defineConfig({
  testDir: ".",
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  use: {
    locale: "zh-CN",
    serviceWorkers: "block",
    viewport: { width: 1440, height: 900 },
    trace: "off",
  },
});
