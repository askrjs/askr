import { defineConfig } from "vite-plus";
import { library } from "../../tooling/vite.js";

export default defineConfig({
  test: {
    clearMocks: false,
  },
  pack: {
    ...library,
    entry: {
      index: "src/index.ts",
      router: "src/router/index.ts",
      http: "src/http/index.ts",
      middleware: "src/middleware/index.ts",
      askr: "src/askr/index.ts",
      openapi: "src/openapi/index.ts",
      mcp: "src/mcp/index.ts",
      auth: "src/auth/index.ts",
      testing: "src/testing/public.ts",
    },
    sourcemap: "hidden",
    unbundle: true,
    deps: {
      resolveDepSubpath: true,
      neverBundle: [/^@askrjs\/(?:askr|auth|schema)(?:\/.*)?$/],
    },
  },
});
