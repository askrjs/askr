import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { runAddCli } from "../src/bin/add";
import { runCreateCli } from "../src/bin/create";

const REGISTRY = "src/server/action-registry.ts";
const AUTHORIZATIONS = "src/action-authorizations.ts";

let tempRoot = "";
let template = "";
let projects = 0;

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-action-edit-"));
  const previousCwd = process.cwd();
  try {
    process.chdir(tempRoot);
    const quiet = { log() {}, error() {} };
    expect(await runCreateCli(["full-stack", "template", "--no-install"], quiet)).toBe(0);
  } finally {
    process.chdir(previousCwd);
  }
  template = path.join(tempRoot, "template");
});

afterAll(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
});

async function project() {
  const root = path.join(tempRoot, `project-${(projects += 1)}`);
  await fs.cp(template, root, { recursive: true });
  const logs: string[] = [];
  const errors: string[] = [];
  const io = {
    log: (...args: unknown[]) => void logs.push(args.join(" ")),
    error: (...args: unknown[]) => void errors.push(args.join(" ")),
  };
  const read = (file: string) => fs.readFile(path.join(root, file), "utf8");
  const write = async (file: string, content: string) => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), content);
  };
  const edit = async (file: string, search: string, replacement: string) => {
    const content = await read(file);
    expect(content).toContain(search);
    await write(
      file,
      content.replace(search, () => replacement),
    );
  };
  const exists = (file: string) =>
    fs.access(path.join(root, file)).then(
      () => true,
      () => false,
    );
  const add = (name: string, route: string, ...flags: string[]) =>
    runAddCli(["action", name, "--route", route, "--cwd", root, ...flags], io);
  const generated = (slug: string) =>
    Promise.all(
      [
        `src/actions/${slug}.ts`,
        `src/server/actions/${slug}.ts`,
        `tests/actions/${slug}.test.ts`,
      ].map(exists),
    );
  return { root, logs, errors, read, write, edit, exists, add, generated };
}

function lines(...values: string[]): string {
  return [...values, ""].join("\n");
}

const UNEDITED_REGISTRY = lines(
  'import { handleAction } from "@askrjs/server/askr";',
  'import { approveAction } from "../actions/approve";',
  'import { createMessageAction } from "../actions/create-message";',
  'import { publishAction } from "../actions/publish";',
  'import { approve } from "./actions/approve";',
  'import { createMessage } from "./actions/create-message";',
  'import { publish } from "./actions/publish";',
  "",
  "export function createActionHandlers() {",
  "  return [",
  "    handleAction(approveAction, approve),",
  "    handleAction(createMessageAction, createMessage),",
  "    handleAction(publishAction, publish),",
  "  ] as const;",
  "}",
);

const UNEDITED_AUTHORIZATIONS = lines(
  'import type { ActionDescriptor } from "@askrjs/askr/actions";',
  'import { approveAction } from "./actions/approve";',
  'import { createMessageAction } from "./actions/create-message";',
  'import { publishAction } from "./actions/publish";',
  "",
  "const actionsByRoute: Readonly<Record<string, readonly ActionDescriptor[]>> = Object.freeze({",
  '  "/": [createMessageAction],',
  '  "/r": [approveAction, publishAction],',
  "});",
  "",
  "export function actionsFor(path: string): readonly ActionDescriptor[] {",
  "  return actionsByRoute[path] ?? [];",
  "}",
);

test("adds actions to an unedited project in the project's own style, repeatably", async () => {
  const app = await project();

  expect(await app.add("publish", "/r")).toBe(0);
  expect(await app.add("approve", "/r")).toBe(0);
  expect(await app.read(REGISTRY)).toBe(UNEDITED_REGISTRY);
  expect(await app.read(AUTHORIZATIONS)).toBe(UNEDITED_AUTHORIZATIONS);

  expect(await app.add("approve", "/r", "--force")).toBe(0);
  expect(await app.read(REGISTRY)).toBe(UNEDITED_REGISTRY);
  expect(await app.read(AUTHORIZATIONS)).toBe(UNEDITED_AUTHORIZATIONS);
  expect(app.errors).toEqual([]);
});

test("keeps hand-written code in both shared files, also with --force", async () => {
  const app = await project();
  await app.edit(
    REGISTRY,
    "export function createActionHandlers() {\n  return [",
    lines(
      'import { audit } from "./audit";',
      "",
      "// my registry note",
      "export const userExtra = 1;",
      "",
      "export function createActionHandlers() {",
      "  audit();",
      "  return [...audit.handlers, /* mine */ ",
    ).trimEnd() + " ",
  );
  await app.edit(
    AUTHORIZATIONS,
    '  "/": [createMessageAction],\n',
    '  // who may post\n  "/": [createMessageAction], // home\n  "/admin": [adminAction],\n',
  );
  await app.edit(
    AUTHORIZATIONS,
    "return actionsByRoute[path] ?? [];",
    "return actionsByRoute[path.toLowerCase()] ?? [];",
  );
  await app.write(AUTHORIZATIONS, `${await app.read(AUTHORIZATIONS)}// my note\n`);
  const before = [await app.read(REGISTRY), await app.read(AUTHORIZATIONS)];

  expect(await app.add("approve", "/r")).toBe(0);
  const registry = await app.read(REGISTRY);
  const authorizations = await app.read(AUTHORIZATIONS);

  // Every earlier line survives; the registration line is the only one rewritten.
  for (const [index, content] of [registry, authorizations].entries()) {
    for (const line of before[index].split("\n")) {
      if (!line.includes("return [...audit.handlers")) expect(content).toContain(line);
    }
  }
  expect(registry).toContain("...audit.handlers,");
  expect(registry).toContain("/* mine */");
  expect(registry).toContain("handleAction(createMessageAction, createMessage)");
  expect(registry).toContain("handleAction(approveAction, approve)");
  expect(authorizations).toContain('"/r": [approveAction],');

  expect(await app.add("approve", "/r", "--force")).toBe(0);
  expect(await app.read(REGISTRY)).toBe(registry);
  expect(await app.read(AUTHORIZATIONS)).toBe(authorizations);
});

test("edits reformatted files without reformatting what is there", async () => {
  const app = await project();
  await app.write(
    REGISTRY,
    lines(
      "import { createMessage } from './actions/create-message.js'",
      "import {",
      "  handleAction as action,",
      "} from '@askrjs/server/askr'",
      "import {",
      "  createMessageAction,",
      "} from '../actions/create-message.js'",
      "",
      "export const createActionHandlers = () => [",
      "  action(",
      "    createMessageAction,",
      "    createMessage",
      "  ) // no trailing comma",
      "]",
    ),
  );
  await app.write(
    AUTHORIZATIONS,
    lines(
      "import { createMessageAction } from './actions/create-message.js'",
      "const actionsByRoute = { '/r': [createMessageAction] }",
      "export const actionsFor = (path: string) => actionsByRoute[path as '/r'] ?? []",
    ),
  );

  expect(await app.add("zeta", "/r")).toBe(0);

  expect(await app.read(REGISTRY)).toBe(
    lines(
      "import { createMessage } from './actions/create-message.js'",
      "import { zeta } from './actions/zeta.js';",
      "import {",
      "  handleAction as action,",
      "} from '@askrjs/server/askr'",
      "import {",
      "  createMessageAction,",
      "} from '../actions/create-message.js'",
      "import { zetaAction } from '../actions/zeta.js';",
      "",
      "export const createActionHandlers = () => [",
      "  action(",
      "    createMessageAction,",
      "    createMessage",
      "  ), // no trailing comma",
      "  action(zetaAction, zeta),",
      "]",
    ),
  );
  expect(await app.read(AUTHORIZATIONS)).toBe(
    lines(
      "import { createMessageAction } from './actions/create-message.js'",
      "import { zetaAction } from './actions/zeta.js';",
      "const actionsByRoute = { '/r': [createMessageAction, zetaAction] }",
      "export const actionsFor = (path: string) => actionsByRoute[path as '/r'] ?? []",
    ),
  );
});

test("keeps CRLF line endings", async () => {
  const app = await project();
  for (const file of [REGISTRY, AUTHORIZATIONS]) {
    await app.write(file, (await app.read(file)).replaceAll("\n", "\r\n"));
  }

  expect(await app.add("approve", "/r")).toBe(0);
  expect(await app.add("publish", "/r")).toBe(0);

  expect(await app.read(REGISTRY)).toBe(UNEDITED_REGISTRY.replaceAll("\n", "\r\n"));
  expect(await app.read(AUTHORIZATIONS)).toBe(UNEDITED_AUTHORIZATIONS.replaceAll("\n", "\r\n"));
});

test("extends the registry written by earlier CLI versions", async () => {
  const app = await project();
  await app.write(
    REGISTRY,
    lines(
      "import { defineServerActions, handleAction } from '@askrjs/server/askr';",
      "import { createMessageAction } from '../actions/create-message.js';",
      "import { createMessage } from './actions/create-message.js';",
      "",
      "export function createActions(deps: object) {",
      "  return defineServerActions({ dependencies: deps,",
      "    csrf: { secret: 'mine' },",
      "  },",
      "    handleAction(createMessageAction, createMessage),",
      "  );",
      "}",
    ),
  );

  expect(await app.add("approve", "/")).toBe(0);

  expect(await app.read(REGISTRY)).toContain(
    lines(
      "  },",
      "    handleAction(approveAction, approve),",
      "    handleAction(createMessageAction, createMessage),",
      "  );",
    ),
  );
  expect(await app.read(AUTHORIZATIONS)).toContain('"/": [approveAction, createMessageAction],');
});

const UNSAFE: readonly [string, string, string, string][] = [
  [
    "handlers are no longer a returned array",
    REGISTRY,
    "return [handleAction(createMessageAction, createMessage)] as const;",
    "return buildHandlers([handleAction(createMessageAction, createMessage)]);",
  ],
  [
    "the registry has several returns",
    REGISTRY,
    "  return [",
    "  if (process.env.OFF) return [];\n  return [",
  ],
  ["a file has a syntax error", REGISTRY, "as const;", "as const;\n  const ="],
  [
    "the route map was replaced",
    AUTHORIZATIONS,
    "return actionsByRoute[path] ?? [];",
    "return [];",
  ],
  [
    "a spread may define the same route",
    AUTHORIZATIONS,
    '  "/": [createMessageAction],\n',
    '  "/": [createMessageAction],\n  ...extraRoutes,\n',
  ],
  [
    "the route entry is not an array literal",
    AUTHORIZATIONS,
    '  "/": [createMessageAction],\n',
    '  "/": [createMessageAction],\n  "/r": adminActions,\n',
  ],
];

for (const [reason, file, search, replacement] of UNSAFE) {
  test(`writes nothing and explains the manual edit when ${reason}`, async () => {
    const app = await project();
    await app.edit(file, search, replacement);
    const before = [await app.read(REGISTRY), await app.read(AUTHORIZATIONS)];

    expect(await app.add("approve", "/r")).toBe(1);

    expect([await app.read(REGISTRY), await app.read(AUTHORIZATIONS)]).toEqual(before);
    expect(await app.generated("approve")).toEqual([false, false, false]);
    const message = app.errors.join("\n");
    expect(message).toContain(`Cannot safely update ${file}`);
    expect(message).toContain(reason.includes("syntax") ? "syntax error" : "approveAction");
    expect(await fs.readdir(path.join(app.root, "src"))).not.toContainEqual(
      expect.stringContaining(".askr-"),
    );
  });
}

test("keeps comments inside one-line empty lists", async () => {
  const app = await project();
  await app.edit(
    AUTHORIZATIONS,
    '  "/": [createMessageAction],\n',
    '  "/r": [/* see SEC-12 */],\n',
  );
  await app.edit(REGISTRY, "[handleAction(createMessageAction, createMessage)]", "[/* note */]");

  expect(await app.add("approve", "/r")).toBe(0);

  expect(await app.read(AUTHORIZATIONS)).toContain('"/r": [/* see SEC-12 */ approveAction],');
  expect(await app.read(REGISTRY)).toContain("[/* note */ handleAction(approveAction, approve)]");
});

test("does not write a new entry inside a multiline comment", async () => {
  const app = await project();
  await app.edit(AUTHORIZATIONS, '{\n  "/": [createMessageAction],\n}', "{ /*\n  nothing yet */ }");

  expect(await app.add("approve", "/r")).toBe(0);

  expect(await app.read(AUTHORIZATIONS)).toContain(
    lines("{ /*", "  nothing yet */", '  "/r": [approveAction],', "});"),
  );
});

test("registers and authorizes despite look-alikes elsewhere in the files", async () => {
  const app = await project();
  await app.write(
    REGISTRY,
    lines(
      'import { handleAction } from "@askrjs/server/askr";',
      'import { approveAction } from "../actions/approve";',
      'import { approve } from "./actions/approve";',
      "export const forTests = () => [handleAction(approveAction, approve)];",
      "export function createActionHandlers() {",
      "  return [] as const;",
      "}",
    ),
  );
  await app.edit(
    AUTHORIZATIONS,
    "const actionsByRoute",
    lines(
      'import { approveAction } from "./actions/approve";',
      'export const draftRoutes = { "/r": [approveAction] };',
      'export const auditedRoutes = { "/old": [approveAction] };',
      "const actionsByRoute",
    ).trimEnd(),
  );

  expect(await app.add("approve", "/r")).toBe(0);

  expect(await app.read(REGISTRY)).toContain(
    "return [handleAction(approveAction, approve)] as const;",
  );
  const authorizations = await app.read(AUTHORIZATIONS);
  expect(authorizations).toContain('draftRoutes = { "/r": [approveAction] };');
  expect(authorizations).toContain('auditedRoutes = { "/old": [approveAction] };');
  expect(authorizations).toContain('  "/r": [approveAction],\n});');
});

/** Every refusal names the file, changes nothing and keeps refusing until it is resolved. */
async function refused(app: Awaited<ReturnType<typeof project>>, ...args: string[]) {
  const before = [await app.read(REGISTRY), await app.read(AUTHORIZATIONS)];
  const [name, route, ...flags] = args;
  app.errors.length = 0;
  expect(await app.add(name, route, ...flags)).toBe(1);
  expect([await app.read(REGISTRY), await app.read(AUTHORIZATIONS)]).toEqual(before);
  return app.errors.join("\n");
}

test("refuses a new route until the old authorization is removed by hand", async () => {
  const app = await project();
  expect(await app.add("approve", '/a"b')).toBe(0);
  await app.edit(
    AUTHORIZATIONS,
    "\n});",
    '\n  // next section\n  "/z": [createMessageAction],\n});',
  );

  const message = await refused(app, "approve", "/next", "--force");
  expect(message).toContain('under "/next" and under no other route');

  // Adding the new entry alone is not enough.
  await app.edit(AUTHORIZATIONS, "\n});", '\n  "/next": [approveAction],\n});');
  await refused(app, "approve", "/next", "--force");

  await app.edit(AUTHORIZATIONS, '  "/a\\"b": [approveAction],\n', "");
  expect(await app.add("approve", "/next", "--force")).toBe(0);
  const authorizations = await app.read(AUTHORIZATIONS);
  expect(authorizations).toContain("// next section");
  expect(authorizations.match(/approveAction\]/g)).toHaveLength(1);
});

test("refuses computed route keys instead of creating a duplicate", async () => {
  const app = await project();
  await app.edit(AUTHORIZATIONS, '"/": [', "[createMessageActionRoute]: [");
  await app.edit(
    AUTHORIZATIONS,
    "import { createMessageAction }",
    "import { createMessageAction, createMessageActionRoute }",
  );

  const message = await refused(app, "approve", "/");
  expect(message).toContain("literal");

  await app.edit(AUTHORIZATIONS, "[createMessageActionRoute]:", '"/":');
  expect(await app.add("approve", "/")).toBe(0);
  expect(await app.read(AUTHORIZATIONS)).toContain('"/": [approveAction, createMessageAction],');
});

test("imports under another name when the generated one is taken", async () => {
  const app = await project();
  await app.edit(
    REGISTRY,
    "export function createActionHandlers",
    "export const approve = 1;\n\nexport function createActionHandlers",
  );

  expect(await app.add("approve", "/r")).toBe(0);
  expect(await app.add("handle-action", "/r")).toBe(0);

  const registry = await app.read(REGISTRY);
  expect(registry).toContain('import { approve as approve_2 } from "./actions/approve";');
  expect(registry).toContain("handleAction(approveAction, approve_2)");
  expect(registry).toContain(
    'import { handleAction as handleAction_2 } from "./actions/handle-action";',
  );
  expect(registry).toContain("handleAction(handleActionAction, handleAction_2)");
});

test("gives two new imports different names, in the edit and in the printed steps", async () => {
  const bare = lines("export function createActionHandlers() {", "  return [];", "}");
  const imports = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("import "));
  const expected = [
    'import { handleAction } from "@askrjs/server/askr";',
    'import { handleActionAction } from "../actions/handle-action";',
    'import { handleAction as handleAction_2 } from "./actions/handle-action";',
  ];

  const edited = await project();
  await edited.write(REGISTRY, bare);
  expect(await edited.add("handle-action", "/r")).toBe(0);
  const registry = await edited.read(REGISTRY);
  expect(imports(registry).sort()).toEqual([...expected].sort());
  expect(registry).toContain("handleAction(handleActionAction, handleAction_2)");

  const stopped = await project();
  await stopped.write(REGISTRY, bare.replace("return [];", "return build();"));
  const message = await refused(stopped, "handle-action", "/r");
  expect(imports(message)).toEqual(expected);
  expect(message).toContain("handleAction(handleActionAction, handleAction_2)");
});

test("says to replace an entry whose descriptor comes through another module", async () => {
  const app = await project();
  await app.write("src/actions/index.ts", 'export * from "./approve";\n');
  await app.write(
    REGISTRY,
    lines(
      'import { handleAction } from "@askrjs/server/askr";',
      'import { approveAction } from "../actions";',
      'import { approve } from "./actions/approve";',
      "export function createActionHandlers() {",
      "  return [handleAction(approveAction, approve)];",
      "}",
    ),
  );
  await app.edit(
    AUTHORIZATIONS,
    "const actionsByRoute",
    'import { approveAction } from "./actions";\nconst actionsByRoute',
  );
  await app.edit(AUTHORIZATIONS, "\n});", '\n  "/r": [approveAction],\n});');

  const message = await refused(app, "approve", "/r");
  expect(message.match(/[Rr]eplace/g)).toHaveLength(2);

  const imported = "import { approveAction as approveAction_2 } from";
  expect(message).toContain(`${imported} "../actions/approve";`);
  expect(message).toContain(`${imported} "./actions/approve";`);
  for (const [file, from] of [
    [REGISTRY, "../actions/approve"],
    [AUTHORIZATIONS, "./actions/approve"],
  ]) {
    await app.edit(file, "import {", `${imported} "${from}";\nimport {`);
  }
  await app.edit(REGISTRY, "handleAction(approveAction,", "handleAction(approveAction_2,");
  await app.edit(AUTHORIZATIONS, '"/r": [approveAction]', '"/r": [approveAction_2]');

  expect(await app.add("approve", "/r")).toBe(0);
});

test("finishes once the printed steps have been followed", async () => {
  const app = await project();
  await app.write(
    REGISTRY,
    lines(
      'import { handleAction } from "@askrjs/server/askr";',
      "const approve = () => [];",
      "export const createActionHandlers = () => compose(approve);",
    ),
  );
  await app.write(
    AUTHORIZATIONS,
    lines("const table = {};", "export const actionsFor = (path: string) => table[path] ?? [];"),
  );

  const message = await refused(app, "approve", "/r");
  const printed = message.split("\n").map((line) => line.trim());
  const imports = printed.filter((line) => line.startsWith("import "));
  expect(message).toContain("handleAction(approveAction, approve_2)");

  await app.write(
    REGISTRY,
    lines(
      ...imports.filter(
        (line) => !line.includes('from "./actions/approve";') || line.includes(" as "),
      ),
      'import { handleAction } from "@askrjs/server/askr";',
      "const approve = () => [];",
      "export const createActionHandlers = () => [...compose(approve), handleAction(approveAction, approve_2)];",
    ),
  );
  await app.write(
    AUTHORIZATIONS,
    lines(
      'import { approveAction } from "./actions/approve";',
      'const actionsByRoute = { "/r": [approveAction] };',
      "export const actionsFor = (path: string) => actionsByRoute[path] ?? [];",
    ),
  );
  const resolved = [await app.read(REGISTRY), await app.read(AUTHORIZATIONS)];

  expect(await app.add("approve", "/r")).toBe(0);
  expect([await app.read(REGISTRY), await app.read(AUTHORIZATIONS)]).toEqual(resolved);
  expect(await app.generated("approve")).toEqual([true, true, true]);
});

test("leaves other imports alone when an action's files were deleted", async () => {
  const app = await project();
  expect(await app.add("approve", "/r")).toBe(0);
  const registry = await app.read(REGISTRY);
  const authorizations = await app.read(AUTHORIZATIONS);
  await fs.rm(path.join(app.root, "src/actions/approve.ts"));

  expect(await app.add("publish", "/r")).toBe(0);
  expect(await app.read(REGISTRY)).toBe(UNEDITED_REGISTRY);
  expect(app.logs.join("\n")).toContain("src/actions/approve.ts, which does not exist");

  await app.write(REGISTRY, registry);
  await app.write(AUTHORIZATIONS, authorizations);
  await fs.rm(path.join(app.root, "src/server/actions/approve.ts"));
  await fs.rm(path.join(app.root, "tests/actions/approve.test.ts"));
  expect(await app.add("approve", "/r")).toBe(0);
  expect(await app.read(REGISTRY)).toBe(registry);
  expect(await app.read(AUTHORIZATIONS)).toBe(authorizations);
});

test("does not overwrite a hand-written action test without --force", async () => {
  const app = await project();
  await app.write("tests/actions/approve.test.ts", "// mine\n");

  expect(await app.add("approve", "/r")).toBe(1);

  expect(await app.read("tests/actions/approve.test.ts")).toBe("// mine\n");
  expect(await app.exists("src/actions/approve.ts")).toBe(false);
});

/** Run a registry module with every import stubbed by its exported name. */
function evaluate(source: string): Record<string, (...args: string[]) => unknown> {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext },
  });
  const exports = {};
  const stub = () =>
    new Proxy(
      {},
      {
        get: (_, name) =>
          name === "handleAction" || name === "defineServerActions"
            ? name === "handleAction"
              ? (descriptor: unknown) => descriptor
              : (_options: unknown, ...entries: unknown[]) => entries
            : String(name),
      },
    );
  new Function("require", "exports", outputText)(stub, exports);
  return exports;
}

function comments(source: string): string[] {
  return source.match(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g) ?? [];
}

function inOrder(part: readonly string[], whole: readonly string[]): boolean {
  let next = 0;
  for (const value of whole) if (value === part[next]) next += 1;
  return next === part.length;
}

const REGISTRY_HEAD = lines(
  'import { handleAction } from "@askrjs/server/askr";',
  'import { createMessageAction } from "../actions/create-message";',
  'import { createMessage } from "./actions/create-message";',
);
const ENTRY = "handleAction(createMessageAction, createMessage)";
const REGISTRY_BODIES = [
  `return [${ENTRY}] as const;`,
  "return [] as const;",
  "return [/* note */] as const;",
  "return [ /*\n  nothing yet */ ];",
  "return [\n    // none yet\n  ];",
  `return [\n    ${ENTRY}, // first\n  ];`,
  `return [\n    ${ENTRY} /* no comma */\n  ];`,
  `return [${ENTRY} /* last */];`,
  `return [\n    /* lead */ ${ENTRY}];`,
  `const extra = () => [${ENTRY}];\n  return [${ENTRY}];`,
];

const MAPS = [
  '{\n  "/": [createMessageAction],\n}',
  "{}",
  "{ /* none */ }",
  "{ /*\n  nothing yet */ }",
  "{\n  // none\n}",
  '{ "/": [createMessageAction] }',
  '{ "/r": [] }',
  '{ "/r": [/* see SEC-12 */] }',
  '{\n  "/r": [\n    createMessageAction // why\n  ],\n}',
  '{\n  "/r": [createMessageAction] /* r */,\n  // next section\n  "/z": []\n}',
  "{\n  '/a': [createMessageAction], // a\n}",
  '{\n  "/r": [ /*\n  keep */ ],\n}',
];

const EXTRAS = [
  "",
  'export const draftRoutes = { "/r": [approveAction], "/old": [approveAction] };\n',
  "export function unrelated() {\n  return [/* empty */];\n}\n",
];

test("holds its rules across many shapes of the shared files", { timeout: 60_000 }, async () => {
  const app = await project();
  let succeeded = 0;
  let total = 0;
  for (const [bodyIndex, body] of REGISTRY_BODIES.entries()) {
    for (const [mapIndex, map] of MAPS.entries()) {
      const extra = EXTRAS[(bodyIndex + mapIndex) % EXTRAS.length];
      const eol = (bodyIndex * 5 + mapIndex) % 4 === 0 ? "\r\n" : "\n";
      const registry = `${REGISTRY_HEAD}\nexport function createActionHandlers() {\n  ${body}\n}\n`;
      const authorizations = lines(
        'import { createMessageAction } from "./actions/create-message";',
        extra && 'import { approveAction } from "./actions/approve";',
        extra,
        `const actionsByRoute = Object.freeze(${map});`,
        "export const actionsFor = (path: string) => actionsByRoute[path] ?? [];",
      );
      const before = [registry, authorizations].map((text) => text.replaceAll("\n", eol));
      await app.write(REGISTRY, before[0]);
      await app.write(AUTHORIZATIONS, before[1]);
      await Promise.all(
        [
          "src/actions/approve.ts",
          "src/server/actions/approve.ts",
          "tests/actions/approve.test.ts",
        ].map((file) => fs.rm(path.join(app.root, file), { force: true })),
      );
      app.errors.length = 0;

      const label = `${JSON.stringify(body)} with ${JSON.stringify(map)}`;
      const code = await app.add("approve", "/r");
      const after = [await app.read(REGISTRY), await app.read(AUTHORIZATIONS)];
      total += 1;
      if (code !== 0) {
        expect(after, label).toEqual(before);
        expect(await app.generated("approve"), label).toEqual([false, false, false]);
        continue;
      }
      succeeded += 1;
      for (const [index, content] of after.entries()) {
        expect(inOrder(comments(before[index]), comments(content)), label).toBe(true);
        // Nothing but blank space and separators may differ around what was there.
        const words = (text: string) => text.match(/[^\s,[\]{}]+/g) ?? [];
        expect(inOrder(words(before[index]), words(content)), label).toBe(true);
      }
      const registered = evaluate(after[0]).createActionHandlers() as string[];
      expect(
        registered.filter((entry) => entry === "approveAction"),
        label,
      ).toHaveLength(1);
      const { actionsFor } = evaluate(after[1]);
      expect(actionsFor("/r"), label).toContain("approveAction");
      for (const route of ["/", "/a", "/z", "/old"]) {
        expect(actionsFor(route) ?? [], label).not.toContain("approveAction");
      }
      const original = evaluate(before[1]).actionsFor;
      for (const route of ["/", "/r", "/a", "/z"]) {
        expect(actionsFor(route), label).toEqual(
          expect.arrayContaining(original(route) as string[]),
        );
      }
    }
  }
  expect(succeeded).toBe(total);
});
