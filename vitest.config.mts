import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { setupFiles:["tests/unit/fixtures/providers.ts"],include: ["tests/unit/**/*.test.ts"] },
});
