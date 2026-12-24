import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { runAnalysis } from "../src/analysis/runner";

const prelude = `
  import { derive, selector, state } from "@askrjs/askr";
  import { action } from "@askrjs/askr/actions";
  import { createMutation, createQuery } from "@askrjs/askr/data";
  import { on, resource, stream, task, timer } from "@askrjs/askr/resources";
  import { onRouteChange } from "@askrjs/askr/router";
  declare const x: any, y: any, items: any[], work: () => void, load: () => any;
  declare function fail(): never;
  declare function rethrow(error: unknown): never;
`;

/** Each case is the body of a component. Lines marked "// bad" must be reported. */
const cases: Record<string, string> = {
  "early return": `
    if (x) return <div />;
    const s = state(0); // bad`,
  "early return in a block": `
    if (x) {
      work();
      return null;
    }
    {
      state(0); // bad
    }`,
  "every branch returns": `
    if (x) return state(0); // bad
    else return null;`,
  "one branch returns": `
    if (x) {
      if (y) return null;
    } else {
      work();
    }
    state(0); // bad`,
  "constant condition": `
    if (false) return null;
    state(0);`,
  "return after the last hook": `
    state(0);
    if (x) return null;
    return <div />;`,
  "hook in the only returned expression": `
    return foo(state(0));`,
  "hook in a later returned expression": `
    if (x) return null;
    return foo(state(0)); // bad`,
  "hook in a later condition": `
    if (x) return null;
    if (state(0)()) work(); // bad`,
  "return inside nested functions": `
    const pick = () => { if (x) return 1; return 2; };
    items.forEach(function (item) { if (item) return; });
    function helper() { return; }
    state(0);`,
  "switch with an early return": `
    switch (x) {
      case 1:
        return null;
      default:
        work();
    }
    state(0); // bad`,
  "switch with breaks only": `
    switch (x) {
      case 1:
        work();
        break;
      case 2:
        break;
    }
    state(0);`,
  "loop with break and continue": `
    for (const item of items) {
      if (item) continue;
      break;
    }
    while (x) { if (y) break; }
    state(0);`,
  "loop with a return": `
    for (const item of items) {
      if (item) return null;
    }
    state(0); // bad`,
  "endless loop left only by return": `
    for (;;) {
      if (x) return null;
      if (y) break;
    }
    state(0); // bad`,
  "labelled block left early": `
    done: {
      if (x) break done;
      state(0); // bad
    }
    state(1);`,
  "labelled block without an exit around the hook": `
    done: {
      state(0);
      if (x) break done;
      work();
    }`,
  "labelled break from a loop": `
    outer: {
      for (const item of items) if (item) break outer;
      state(0); // bad
    }`,
  "uncaught throw": `
    if (!x) throw new Error("missing");
    if (!y) fail();
    state(0);`,
  "never returning call before the hook": `
    fail();
    state(0);`,
  "unreachable code": `
    return null;
    state(0);`,
  "unreachable after branches that all return": `
    if (x) return 1;
    else return 2;
    state(0);`,
  "return in a try block": `
    try {
      if (x) return null;
    } finally {
      work();
    }
    state(0); // bad`,
  "hook in finally": `
    try {
      work();
    } finally {
      state(0);
    }`,
  "hook in finally after an early return": `
    if (x) return null;
    try {
      work();
    } finally {
      state(0); // bad
    }`,
  "finally that returns": `
    try {
      work();
    } finally {
      if (x) return null;
    }
    state(0); // bad`,
  "hook first in a try block": `
    try {
      state(0);
      work();
    } catch {}`,
  "hook in try without a catch": `
    try {
      work();
      state(0);
    } finally {
      work();
    }`,
  "throw caught before the hook": `
    try {
      if (x) throw new Error("skip");
      state(0); // bad
    } catch {}`,
  "call that may throw into a catch": `
    try {
      work();
      state(0); // bad
    } catch {}`,
  "destructuring that may throw into a catch": `
    try {
      const { id } = x;
      state(id); // bad
    } catch {}`,
  "destructured hook first in a try block": `
    try {
      const [value] = state(0);
    } catch {}`,
  "a throw in the hook's own arguments": `
    try {
      const [d] = state(JSON.parse(x)); // bad
    } catch {}`,
  "a call in the hook's arguments": `
    try {
      state(load()); // bad
    } catch {}`,
  "a property read in the hook's arguments": `
    try {
      state(x.a.b); // bad
    } catch {}`,
  "a throw in the arguments of a nested hook": `
    try {
      foo(state(load()), 1); // bad
    } catch {}`,
  "a spread in the hook's arguments": `
    try {
      state(...x); // bad
    } catch {}`,
  "iterating before the hook": `
    try {
      for (const item of x) {}
      state(0); // bad
    } catch {}`,
  "destructuring assignment before the hook": `
    try {
      let a; ({ a } = x);
      state(a); // bad
    } catch {}`,
  "an in test before the hook": `
    try {
      const has = y in x;
      state(has); // bad
    } catch {}`,
  "a function argument is not run first": `
    try {
      derive(() => x.a.b);
    } catch {}`,
  "literal arguments": `
    try {
      state({ a: [1, x], b: () => load() });
    } catch {}`,
  "catch that rethrows": `
    try {
      work();
      state(0);
    } catch (error) {
      throw error;
    }`,
  "catch that never returns": `
    try {
      work();
      state(0);
    } catch (error) {
      rethrow(error);
    }`,
  "catch that returns": `
    try {
      work();
    } catch {
      return null;
    }
    state(0); // bad`,
  "hook in catch": `
    try {
      work();
    } catch {
      state(0); // bad
    }`,
  "right side of a logical assignment": `
    let a: any = x, b: any = x, c: any = x;
    a ??= state(0); // bad
    b ||= state(0); // bad
    c &&= foo(state(0)); // bad
    x[state(0)()] ??= 1;
    x[0] += state(0)();`,
  "every hook": `
    if (x) return null;
    state(0); // bad
    derive(() => 1); // bad
    selector(() => 1); // bad
    resource(() => 1, []); // bad
    task(() => {}); // bad
    timer(10, () => {}); // bad
    stream(x, {}); // bad
    on(window, "resize", () => {}); // bad
    onRouteChange(() => {}); // bad
    action(x); // bad
    createQuery(x); // bad
    createMutation(x); // bad`,
};

const names = Object.keys(cases);
const sources = names.map((name) => `${prelude}export function Component() {${cases[name]}\n}\n`);
let root: string;
let found: Awaited<ReturnType<typeof runAnalysis>>["diagnostics"];

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-hook-order-"));
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "fixture" }));
  await Promise.all(
    sources.map((source, index) => fs.writeFile(path.join(root, `case-${index}.tsx`), source)),
  );
  found = (await runAnalysis({ cwd: root })).diagnostics;
});

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test.each(names)("stable-render-call: %s", (name) => {
  const index = names.indexOf(name);
  const expected = sources[index]
    .split("\n")
    .flatMap((line, at) => (line.includes("// bad") ? [at + 1] : []));
  const lines = found
    .filter((entry) => entry.ruleId === "askr/stable-render-call")
    .filter((entry) => entry.file === `case-${index}.tsx`)
    .map((entry) => entry.line)
    .sort((left, right) => left - right);
  expect(lines).toEqual(expected);
});

test("a query helper outside a component may return early", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "askr-hook-order-"));
  try {
    await fs.writeFile(path.join(directory, "package.json"), JSON.stringify({ name: "fixture" }));
    await fs.writeFile(
      path.join(directory, "load.ts"),
      `${prelude}export function load() { if (!x) return null; return createQuery(x); }\n`,
    );
    const { diagnostics } = await runAnalysis({ cwd: directory });
    expect(diagnostics.filter((entry) => entry.ruleId === "askr/stable-render-call")).toEqual([]);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
