// Separate, strict cross-version acceptance gate. Run from the repository root.
import base from "../../vitest.config.mts";
import { defineConfig } from "vitest/config";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ["tests/replay/steward-attachment.test.ts"],
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 45000,
  },
});
