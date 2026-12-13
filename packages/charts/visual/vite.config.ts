import { askr } from "@askrjs/vite";
import { defineConfig } from "vite-plus";
import charts from "../vite.config";

export default defineConfig({
  plugins: [askr()],
  resolve: charts.resolve,
  // The plugin supplies the JSX runtime and its prebundle list.
  optimizeDeps: { noDiscovery: true },
});
