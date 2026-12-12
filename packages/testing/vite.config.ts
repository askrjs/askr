import { defineConfig } from "vite-plus";
import { unitTests, coverage, library } from "../../tooling/vite.js";

export default defineConfig({
  test: {
    ...unitTests,
    coverage: {
      ...coverage,
      reporter: ["text", "json-summary"],
      thresholds: {
        statements: 99,
        branches: 88,
        functions: 100,
        lines: 100,
        "src/cookies.ts": {
          branches: 53,
        },
      },
    },
  },
  pack: {
    ...library,
    entry: { index: "src/index.ts" },
    sourcemap: "hidden",
  },
});
