import { defineConfig } from "vitest/config";

/* Real HTTP against a real production build. Run: npx vitest run --config tests-http/vitest.config.mts */
export default defineConfig({
  root: import.meta.dirname,
  cacheDir: "../node_modules/.vite-http",
  test: {
    include: ["*.test.ts"],
    globalSetup: "./setup.ts",
    testTimeout: 40_000,
    hookTimeout: 60_000,
    maxWorkers: 2, // the machine is shared; at most three servers and one build run at once
  },
});
