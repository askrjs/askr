import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vite-plus/test";
import { runAnalysis } from "../src/analysis/runner";

async function findings(rule: string, files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "askr-lint-cases-"));
  try {
    for (const [name, text] of Object.entries({
      "package.json": JSON.stringify({ name: "fixture" }),
      ...files,
    })) {
      const file = join(root, name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text);
    }
    const report = await runAnalysis({ cwd: root });
    return report.diagnostics.filter(({ ruleId }) => ruleId === `askr/${rule}`);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

test.each([
  ["missing opt-in", 'affects: () => ["items"]', 1],
  ["method callback", 'affects() { return ["items"]; }', 1],
  ["explicit opt-in", 'affects: () => ["items"], afterSuccess: "invalidate"', 0],
  ["last-write opt-in", 'affects: () => ["items"], ...{afterSuccess: "invalidate"}', 0],
  ["opaque spread after callback", 'affects: () => ["items"], ...other', 0],
  ["opaque spread before callback could opt in", '...other, affects: () => ["items"]', 0],
  ["callback removed by a later value", 'affects: () => ["items"], ...{affects: undefined}', 0],
  ["dynamic computed property", 'affects: () => ["items"], [key]: "invalidate"', 0],
])("mutation invalidation handles %s", async (_name, options, count) => {
  const actual = await findings("mutation-invalidation", {
    "mutations.ts": `
      import { createMutation as mutation } from "@askrjs/askr/data";
      declare const other: object, key: string;
      mutation({action: async () => null, ${options}});
    `,
  });
  expect(actual).toHaveLength(count);
});

test.each([
  ["plain route loader", 'loader: () => fetch("/items")', 1],
  ["forwarded route signal", 'loader: ({signal}) => fetch("/items", {signal})', 0],
  ["ordinary loader method", 'loader(context) { return fetch("/items"); }', 1],
  [
    "aliased context",
    'loader(context) { const ctx = context; return fetch("/items", {signal: ctx.signal}); }',
    0,
  ],
  ["opaque override", 'loader: () => fetch("/items"), ...other', 0],
  [
    "known final function",
    'loader: () => fetch("/items"), ...{loader: ({signal}) => fetch("/items", {signal})}',
    0,
  ],
  ["uninvoked callback", 'loader: () => { const later = () => fetch("/items"); return null; }', 0],
])("route loader cancellation handles %s", async (_name, options, count) => {
  const actual = await findings("route-loader-cancellation", {
    "routes.ts": `
      import * as Router from "@askrjs/askr/router";
      declare const other: object;
      Router.createRouteRegistry(() => Router.route("/items", () => null, {${options}}));
    `,
  });
  expect(actual).toHaveLength(count);
});

test.each([
  ["callback does not use its signal", '() => fetch("/items")', 1],
  [
    "second argument supplies the signal",
    '(_value, {signal: abort}) => fetch("/items", {signal: abort})',
    0,
  ],
  ["options could include the signal", '(_value, context) => fetch("/items", opaque(context))', 0],
  ["unrelated local fetch", '() => { const fetch = businessQuery; return fetch("/items"); }', 0],
  [
    "composed cancellation",
    '(_value, {signal}) => fetch("/items", {signal: AbortSignal.any([signal, external])})',
    0,
  ],
])("watch cancellation handles %s", async (_name, callback, count) => {
  const actual = await findings("watch-cancellation", {
    "watch.ts": `
      import { watch as observe } from "@askrjs/askr/resources";
      declare const external: AbortSignal;
      declare function opaque(value: unknown): RequestInit;
      declare function businessQuery(key: string): void;
      observe(() => 1, ${callback});
    `,
  });
  expect(actual).toHaveLength(count);
});

test("a shadowing watch call is outside the plugin's contract", async () => {
  expect(
    await findings("watch-cancellation", {
      "watch.ts": `
      import { watch } from "@askrjs/askr/resources";
      function local(watch: (cb: () => unknown) => void) { watch(() => fetch("/items")); }
      void watch;
    `,
    }),
  ).toEqual([]);
});

test.each([
  [
    "data-contract",
    `
    import { createQuery, createMutation } from "@askrjs/askr/data";
    const base = {key: "items", fetch: async () => ({})};
    createQuery({...base});
    createQuery({key: "items", async fetch() { return {}; }});
    createQuery({key: "", fetch: null, ...{key: "fixed", fetch: async () => ({})}});
    createMutation({async action() { return {}; }});
  `,
  ],
  [
    "action-contract",
    `
    import { defineAction, ActionForm } from "@askrjs/askr/actions";
    const options = {id: "save", input: schema};
    const action = defineAction(options);
    const attrs = {action};
    export const form = <ActionForm {...attrs} />;
  `,
  ],
  [
    "boot-registry",
    `
    import { createSPA } from "@askrjs/askr/boot";
    declare const config: {registry: any};
    void createSPA(config);
    void createSPA({...config});
  `,
  ],
  [
    "invalidation-contract",
    `
    import { invalidateOnInterval } from "@askrjs/askr/data";
    const options = {intervalMs: 1000};
    invalidateOnInterval("items", {...options});
    invalidateOnInterval("items", {intervalMs: -1, ...{intervalMs: 1000}});
  `,
  ],
  [
    "island-contract",
    `
    import { createIsland, createIslands } from "@askrjs/askr/boot";
    const config = {root: "#app", component: () => null};
    void createIsland({...config});
    const assigned = {islands: [config]};
    void createIslands({...assigned});
  `,
  ],
  [
    "for-contract",
    `
    import { For } from "@askrjs/askr/control";
    const props = {each: [1], byIndex: true as const};
    export const list = <For {...props}>{item => item}</For>;
  `,
  ],
  [
    "control-contract",
    `
    import { Show } from "@askrjs/askr/control";
    export const content = <Show {...{when: true}}>Visible</Show>;
  `,
  ],
  [
    "stable-key",
    `
    import { For } from "@askrjs/askr/control";
    const props = {by: (value: number) => value};
    export const list = <For each={[1]} by={(_, index) => index} {...props}>{item => item}</For>;
  `,
  ],
  [
    "action-promise",
    `
    import { action } from "@askrjs/askr/actions";
    const operation = action(descriptor);
    function submitOther(operation: {submit: () => void}) { operation.submit(); }
    void operation;
  `,
  ],
  [
    "stable-dependencies",
    `
    import { resource } from "@askrjs/askr/resources";
    export function Page() {
      const tuple = [1] as const;
      resource(() => 1, tuple);
      resource(() => "/items", async (source, {signal}) => fetch(source, {signal}));
      return null;
    }
  `,
  ],
  [
    "stream-contract",
    `
    import { stream } from "@askrjs/askr/resources";
    export function Page() {
      stream(() => 1, async function* (source) { yield source; });
      stream(() => { if (someFlag) return connect(); else return anotherConnection(); });
      return null;
    }
  `,
  ],
])("%s accepts valid alternate forms", async (rule, code) => {
  expect(await findings(rule, { "src/main.tsx": code })).toEqual([]);
});

test.each([
  [
    "route-loader-cancellation",
    `
    import { route } from "@askrjs/askr/router";
    route("/x", () => null, { loader: ({signal}) => fetch(new Request("/items", {signal})) });
  `,
  ],
  [
    "watch-cancellation",
    `
    import { watch } from "@askrjs/askr/resources";
    declare const request: Request;
    watch(() => 1, () => fetch(request));
  `,
  ],
  [
    "resource-cancellation",
    `
    import { resource } from "@askrjs/askr/resources";
    import { getData } from "external-sdk";
    export function View() {
      resource(getData, [1]);
      resource(() => 1, getData);
      return null;
    }
  `,
  ],
  [
    "state-access",
    `
    import { state } from "@askrjs/askr";
    import { For, Show } from "@askrjs/askr/control";
    import { subscribe } from "external-sdk";
    declare function accept(getter: () => string): void;
    declare function weakKey(key: object): void;
    export function View() {
      const [value] = state("initial");
      const handles: { read: () => string } = { read: value };
      const alias = preferred ? value : handles.read;
      accept(value);
      subscribe(value);
      weakKey(value);
      return <Show when={value}><For each={value} byIndex>{item => item}</For><span>{alias()}</span></Show>;
    }
  `,
  ],
  [
    "stable-render-call",
    `
    import { state } from "@askrjs/askr";
    export function View() {
      if (state(0)()) return <div />;
      return null;
    }
  `,
  ],
  [
    "stable-control-boundary",
    `
    import { defineScope } from "@askrjs/askr";
    export function View() {
      return defineScope() ? <div /> : null;
    }
  `,
  ],
  [
    "render-scope-required",
    `
    import { defineScope, readScope } from "@askrjs/askr";
    import { resource } from "@askrjs/askr/resources";
    const scope = defineScope();
    export function View() {
      resource(() => 1, () => readScope(scope));
      const setTimeout = (callback: () => void) => callback();
      setTimeout(() => { void readScope(scope); });
      return <div />;
    }
  `,
  ],
  [
    "render-allocation",
    `
    class Map {}
    export function View() { const x = new Map(); return <div>{x}</div>; }
    export function StableCache() { return new Set(); }
  `,
  ],
  [
    "query-key-contract",
    `
    import { createQuery } from "@askrjs/askr/data";
    const cache = { now: () => "stable" };
    createQuery({key: cache.now(), fetch: async () => ({})});
    createQuery({key: () => { console.log(Date.now()); return "stable"; }, fetch: async () => ({})});
  `,
  ],
  [
    "no-effect-data-loading",
    `
    import { state } from "@askrjs/askr";
    import { task } from "@askrjs/askr/resources";
    export function View() {
      const [ready, setReady] = state(false);
      task(() => { console.log("fetch("); setReady(true); });
      task(() => { void fetch("/metrics"); setReady(true); });
      task(() => { const later = () => fetch("/items"); setReady(true); });
      return <div>{ready()}</div>;
    }
  `,
  ],
  [
    "testing-contract",
    `
    import { dispatch, flush as settle } from "@askrjs/askr/testing";
    function fixture() {
      dispatch(document.body, "click");
      settle();
      expect(true).toBe(true);
    }
    function another(dispatch: () => void) {
      dispatch();
      expect(true).toBe(true);
    }
    function callbacks() {
      const later = () => dispatch(document.body, "click");
      expect(typeof later).toBe("function");
    }
  `,
  ],
  [
    "link-contract",
    `
    import { Link } from "@askrjs/askr/router";
    export const link = <Link href="/docs" to={undefined} />;
  `,
  ],
  [
    "invalidation-contract",
    `
    import { invalidate, invalidateOnInterval } from "@askrjs/askr/data";
    invalidate("");
    invalidateOnInterval("", {intervalMs: 1000});
  `,
  ],
  [
    "no-hardcoded-theme-token",
    `
    export const docs = "Use the token \`--ak-color-text\` in the theme.";
    export const fragment = "/docs#abc";
    export const prefix = "--ak-";
  `,
  ],
])("%s skips legal code in the audit fixtures", async (rule, code) => {
  expect(await findings(rule, { "src/main.tsx": code })).toEqual([]);
});

test("theme fixtures can set and restore CSS properties without exempting other token uses", async () => {
  const override = 'document.documentElement.style.setProperty("--ak-space-md", "13px");';
  const actual = await findings("no-hardcoded-theme-token", {
    "tests/browser/spacing.spec.ts": `
      await page.evaluate(() => {
        ${override}
        document.documentElement.style.removeProperty("--ak-space-md");
      });
    `,
    "src/spacing.test.ts": override,
    "src/spacing.ts": override,
    "tests/value.ts": 'element.style.setProperty("color", "var(--ak-color-text)");',
    "tests/unrelated.ts": 'settings.setProperty("--ak-space-md", "13px");',
  });
  expect(actual.map(({ file }) => file).sort()).toEqual([
    "src/spacing.ts",
    "tests/unrelated.ts",
    "tests/value.ts",
  ]);
});

test("SSR accepts guarded and client-owned accesses while reporting an unguarded branch", async () => {
  const actual = await findings("ssr-browser-global", {
    "entry-server.tsx": `
      import { task } from "@askrjs/askr/resources";
      export function safe() {
        task(() => { console.log(window.location.href); });
        if (typeof window === "undefined") return;
        return window.location.href;
      }
      export const later = typeof window !== "undefined" && window.location.href;
      export const wrong = typeof window === "undefined" ? window.location.href : "";
    `,
    "ssg-runtime.ts": "await page.evaluate(() => window.location.href);",
    "tests/entry-server.test.ts":
      'import {renderToString} from "@askrjs/askr/ssr"; document.title;',
  });
  expect(actual).toHaveLength(1);
  expect(actual[0]).toMatchObject({ file: "entry-server.tsx", line: 9 });
});

test("framework config ignores library packaging and independently configured examples", async () => {
  const actual = await findings("framework-config", {
    "package.json": '{"name":"fixture","dependencies":{"@askrjs/askr":"^0.5.0"}}',
    "tsconfig.json": '{"compilerOptions":{"jsx":"react-jsx","jsxImportSource":"@askrjs/askr"}}',
    "src/shared.tsx": "export const Shared = <div />;",
    "vite.config.ts": 'export default {pack: {entry: "src/shared.tsx"}};',
    "examples/vite.config.ts": "export default {plugins: []};",
    "examples/tsconfig.json": '{"compilerOptions":{"jsx":"react-jsx","jsxImportSource":"react"}}',
    "examples/react.tsx": "export const App = <main />;",
  });
  expect(actual).toEqual([]);
});

test("an async helper that builds JSX can be awaited outside component rendering", async () => {
  const actual = await findings("no-async-component", {
    "src/page.tsx": `
      async function BuildMarkup() { return <div />; }
      const markup = await BuildMarkup();
      async function AsyncComponent() { return <main />; }
      export function Page() { return <>{markup}<AsyncComponent /></>; }
    `,
  });
  expect(actual).toEqual([
    expect.objectContaining({ message: expect.stringContaining("AsyncComponent") }),
  ]);
});

test("a client module may import SSR helpers without becoming a server entry", async () => {
  expect(
    await findings("ssr-browser-global", {
      "client.tsx": `
      import {renderToString} from "@askrjs/askr/ssr";
      const button = document.createElement("button");
      export const rendered = renderToString(() => <main>{document.title}</main>);
      button.innerHTML = rendered;
    `,
    }),
  ).toEqual([expect.objectContaining({ file: "client.tsx", line: 4 })]);
});

const renderScopeImports = `import { getSignal } from "@askrjs/askr";`;

test.each([
  ["global fetch", 'fetch("/a").then(() => getSignal());'],
  ["chained continuations", 'fetch("/a").then((r) => r).catch(() => getSignal());'],
  ["async declaration", "async function load() {} load().finally(() => getSignal());"],
  ["async arrow", "const load = async () => 1; load().then(() => getSignal());"],
  ["stored promise", 'const request = fetch("/a"); request.then(() => getSignal());'],
  ["constructed promise", "new Promise((done) => done(1)).then(() => getSignal());"],
  ["dynamic import", 'import("./other").then(() => getSignal());'],
  ["annotated parameter", "(p: Promise<number>) => p.then(() => getSignal());"],
  [
    "declared return type",
    "declare function load(): Promise<number>; load().then(() => getSignal());",
  ],
])("render scope reports a continuation of %s", async (_name, body) => {
  const actual = await findings("render-scope-required", {
    "src/page.ts": `${renderScopeImports}\nexport function Page() { ${body} }`,
  });
  expect(actual).toHaveLength(1);
});

test("render scope follows an imported async function", async () => {
  const actual = await findings("render-scope-required", {
    "src/load.ts": "export async function load() {}",
    "src/page.ts": `${renderScopeImports}
      import { load } from "./load";
      export function Page() { load().then(() => getSignal()); }`,
  });
  expect(actual).toHaveLength(1);
});

test.each([
  ["unknown thenable", "declare const chain: any; chain.load().then(() => getSignal());"],
  ["local fetch", "const fetch = (url: string) => builder; fetch('/a').then(() => getSignal());"],
  [
    "reassignable binding",
    "let load = async () => {}; load = other; load().then(() => getSignal());",
  ],
  ["async generator", "async function* load() {} load().then(() => getSignal());"],
  [
    "local Promise type",
    "type Promise<T> = Builder<T>; (p: Promise<number>) => p.then(() => getSignal());",
  ],
  ["synchronous function", "const load = () => builder; load().then(() => getSignal());"],
])("render scope accepts a then callback on a %s", async (_name, body) => {
  const actual = await findings("render-scope-required", {
    "src/page.ts": `${renderScopeImports}\nexport function Page() { ${body} }`,
  });
  expect(actual).toEqual([]);
});

test.each([
  ["anchor href", 'export const a = <a href="#add">Add</a>;'],
  ["conditional href", 'export const a = (on: boolean) => <a href={on ? "#add" : "#feed"} />;'],
  ["link destination", 'export const a = <Link to="#feed">Feed</Link>;'],
  ["SVG reference", 'export const a = <svg><use xlinkHref="#bad" /></svg>;'],
  ["href property", 'export const items = [{ href: "#add" }, { to: "#feed", params: {} }];'],
  ["hash comparison", 'export const a = () => location.hash === "#add";'],
  ["hash assignment", 'export const a = () => { location.hash = "#add"; };'],
  ["switch on the hash", 'export const a = () => { switch (location.hash) { case "#add": } };'],
  ["selector", 'export const a = () => document.querySelector("#add");'],
  ["navigation", 'export const a = () => navigate("#feed");'],
  ["history entry", 'export const a = () => history.replaceState(null, "", "#feed");'],
  ["named hash constant", 'export const addHash = "#add";'],
])("theme tokens accept a URL fragment used as %s", async (_name, source) => {
  const actual = await findings("no-hardcoded-theme-token", { "src/page.tsx": source });
  expect(actual).toEqual([]);
});

test.each([
  ["paint attribute", 'export const a = <path fill="#add" />;'],
  ["style value", 'export const a = <div style={{ color: "#fff" }} />;'],
  ["gradient end", 'export const gradient = { from: "#fff", to: "#000" };'],
  ["gradient props", 'export const a = <Gradient from="#fff" to="#000" />;'],
  ["animation target", 'export const a = <animate to="#000" />;'],
  [
    "condition beside a link",
    'export const a = (c: string) => <a href={c === "#fff" ? "/a" : "/b"} />;',
  ],
])("theme tokens still report a color in a %s", async (_name, source) => {
  const actual = await findings("no-hardcoded-theme-token", { "src/page.tsx": source });
  expect(actual.length).toBeGreaterThan(0);
});

const askrManifest = JSON.stringify({ name: "app", dependencies: { "@askrjs/askr": "*" } });
const solution = JSON.stringify({ files: [], references: [{ path: "./tsconfig.app.json" }] });
const appConfig = (jsxImportSource: string) =>
  JSON.stringify({ compilerOptions: { jsx: "react-jsx", jsxImportSource }, include: ["src"] });

test.each([
  ["a referenced config", { "tsconfig.app.json": appConfig("@askrjs/askr") }],
  [
    "a config extended by the reference",
    {
      "tsconfig.base.json": appConfig("@askrjs/askr"),
      "tsconfig.app.json": JSON.stringify({ extends: "./tsconfig.base.json", include: ["src"] }),
    },
  ],
  [
    "a nested solution",
    {
      "tsconfig.app.json": JSON.stringify({
        files: [],
        references: [{ path: "./tsconfig.web.json" }],
      }),
      "tsconfig.web.json": appConfig("@askrjs/askr"),
    },
  ],
])("framework config accepts a solution tsconfig with %s", async (_name, files) => {
  const actual = await findings("framework-config", {
    "package.json": askrManifest,
    "tsconfig.json": solution,
    "src/page.tsx": "export const Page = () => <div />;",
    ...files,
  });
  expect(actual).toEqual([]);
});

test("framework config reports a referenced config with another JSX source", async () => {
  const actual = await findings("framework-config", {
    "package.json": askrManifest,
    "tsconfig.json": solution,
    "tsconfig.app.json": appConfig("react"),
    "src/page.tsx": "export const Page = () => <div />;",
  });
  expect(actual).toHaveLength(1);
  expect(actual[0]?.message).toContain("tsconfig.app.json");
  expect(actual[0]).not.toHaveProperty("fix");
});

test.each([
  ["shared by several requests", "", "fetch('/a', init); fetch('/b', init);", 1],
  ["changed after creation", "", "init.signal = signal; fetch('/a', init);", 0],
  ["exported by name", "export { init as options };", "fetch('/a', init);", 0],
  ["passed to other code", "", "configure(init); fetch('/a', init);", 0],
])("data cancellation handles a request init %s", async (_name, after, body, count) => {
  const actual = await findings("data-cancellation", {
    "src/queries.ts": `
      import { createQuery } from "@askrjs/askr/data";
      declare function configure(value: object): void;
      const init = { method: "GET" };
      createQuery({ key: () => ["a"], fetch: async ({ signal }) => { ${body} } });
      createQuery({ key: () => ["b"], fetch: async () => fetch('/c', init) });
      ${after}
    `,
  });
  expect(actual.length >= 1 ? 1 : 0).toBe(count);
});

const promiseSources = [
  ["Promise.resolve", "Promise.resolve(1).then"],
  ["fetch", 'fetch("/a").then'],
  ["a chain", 'fetch("/a").then((r) => r).catch'],
  ["an async declaration", "load().finally"],
  ["an async arrow", "later().then"],
  ["a stored promise", "request.then"],
  ["a constructed promise", "new Promise((done) => done(1)).then"],
  ["a dynamic import", 'import("./other").then'],
  ["an annotated value", "annotated.then"],
  ["a declared return type", "declared().then"],
] as const;

const promisePage = (body: string) => `
  import { createIsland, getSignal, readScope, state } from "@askrjs/askr";
  import { route } from "@askrjs/askr/router";
  import { For } from "@askrjs/askr/control";
  declare const annotated: Promise<number>, root: Element, Scope: any;
  declare function declared(): Promise<number>;
  async function load() {}
  const later = async () => 1;
  const request = fetch("/a");
  export function run() { ${body} }
`;

test.each(promiseSources)(
  "render scope stops at a component defined after %s",
  async (_name, then) => {
    const actual = await findings("render-scope-required", {
      "src/page.tsx": promisePage(`
        ${then}(() => {
          createIsland({ root, component: () => { const count = state(0); return <p />; } });
        });
        ${then}(() => { function Page() { const open = state(false); return <p />; } });
        ${then}(() => { const App = () => { readScope(Scope); return null; }; return App; });
        ${then}(() => { createIsland({ root, component() { state(0); return null; } }); });
        ${then}(() => {
          const view = () => { state(0); return null; };
          createIsland({ root, component: view });
        });
        ${then}(() => { route("/a", () => { getSignal(); return null; }); });
        ${then}(() => <For each={[]} by={(item) => item}>{() => { state(0); return null; }}</For>);
      `),
    });
    expect(actual).toEqual([]);
  },
);

test.each(promiseSources)(
  "render scope still reports calls run by a continuation of %s",
  async (_name, then) => {
    const actual = await findings("render-scope-required", {
      "src/page.tsx": promisePage(`
        ${then}(() => { [1].forEach(() => state(0)); });
        ${then}(() => { function setup() { state(0); } setup(); });
      `),
    });
    expect(actual).toHaveLength(2);
  },
);

test.each([
  ["a lone end", 'export const a = { to: "#fff" };'],
  ["gradient stops", 'export const a = { via: "#abc", to: "#def" };'],
  ["a spread theme", 'declare const theme: object; export const a = { ...theme, to: "#fed" };'],
  ["a default constant", 'export const defaultHash = "#ff0000";'],
  ["a colour hash comparison", 'export const a = (colorHash: string) => colorHash === "#abc";'],
  ["a colour hash constant", 'export const colorHash = "#abc";'],
  ["a six-digit named hash", 'export const addHash = "#ff0000";'],
  ["an anchor colour", 'export const anchorColor = "#abc";'],
])("theme tokens report a colour in %s", async (_name, source) => {
  const actual = await findings("no-hardcoded-theme-token", { "src/page.ts": source });
  expect(actual).toHaveLength(source.includes("via:") ? 2 : 1);
});

test.each([
  ["a six-digit hash constant", 'export const hash = "#facade";'],
  ["an id constant", 'export const id = "#decade";'],
  ["a current hash", 'export const a = (currentHash: string) => currentHash === "#add";'],
  ["a navigate argument", 'export const a = () => navigate({ to: "#add" });'],
  ["a link object", 'export const a = <Link to={{ to: "#add" }} />;'],
  ["a navigation target", 'export const a = { to: "#add", replace: true };'],
])("theme tokens accept a fragment in %s", async (_name, source) => {
  const actual = await findings("no-hardcoded-theme-token", { "src/page.tsx": source });
  expect(actual).toEqual([]);
});

test.each([
  ["a missing reference", {}],
  [
    "a file no reference includes",
    {
      "tsconfig.app.json": appConfig("@askrjs/askr"),
      "other/page.tsx": "export const Other = () => <div />;",
    },
  ],
])("framework config still reports a solution tsconfig with %s", async (_name, files) => {
  const actual = await findings("framework-config", {
    "package.json": askrManifest,
    "tsconfig.json": solution,
    "src/page.tsx": "export const Page = () => <div />;",
    ...files,
  });
  expect(actual).toHaveLength(1);
  expect(actual[0]).not.toHaveProperty("fix");
});

test.each([
  "href",
  "addHref",
  "url",
  "shareURL",
  "link",
  "NAV_LINK",
  "anchor",
  "topAnchor",
  "fragment",
  "scrollTarget",
  "selector",
  "rowSelector",
  "id",
  "panelId",
  "hash",
])("theme tokens accept a fragment held by %s", async (name) => {
  const actual = await findings("no-hardcoded-theme-token", {
    "src/page.ts": `export const ${name} = "#add";\nexport let other = { ${name}: "" }; { let ${name}; ${name} = "#facade"; }`,
  });
  expect(actual).toEqual([]);
});

test.each([
  "linkColor",
  "colorId",
  "backgroundUrl",
  "borderTarget",
  "fillSelector",
  "strokeId",
  "shadowAnchor",
  "gradientLink",
  "valid",
  "blink",
])("theme tokens report a colour held by %s", async (name) => {
  const actual = await findings("no-hardcoded-theme-token", {
    "src/page.ts": `export const ${name} = "#add";`,
  });
  expect(actual).toHaveLength(1);
});

const boundaryPage = (body: string) => `
  import { batch, createSPA, readScope, state } from "@askrjs/askr";
  import { route } from "@askrjs/askr/router";
  import { For } from "@askrjs/askr/control";
  declare const S: any, items: any[], run: any, el: any, Button: any;
  export function Page() { return ${body}; }
`;

test.each([
  ["a batched callback", "batch(() => readScope(S))"],
  ["a function iterated by name", "{ const read = () => readScope(S); items.forEach(read); }"],
  ["a recursive timer", "{ function retry() { readScope(S); setTimeout(retry, 1); } retry(); }"],
  ["a listener by name", '{ const read = () => readScope(S); el.addEventListener("x", read); }'],
  ["a returned function", "{ const read = () => readScope(S); read(); return read; }"],
  ["an unknown call", "run(() => readScope(S))"],
  [
    "a function that only builds markup",
    "{ const read = () => { readScope(S); el.x = <p />; }; read(); }",
  ],
  ["an inline iteration", "items.map(() => readScope(S))"],
])("render scope reports %s inside a handler", async (_name, body) => {
  const actual = await findings("render-scope-required", {
    "src/page.tsx": boundaryPage(`<button onClick={() => ${body}} />`),
  });
  expect(actual).toHaveLength(1);
});

test("render scope reports a handler given by name to an element", async () => {
  const actual = await findings("render-scope-required", {
    "src/page.tsx": boundaryPage(
      `<button onClick={() => { const read = () => readScope(S); return <a onClick={read} />; }} />`,
    ),
  });
  expect(actual).toHaveLength(1);
});

test.each([
  ["a batched callback", "batch(() => { state(0); })"],
  ["a factory result", "{ const make = () => () => state(0); run(make()); }"],
  ["a callback of an unknown call", "run(() => { const c = state(0); return () => c(); })"],
])("render scope reports %s inside a continuation", async (_name, body) => {
  const actual = await findings("render-scope-required", {
    "src/page.tsx": boundaryPage(`fetch("/a").then(() => ${body})`),
  });
  expect(actual).toHaveLength(1);
});

test.each([
  [
    "a JSX-returning function",
    "{ const view = () => { state(0); return items.length ? <p /> : null; }; run(view); }",
  ],
  ["a component property", "run({ component: () => state(0) })"],
  ["a component method", "run({ component() { return state(0); } })"],
  ["a component by name", "{ const view = () => state(0); run({ component: view }); }"],
  ["a component shorthand", "{ const component = () => state(0); run({ component }); }"],
  ["a route handler by name", '{ const view = () => state(0); route("/a", view); }'],
  ["a registered config function", "createSPA(() => state(0))"],
  ["a JSX value", "<Button render={() => state(0)} />"],
  [
    "a render callback by name",
    "{ const row = () => state(0); return <For each={items}>{row}</For>; }",
  ],
])("render scope stops at %s", async (_name, body) => {
  const actual = await findings("render-scope-required", {
    "src/page.tsx": boundaryPage(`fetch("/a").then(() => ${body})`),
  });
  expect(actual).toEqual([]);
});

test("render scope stops at a layout component", async () => {
  const actual = await findings("render-scope-required", {
    "src/page.ts": `
      import { state } from "@askrjs/askr";
      import { layout } from "@askrjs/askr/foundations/structures";
      export const load = () =>
        fetch("/a").then(() => layout(({ children }: any) => [state(0), children]));
    `,
  });
  expect(actual).toEqual([]);
});

test.each([
  ["lazy", 'lazy(() => { readScope(S); return import("./b"); })'],
  ["group", "group({}, () => { readScope(S); })"],
  ["createRouteRegistry", "createRouteRegistry(() => { readScope(S); })"],
])("render scope reports the callback of %s inside a handler", async (_name, call) => {
  const actual = await findings("render-scope-required", {
    "src/page.tsx": `
      import { readScope } from "@askrjs/askr";
      import { createRouteRegistry, group, lazy } from "@askrjs/askr/router";
      declare const S: any;
      export const Page = () => <button onClick={() => ${call}} />;
    `,
  });
  expect(actual).toHaveLength(1);
});

test("render scope stops at pages and routes registered inside a group", async () => {
  const actual = await findings("render-scope-required", {
    "src/routes.ts": `
      import { state } from "@askrjs/askr";
      import { group, page, route } from "@askrjs/askr/router";
      const view = () => state(0);
      export const load = () =>
        fetch("/a").then(() =>
          group({}, () => {
            page("/", () => state(0));
            route("/a", view);
          }),
        );
    `,
  });
  expect(actual).toEqual([]);
});
