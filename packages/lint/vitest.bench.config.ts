import { defineConfig } from "vite-plus";
import { AnalyzeBudgetReporter } from "./benches/analyze-budget-reporter";

export default defineConfig({
  test: {
    // Vitest v4 compatibility: preserve mock call history.
    // Remove after tests no longer rely on calls from setup or earlier tests.
    // https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
    // https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
    clearMocks: false,
    environment: "node",
    fileParallelism: false,
    maxWorkers: 1,
    pool: "forks",
    globalSetup: ["./benches/analyze-global-setup.ts"],
    reporters: ["default", new AnalyzeBudgetReporter()],
    benchmark: {
      include: ["benches/**/*.bench.ts"],
    },
  },
});
