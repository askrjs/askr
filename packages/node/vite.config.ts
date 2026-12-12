import { defineConfig } from "vite-plus";
import { unitTests, coverage, nodeLibrary } from "../../tooling/vite.js";

export default defineConfig({
  test: {
    ...unitTests,
    coverage: {
      ...coverage,
      reporter: ["text", "json-summary"],
      thresholds: {
        statements: 89,
        branches: 82,
        functions: 82,
        lines: 93,
        "src/diagnostics.ts": { statements: 100, branches: 100, functions: 100, lines: 100 },
        "src/stream-writer.ts": { statements: 100, branches: 100, functions: 100, lines: 100 },
        "src/response.ts": { statements: 89, branches: 84, functions: 68, lines: 96 },
        "src/listen.ts": { statements: 97, branches: 93, functions: 91, lines: 97 },
      },
    },
  },
  pack: {
    ...nodeLibrary,
    entry: { index: "src/index.ts", mcp: "src/mcp.ts" },
    deps: {
      resolveDepSubpath: true,
      neverBundle: [/^@askrjs\/(?:auth|server)(?:\/.*)?$/],
    },
  },
});
