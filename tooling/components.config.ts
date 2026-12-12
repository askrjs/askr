import { askr } from "@askrjs/vite";
import { defineConfig } from "vite-plus";

export const componentConfig = {
  plugins: [askr()],
  oxc: {
    jsx: { runtime: "automatic" as const, importSource: "@askrjs/askr" },
    jsxInject: "import { jsx, jsxs, Fragment } from '@askrjs/askr/jsx-runtime';",
  },
  test: {
    globals: true,
    setupFiles: ["./tests/setup.ts"],
  },
};

export default defineConfig({
  ...componentConfig,
  test: {
    ...componentConfig.test,
    projects: [
      { extends: true, test: { name: "unit", include: ["tests/unit/**/*.test.{ts,tsx}"] } },
      {
        extends: true,
        test: { name: "jsdom", environment: "jsdom", include: ["tests/jsdom/**/*.test.{ts,tsx}"] },
      },
    ],
  },
});
