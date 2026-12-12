import { defineConfig } from "vite-plus";
import { unitTests, nodeLibrary } from "../../tooling/vite.js";

export default defineConfig({
  test: unitTests,
  pack: {
    ...nodeLibrary,
    entry: {
      index: "src/index.ts",
      image: "src/image.ts",
      "image-node": "src/image-node.ts",
      server: "src/server/index.ts",
    },
    banner: ({ fileName }) =>
      fileName === "server.d.ts"
        ? { dts: '/// <reference path="./virtual-askr-server.d.ts" />' }
        : undefined,
    copy: [{ from: "src/server/virtual-askr-server.d.ts" }],
    deps: {
      resolveDepSubpath: true,
      neverBundle: ["sharp", "vite", /^@askrjs\/(?:askr|node|server)(?:\/.*)?$/],
    },
  },
});
