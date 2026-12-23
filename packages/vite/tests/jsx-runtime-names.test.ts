import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build, createServer } from "vite-plus";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { askr } from "../src/index.ts";
import { traceSourcePosition } from "../src/source-map-rewrites.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sources = {
  "imports.tsx": [
    'import { Fragment, jsx, jsxs } from "@askrjs/askr/jsx-runtime";',
    "export const names: unknown[] = [typeof Fragment, typeof jsx, typeof jsxs];",
    'export const view = <Fragment><i>{"one"}</i><i>two</i></Fragment>;',
    'export const marker = "imports-marker";',
  ],
  "declares.tsx": [
    'const jsx = "own jsx";',
    "function jsxs(): string {",
    '  return "own jsxs";',
    "}",
    'const Fragment = "own fragment";',
    "export const names: unknown[] = [jsx, jsxs(), Fragment];",
    "export const view = <><i /></>;",
    'export const marker = "declares-marker";',
  ],
  "plain.jsx": [
    'import { Fragment } from "@askrjs/askr/jsx-runtime";',
    "export const names = [typeof Fragment];",
    "export const view = <Fragment><i /></Fragment>;",
    'export const marker = "plain-marker";',
  ],
};

const expected: Record<string, unknown[]> = {
  "imports.tsx": ["symbol", "function", "function"],
  "declares.tsx": ["own jsx", "own jsxs", "own fragment"],
  "plain.jsx": ["symbol"],
};

function fixture(name: keyof typeof sources): { root: string; source: string; file: string } {
  const root = mkdtempSync(join(process.cwd(), ".askr-vite-runtime-names-"));
  roots.push(root);
  const source = sources[name].join("\n");
  const file = join(root, name);
  writeFileSync(file, source);
  return { root, source, file };
}

function positionOf(code: string, token: string) {
  const offset = code.indexOf(token);
  if (offset < 0) throw new Error(`Missing token: ${token}`);
  const before = code.slice(0, offset).split("\n");
  return { line: before.length - 1, column: before.at(-1)!.length };
}

describe.each(Object.keys(sources) as (keyof typeof sources)[])(
  "a module with its own JSX runtime names (%s)",
  (name) => {
    it("should build, run, and map back to its source", async () => {
      const { root, source, file } = fixture(name);
      const result = await build({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [askr()],
        build: {
          lib: { entry: file, formats: ["es"], fileName: "out" },
          minify: false,
          sourcemap: true,
        },
      });
      const outputs = (Array.isArray(result) ? result : [result]) as any[];
      const chunk = outputs[0].output.find((entry: any) => entry.type === "chunk");

      const built = await import(pathToFileURL(join(root, "dist", chunk.fileName)).href);
      expect(built.names).toEqual(expected[name]);

      const token = `"${built.marker}"`;
      const generated = positionOf(chunk.code, token);
      expect(traceSourcePosition(chunk.map, generated.line, generated.column)?.line).toBe(
        positionOf(source, token).line,
      );
    }, 60_000);

    it("should load in the dev server for the browser and for SSR", async () => {
      const { root } = fixture(name);
      const server = await createServer({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [askr()],
        server: { middlewareMode: true, ws: false },
      });
      try {
        await expect(server.transformRequest(`/${name}`)).resolves.toBeTruthy();
        const loaded = await server.ssrLoadModule(`/${name}`);
        expect(loaded.names).toEqual(expected[name]);
      } finally {
        await server.close();
      }
    }, 60_000);
  },
);
