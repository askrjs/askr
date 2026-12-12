import { defineConfig } from "vite-plus";
import { askrLint } from "@askrjs/lint";
import { askr } from "@askrjs/vite";

export default defineConfig({
  plugins: [askr()],
  lint: askrLint,
  fmt: {
    semi: true,
    singleQuote: true,
    trailingComma: "es5",
    printWidth: 80,
    tabWidth: 2,
  },
  server: {
    port: 5173,
    open: true,
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
