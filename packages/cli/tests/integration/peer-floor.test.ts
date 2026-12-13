import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import runtime from "@askrjs/askr/package.json" with { type: "json" };
import { minVersion } from "semver";
import { expect, test } from "vite-plus/test";
import manifest from "../../package.json" with { type: "json" };
import { packDependency, run } from "../helpers/packed-consumer";

const floor = minVersion(manifest.peerDependencies["@askrjs/askr"]);
if (!floor) throw new Error("Expected a minimum supported Askr peer.");

test.each([...new Set([floor.version, runtime.version])])(
  "packed CLI renders SSG with Askr %s",
  async (version) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-peer-floor-"));
    try {
      await fs.writeFile(
        path.join(root, "package.json"),
        `${JSON.stringify(
          {
            name: "askr-cli-peer-floor-consumer",
            private: true,
            type: "module",
            dependencies: {
              "@askrjs/askr": version === runtime.version ? packDependency("askr", root) : version,
              "@askrjs/cli": packDependency("cli", root),
            },
          },
          null,
          2,
        )}\n`,
      );
      await fs.writeFile(
        path.join(root, "ssg.config.ts"),
        `import { jsx } from "@askrjs/askr/jsx-runtime";
import { createRouteRegistry, route } from "@askrjs/askr/router";

const registry = createRouteRegistry(() => {
  route("/", () => jsx("main", { children: "Askr peer floor" }));
});

export const staticConfig = {
  registry,
  siteUrl: "https://example.com",
  document: ({ appHtml }) =>
    '<!doctype html><html><head><link rel="canonical" href="/"></head><body>' +
    appHtml +
    "</body></html>",
};
`,
      );

      await run("npm", ["install", "--no-audit", "--no-fund"], root);
      const installed = await fs.readFile(
        path.join(root, "node_modules/@askrjs/askr/package.json"),
        "utf8",
      );
      expect(JSON.parse(installed).version).toBe(version);
      await run(
        path.join(root, "node_modules", ".bin", "askr"),
        ["ssg", "--config", "./ssg.config.ts", "--output", "./dist"],
        root,
      );

      const [html, sitemap, report] = await Promise.all([
        fs.readFile(path.join(root, "dist", "index.html"), "utf8"),
        fs.readFile(path.join(root, "dist", "sitemap.xml"), "utf8"),
        fs.readFile(path.join(root, "dist", ".askr", "ssg-output.json"), "utf8"),
      ]);
      expect(html).toContain("Askr peer floor");
      expect(sitemap).toContain("https://example.com/");
      expect(JSON.parse(report).routes?.[0]?.route).toBe("/");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  },
  120_000,
);
