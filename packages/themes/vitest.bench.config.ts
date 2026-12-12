import { defineConfig } from "vite-plus";
import { benchFiles, tier } from "../../tooling/bench";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic", importSource: "@askrjs/askr" } },
  test: {
    ...benchFiles,
    ...(tier === "tier1" ? {} : { environment: "jsdom", setupFiles: ["tests/jsdom/setup.ts"] }),
  },
});
