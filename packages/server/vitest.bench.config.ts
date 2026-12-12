import { defineConfig } from "vite-plus";
import { benchFiles } from "../../tooling/bench";

export default defineConfig({ test: { ...benchFiles, clearMocks: false } });
