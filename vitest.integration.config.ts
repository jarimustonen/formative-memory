import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/integration/**/*.test.ts"],
    // Integration tests boot the real OpenClaw plugin api builder; allow more
    // wall time than the millisecond-scale unit tests.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
