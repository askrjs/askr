import { defineConfig } from "vite-plus";
import { fileURLToPath } from "node:url";

export default defineConfig({
  test: {
    clearMocks: false,
    projects: ["./vitest.unit.config.ts", "./vitest.jsdom.config.ts"],
  },
  resolve: {
    alias: { "@askrjs/charts": fileURLToPath(new URL("./src/index.ts", import.meta.url)) },
  },
  pack: {
    entry: {
      index: "src/index.ts",
    },
    format: ["esm"],
    outDir: "dist",
    platform: "neutral",
    tsconfig: "tsconfig.pack.json",
    dts: true,
    sourcemap: "hidden",
    clean: true,
    unbundle: true,
    copy: [
      {
        from: "src/styles.css",
        to: "dist",
        rename: "styles.css",
      },
      {
        from: "src/styles.d.ts",
        to: "dist",
        rename: "styles.d.ts",
      },
    ],
    deps: {
      neverBundle: [/^@askrjs\/askr(?:\/.*)?$/],
    },
  },
});
