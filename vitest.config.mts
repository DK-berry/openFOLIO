import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
// Desktop launch settings are not the test harness's defaults. Individual
// tests still opt into a disabled provider or a live clock via vi.stubEnv.
delete process.env.FOLIO_DISABLE_LLM;
delete process.env.FOLIO_ENABLE_SCHEDULES;
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { setupFiles:["tests/unit/fixtures/providers.ts"],include: ["tests/unit/**/*.test.ts"] },
});
