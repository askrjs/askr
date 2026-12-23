import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { ImagePipeline } from "../src/image-pipeline.ts";
import { sourceMapForRewrite, traceSourcePosition } from "../src/source-map-rewrites.ts";

let root: string;
beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-vite-declarations-"));
  for (const name of ["a.svg", "b.svg"]) {
    await fs.writeFile(
      path.join(root, name),
      `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="12"><title>${name}</title></svg>`,
    );
  }
});
afterAll(() => fs.rm(root, { recursive: true, force: true }));

async function transform(source: string, name = "module.tsx", command = "build") {
  const emitted: string[] = [];
  const warnings: string[] = [];
  const pipeline = new ImagePipeline({});
  pipeline.configure({ root, command, base: "/" } as never);
  const result = await pipeline.transformWithEdits(
    {
      emitFile(file) {
        emitted.push(file.name);
        return `asset${emitted.length}`;
      },
      getFileName: (reference) => reference,
      warn: (message) => warnings.push(message),
    },
    source,
    path.join(root, name),
  );
  return { result, emitted: emitted.sort(), warnings };
}

const named = 'import { image } from "@askrjs/vite/image";';
const declaration = 'image(new URL("./a.svg", import.meta.url))';
const lines = (...source: string[]) => source.join("\n");

describe("image() declarations that are processed", () => {
  it.each([
    [
      "after an apostrophe in JSX text",
      lines(named, "export const note = <i>Don't crop</i>;", `export const hero = ${declaration};`),
    ],
    [
      "after a quote in a regular expression",
      lines(named, "export const quote = /[\"'`]/;", `export const hero = ${declaration};`),
    ],
    [
      "after a nested template",
      lines(
        named,
        'export const text = `a ${`b ${"`"} c`} d`;',
        `export const hero = ${declaration};`,
      ),
    ],
    [
      "inside a template substitution",
      lines(named, `export const src = \`\${${declaration}.src}\`;`),
    ],
    [
      "inside a function",
      lines(named, "export function hero() {", `  return ${declaration};`, "}"),
    ],
    [
      "inside a JSX attribute",
      lines(named, `export const view = <img alt="" src={${declaration}.src} />;`),
    ],
    [
      "with comments and extra whitespace",
      lines(
        named,
        "export const hero = image /* callee */ (",
        "  // the source",
        "  new   URL /* url */ (",
        '    "./a.svg" /* path */,',
        "    import . meta . url,",
        "  ),",
        "  {",
        "    // only one width",
        "    widths: [100], /* done */",
        "  },",
        ");",
      ),
    ],
    [
      "with TypeScript syntax",
      lines(
        named,
        'import type { ImageOptions } from "@askrjs/vite/image";',
        "export const hero = image(new URL(`./a.svg`, import.meta.url)!, {",
        '  formats: ["webp"],',
        "  widths: [100],",
        "} satisfies ImageOptions);",
        "export type Declare = typeof image;",
      ),
    ],
    [
      "through an alias",
      lines(
        'import { image as picture } from "@askrjs/vite/image";',
        'export const hero = picture(new URL("./a.svg", import.meta.url));',
      ),
    ],
    [
      "through a namespace import",
      lines(
        'import * as images from "@askrjs/vite/image";',
        'export const hero = images.image(new URL("./a.svg", import.meta.url));',
        'export const View = () => <images.Image image={hero} alt="" />;',
        "export const component = images.Image;",
      ),
    ],
  ])("should process a declaration %s", async (_label, source) => {
    const { result, emitted } = await transform(source);
    expect(emitted).toEqual(["a.svg"]);
    expect(result!.code).toContain("__askrImage");
    expect(result!.code).not.toMatch(/new\s+URL/);
  });

  it.each([
    ["a member of another object", "export const hero = api.image(", ");"],
    ["a namespace passed to a function", "export const load = (api: any) => api.image(", ");"],
    [
      "a destructured function",
      "const { image: _other, image } = api; export const hero = image(",
      ");",
    ],
  ])("should process a declaration through %s", async (_label, before, after) => {
    const source = lines(
      'import * as api from "@askrjs/vite/image";',
      `${before}new URL("./a.svg", import.meta.url)${after}`,
    );
    expect((await transform(source)).emitted).toEqual(["a.svg"]);
  });

  it("should keep the local name of an aliased or namespaced declaration", async () => {
    const { result } = await transform(
      lines(
        'import { image as picture } from "@askrjs/vite/image";',
        'import * as images from "@askrjs/vite/image";',
        'export const a = picture(new URL("./a.svg", import.meta.url));',
        'export const b = images.image(new URL("./b.svg", import.meta.url));',
      ),
    );
    expect(result!.code).toContain("a = picture({__askrImage");
    expect(result!.code).toContain("b = images.image({__askrImage");
  });

  it.each([
    ["by name", 'import { image } from "./barrel";'],
    ["under another name", 'import { picture as image } from "./barrel";'],
    ["as a default", 'import image from "./barrel";'],
  ])("should process a declaration of image imported %s from elsewhere", async (_label, from) => {
    const source = lines(
      'import { Image } from "@askrjs/vite/image";',
      from,
      `export const hero = ${declaration};`,
    );
    expect((await transform(source)).emitted).toEqual(["a.svg"]);
  });

  it.each(["module.ts", "module.js"])(
    "should still find a declaration in %s when it does not parse",
    async (name) => {
      // Another plugin may turn this into valid code later.
      const source = lines(named, "const = ;", `export const hero = ${declaration};`);
      expect((await transform(source, name)).emitted).toEqual(["a.svg"]);
    },
  );

  it("should map code after a wrapped declaration to its original position", async () => {
    const source = lines(
      named,
      "export const hero = image(",
      '  new URL("./a.svg", import.meta.url),',
      "); export const tail = 1;",
      "export const marker = 2;",
    );
    const { result } = await transform(source, "mapped.ts");
    const map = sourceMapForRewrite(source, result!.code, result!.edits, "mapped.ts");
    const position = (code: string, token: string) => {
      const before = code.slice(0, code.indexOf(token)).split("\n");
      return { line: before.length - 1, column: before.at(-1)!.length };
    };
    for (const token of ["export const tail", "export const marker"]) {
      const generated = position(result!.code, token);
      expect(traceSourcePosition(map, generated.line, generated.column)).toEqual(
        position(source, token),
      );
    }
  });
});

describe("files in other formats", () => {
  const component = (...body: string[]) => lines("<script>", named, ...body, "</script>");

  it("should process declarations in a component with a trailing comma", async () => {
    const source = component(
      "export const hero = image(",
      '  new URL("./a.svg", import.meta.url),',
      ");",
    );
    const { emitted, warnings, result } = await transform(source, "Card.vue");
    expect(emitted).toEqual(["a.svg"]);
    expect(result!.code).toContain("image(");
    expect(warnings).toEqual([]);
  });

  it.each(["Card.vue", "Card.svelte", "page.mdx"])(
    "should warn when %s calls image() and no declaration is found",
    async (name) => {
      const source = lines("<p>Don't</p>", component(`export const hero = ${declaration};`));
      const { result, warnings } = await transform(source, name);
      expect(result).toBeUndefined();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(name);
    },
  );

  it("should not warn about a component that only imports Image", async () => {
    const source = lines("<script>", 'import { Image } from "@askrjs/vite/image";', "</script>");
    expect((await transform(source, "Card.vue")).warnings).toEqual([]);
  });
});

describe("calls that are not image() declarations", () => {
  it.each([
    [
      "a local function called image in a module that imports only Image",
      lines(
        'import { Image } from "@askrjs/vite/image";',
        "function image(url: URL) { return url; }",
        'export const url = image(new URL("./missing.svg", import.meta.url));',
        "export { Image };",
      ),
    ],
    [
      "a parameter or local that shadows the import",
      lines(
        named,
        "export function load(image: (url: URL) => URL) {",
        '  return image(new URL("./missing.svg", import.meta.url));',
        "}",
        "export function other() {",
        "  const image = (value: unknown) => value;",
        "  return image;",
        "}",
        "export const pick = ({ image }: { image: string }) => image;",
      ),
    ],
    [
      "names that only look like the import",
      lines(
        named,
        "export const object = { image: 1 };",
        "export const member = object.image;",
        'export const view = <svg><image href="x" /></svg>;',
      ),
    ],
    [
      "examples in strings and comments",
      lines(
        named,
        `export const example = '${declaration}';`,
        `// ${declaration};`,
        `/* ${declaration}; */`,
      ),
    ],
    [
      "a local arrow function",
      lines(
        'import { Image } from "@askrjs/vite/image";',
        "const image = (url: URL) => url;",
        'export const url = image(new URL("./missing.svg", import.meta.url));',
      ),
    ],
  ])("should leave %s unchanged", async (_label, source) => {
    const { result, emitted } = await transform(source);
    expect(result).toBeUndefined();
    expect(emitted).toEqual([]);
  });
});

describe("uses of image that are not declarations", () => {
  it.each([
    ["stores it", "export const declare = image;"],
    ["passes it", '["x"].map(image);'],
    ["lists it", "export const all = [image];"],
    ["exports it", "export { image }; export default image;"],
    ["re-exports it", 'export * from "@askrjs/vite/image";'],
    ["passes built metadata", "image({ __askrImage: true });"],
    ["does not parse, which Vite reports", "const = ;"],
  ])("should say nothing about a module that %s", async (_label, statement) => {
    const { result, warnings } = await transform(lines(named, statement));
    expect(result).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it.each([
    ["a URL held in a variable", "image(url);"],
    ["no argument", "image();"],
    ["a spread argument", "image(...args);"],
  ])("should warn about a call with %s and name its position", async (_label, statement) => {
    const { result, warnings } = await transform(lines(named, `  ${statement}`));
    expect(result).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/module\.tsx:2:3\b/);
  });

  it("should not warn when serving, where tests call image() with any URL", async () => {
    const source = lines(
      named,
      "export const load = (url: URL) => image(url);",
      "image(new URL(u));",
    );
    await expect(transform(source, "module.test.ts", "serve")).resolves.toMatchObject({
      result: undefined,
      warnings: [],
    });
  });

  it("should ignore a script with a top-level return whose match is a comment", async () => {
    const source = lines(`// ${named} ${declaration}`, "if (!module) return;");
    for (const name of ["module.js", "module.cjs"]) {
      await expect(transform(source, name)).resolves.toMatchObject({ result: undefined });
    }
  });
});

describe("declarations that cannot be processed", () => {
  it.each([
    ["an interpolated path", "image(new URL(`./${name}.svg`, import.meta.url));", /literal path/],
    ["another base URL", 'image(new URL("./a.svg", base));', /literal path/],
    ["an extra argument", 'image(new URL("./a.svg", import.meta.url), {}, 1);', /two arguments/],
    [
      "options held in a variable",
      'image(new URL("./a.svg", import.meta.url), options);',
      /must not reference options/,
    ],
    [
      "spread options",
      'image(new URL("./a.svg", import.meta.url), { ...options });',
      /static object/,
    ],
    [
      "an invalid option value",
      'image(new URL("./a.svg", import.meta.url), { fit: "stretch" });',
      /fit must be/,
    ],
    ["a missing source file", 'image(new URL("./gone.svg", import.meta.url));', /gone\.svg/],
  ])("should reject %s and name its position", async (_label, statement, message) => {
    const source = lines(named, "export const ready = true;", `  ${statement}`);
    for (const text of [source, `\uFEFF${source}`]) {
      const failure = await transform(text).then(
        () => undefined,
        (error: Error) => error,
      );
      expect(failure?.message).toMatch(/@askrjs\/vite/);
      expect(failure?.message).toMatch(message);
      expect(failure?.message).toMatch(/module\.tsx:3:3\b/);
    }
  });

  it("should not count a byte order mark as a column", async () => {
    const source = `\uFEFF${named} image(new URL("./a.svg", import.meta.url), options);`;
    const column = source.indexOf("image(new");
    await expect(transform(source)).rejects.toThrow(new RegExp(`module\\.tsx:1:${column}\\b`));
  });

  it("should replace the right text after a byte order mark", async () => {
    const { result } = await transform(`\uFEFF${named}\nexport const hero = ${declaration};`);
    expect(result!.code).toMatch(/hero = image\(\{__askrImage:true,.*\}\);$/);
  });

  it("should report a position in the file as written after another transform", async () => {
    const written = lines(named, `  image(new URL("./gone.svg", import.meta.url));`);
    const pipeline = new ImagePipeline({});
    pipeline.configure({ root, command: "build", base: "/" } as never);
    const context = {
      // Two lines were added above the module.
      getCombinedSourcemap: () => ({ version: 3, mappings: ";;AAAA;AACA" }),
    };
    await expect(
      pipeline.transformWithEdits(context as never, `\n\n${written}`, path.join(root, "a.ts")),
    ).rejects.toThrow(/a\.ts:2:3\b/);
  });
});

describe("calls that are not the package's own function", () => {
  const imported = 'import { Image } from "@askrjs/vite/image";';
  const literal = 'new URL("./a.svg", import.meta.url)';
  const template = "new URL(`./a.svg`, import.meta.url)";
  const bases = [
    ["module.ts", 'import { doc } from "./doc";'],
    ["Card.vue", "<p/>"],
  ] as const;

  it.each([
    ["a template literal and more arguments", `doc.image(${template}, 10, 10);`],
    ["more arguments", `doc.image(${literal}, 10, 10);`],
    ["a variable second argument", `doc.image(${literal}, size);`],
    ["a template literal", `doc.image(${template});`],
    ["a trailing comma in the URL", 'doc.image(new URL("./a.svg", import.meta.url,));'],
    ["a trailing comma after the options", `doc.image(${literal}, {},);`],
    ["a comment", `doc.image(/* a */ ${literal});`],
    ["a comment in the options", `doc.image(${literal}, { /* a */ });`],
    ["a computed path", "doc.image(new URL(path, import.meta.url));"],
    ["a missing source file", 'doc.image(new URL("./gone.svg", import.meta.url));'],
    ["an option the package rejects", `doc.image(${literal}, { fit: "stretch" });`],
  ])("should leave a call with %s as written and build", async (_label, statement) => {
    for (const [name, first] of bases) {
      const { result } = await transform(lines(imported, first, statement), name);
      expect(result).toBeUndefined();
    }
  });

  const missing = 'new URL("./gone.svg", import.meta.url)';
  const unusable = [
    ["a missing file", `(${missing});`, /gone\.svg/],
    ["a variable option", `(${literal}, options);`, /must not reference options/],
  ] as const;

  it.each([
    ["module.ts", 'import { image } from "./barrel";', "image"],
    ["module.ts", 'import image from "./barrel";', "image"],
    ["module.ts", 'import { picture as $image } from "./barrel";', "$image"],
    ["Card.vue", 'import { image } from "./barrel";', "image"],
    ["Card.vue", "<p/>", "image"],
    ["module.ts", "const = ;", "image"],
  ])("should fail as before in %s after %s", async (name, first, callee) => {
    for (const [, call, message] of unusable) {
      const source = lines(imported, first, `${callee}${call}`);
      await expect(transform(source, name)).rejects.toThrow(message);
    }
  });

  it.each([
    ["a member", "doc.image"],
    ["a name that is not imported", "$image"],
    ["a destructured name", "const { image } = doc; image"],
  ])("should only warn when %s cannot be built", async (_label, callee) => {
    for (const [, call] of unusable) {
      const { result, warnings } = await transform(lines(imported, `${callee}${call}`));
      expect(result).toBeUndefined();
      expect(warnings).toHaveLength(1);
    }
  });

  it("should not treat a catch binding as the package's import", async () => {
    const source = lines(
      named,
      "try {} catch (image: any) { image(new URL(path, import.meta.url)); }",
    );
    await expect(transform(source)).resolves.toMatchObject({ result: undefined });
  });

  // What the previous release wrote for these calls.
  it.each([
    ["a member", `doc.image(${literal});`, /^doc\.image\(\{__askrImage:true,.*\}\);$/],
    ["a name ending in image", `$image(${literal});`, /^\$image\(\{__askrImage:true,.*\}\);$/],
    ["spaces and options", `image (${literal}, {});`, /^image\(\{__askrImage:true,.*\}\);$/],
  ])("should rewrite %s the way the previous release did", async (_label, statement, output) => {
    for (const [name, first] of bases) {
      const { result } = await transform(lines(imported, first, statement), name);
      expect(result!.code.split("\n").at(-1)).toMatch(output);
    }
  });

  it.each([
    ["an import with no names", 'import {} from "@askrjs/vite/image";'],
    ["a module declaration", 'declare module "x" { export * from "@askrjs/vite/image"; }'],
  ])("should process a barrel image when the package is named by %s", async (_label, mention) => {
    const source = lines(mention, 'import { image } from "./barrel";', `${declaration};`);
    expect((await transform(source, "module.ts")).emitted).toEqual(["a.svg"]);
  });

  it("should accept a trailing comma in a component only for the package's image", async () => {
    const call = 'image(new URL("./a.svg", import.meta.url,), {},);';
    expect((await transform(lines(named, call), "Card.vue")).emitted).toEqual(["a.svg"]);
    const namespace = 'import * as images from "@askrjs/vite/image";';
    expect((await transform(lines(namespace, `images.${call}`), "Card.vue")).emitted).toEqual([
      "a.svg",
    ]);
    for (const other of [`doc.${call}`, `$${call}`]) {
      expect((await transform(lines(named, other), "Card.vue")).emitted).toEqual([]);
    }
  });
});
