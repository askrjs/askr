import { defineConfig } from "vite-plus";
import { askrLint } from "@askrjs/lint";
import { askr } from "@askrjs/vite";

export default defineConfig({
  plugins: [askr()],
  lint: askrLint,
  test: { environment: "jsdom" },
});
