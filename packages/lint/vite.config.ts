import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: { index: "src/index.ts", project: "src/project.ts" },
    format: ["esm"],
    outDir: "dist",
    platform: "node",
    outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
    dts: true,
  },
  test: {
    include: ["tests/**/*.test.ts"],
  },
});
