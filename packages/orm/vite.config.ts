import { defineConfig } from "vite-plus";
import { library } from "../../tooling/vite.js";

export default defineConfig({
  test: {
    clearMocks: false,
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "html"],
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/**/*.fixture.ts"],
    },
  },
  pack: {
    ...library,
    entry: {
      index: "src/index.ts",
      postgres: "src/postgres.ts",
      sqlite: "src/sqlite.ts",
      tooling: "src/tooling.ts",
    },
    platform: "node",
    unbundle: true,
    outExtensions: () => ({ js: ".js" }),
    deps: {
      resolveDepSubpath: true,
      neverBundle: ["pg", "pg-query-stream", "tsx/esm/api", "typescript"],
    },
  },
});
