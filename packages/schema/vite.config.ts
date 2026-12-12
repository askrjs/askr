import { defineConfig } from "vite-plus";
import { coverage, library } from "../../tooling/vite.js";

export default defineConfig({
  test: {
    clearMocks: false,
    coverage: {
      ...coverage,
      exclude: ["src/**/*.test.ts"],
      reporter: ["text", "json", "json-summary", "html"],
      reportOnFailure: true,
    },
  },
  pack: {
    ...library,
    deps: {
      resolveDepSubpath: true,
    },
    entry: { index: "src/index.ts" },
    unbundle: true,
  },
});
