import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // End-to-end tests drive real git repositories and run close to the 5s default.
    testTimeout: 30_000
  }
});
