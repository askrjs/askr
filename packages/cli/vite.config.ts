import { defineConfig } from "vite-plus";
import { unitTests, coverage } from "../../tooling/vite.js";

export default defineConfig({
  test: {
    ...unitTests,
    exclude: ["tests/integration/**"],
    coverage: {
      ...coverage,
      reporter: ["text", "json-summary"],
      exclude: ["src/bin/is-direct-execution.ts"],
      thresholds: {
        statements: 78,
        branches: 69,
        functions: 88,
        lines: 80,
      },
    },
  },
  pack: {
    entry: {
      add: "src/bin/add.ts",
      cli: "src/bin/cli.ts",
      create: "src/bin/create.ts",
      database: "src/bin/database.ts",
      generate: "src/bin/generate.ts",
      openapi: "src/bin/openapi.ts",
      skills: "src/bin/skills.ts",
      ssg: "src/bin/ssg.ts",
      "ssg-config": "src/ssg.ts",
      update: "src/bin/update.ts",
    },
    format: ["esm"],
    outDir: "dist",
    platform: "node",
    outExtensions: () => ({
      js: ".js",
    }),
    sourcemap: false,
    copy: ["templates", "skills"],
    deps: {
      resolveDepSubpath: true,
      neverBundle: [/^@askrjs\/askr(?:\/.*)?$/, "tsx/esm/api"],
    },
  },
});
