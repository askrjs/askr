import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const repositoryRoot = resolve(import.meta.dirname, '..');
const optionalPeers = ['@askrjs/auth', '@askrjs/schema'];
const manifest = JSON.parse(
  readFileSync(join(repositoryRoot, 'package.json'), 'utf8')
);
const peerRanges = manifest.peerDependencies ?? {};
// Windows runners expose TEMP through a DOS short path. Use the same canonical
// path for npm, TypeScript, and Vite's jsdom module resolver.
const consumerRoot = realpathSync.native(
  mkdtempSync(join(tmpdir(), 'askr-consumer-'))
);
const npmCli = process.env.npm_execpath;
if (!npmCli)
  throw new Error('Run this fixture through npm run test:installed.');

function runNpm(args, options) {
  // Invoke npm's JS entrypoint with Node on every OS; .cmd requires a shell
  // on Windows and would turn consumer paths into shell input.
  return execFileSync(process.execPath, [npmCli, ...args], options);
}

function packCandidate() {
  const packResult = JSON.parse(
    runNpm(
      [
        'pack',
        '--ignore-scripts',
        '--json',
        '--pack-destination',
        consumerRoot,
      ],
      { cwd: repositoryRoot, encoding: 'utf8' }
    )
  );
  const packEntries = Array.isArray(packResult)
    ? packResult
    : packResult && typeof packResult === 'object'
      ? Object.values(packResult)
      : [];
  const filename = packEntries[0]?.filename;
  if (typeof filename !== 'string') {
    throw new Error('npm pack did not report a tarball filename');
  }
  return join(consumerRoot, filename);
}

try {
  const tarball = process.argv[2] ? resolve(process.argv[2]) : packCandidate();
  writeFileSync(
    join(consumerRoot, 'package.json'),
    JSON.stringify({
      name: 'askr-consumer',
      private: true,
      type: 'module',
      tsd: {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          jsx: 'react-jsx',
          jsxImportSource: '@askrjs/askr',
        },
      },
    })
  );
  const install = (packages) =>
    runNpm(
      ['install', '--no-package-lock', '--no-audit', '--no-fund', ...packages],
      { cwd: consumerRoot, stdio: 'pipe' }
    );
  // Install Askr without its optional type-only peers first: an app that never
  // uses route auth or schema-backed search/actions must install, typecheck,
  // and run without @askrjs/auth or @askrjs/schema.
  install([
    tarball,
    // This consumer retains the Vitest 4 cohort; the producer uses Vite+ 1.0.
    'vite-plus@0.3.3',
    'jsdom@29.1.1',
    'tsd@0.33.0',
    ...['@testing-library/dom', '@testing-library/user-event'].map(
      (name) => `${name}@${manifest.devDependencies[name]}`
    ),
  ]);
  // TypeScript and Node search every ancestor node_modules, so a peer
  // installed above the consumer would silently mask a missing one.
  for (const peer of optionalPeers) {
    for (let dir = consumerRoot; ; dir = dirname(dir)) {
      if (existsSync(join(dir, 'node_modules', peer))) {
        throw new Error(
          `${peer} is resolvable from ${dir}; the consumer must not see optional peers.`
        );
      }
      if (dirname(dir) === dir) break;
    }
  }
  cpSync(
    join(repositoryRoot, 'tests/consumer-contracts'),
    join(consumerRoot, 'contracts'),
    {
      recursive: true,
    }
  );
  writeFileSync(
    join(consumerRoot, 'index.tsx'),
    [
      'import { Fragment, state } from "@askrjs/askr";',
      'import { jsx, jsxs } from "@askrjs/askr/jsx-runtime";',
      'import { createRouteRegistry, route } from "@askrjs/askr/router";',
      'import { renderToString } from "@askrjs/askr/ssr";',
      'import { createStaticGen } from "@askrjs/askr/ssg";',
      'import { defineAction } from "@askrjs/askr/actions";',
      'import { defineWebMcpTool, webMcpTool } from "@askrjs/askr/webmcp";',
      'const [count] = state(1);',
      'const view = <><span>{count()}</span></>;',
      'const spread = { title: "spread props" };',
      'const keyed = <span {...spread} key="after-spread">keyed</span>;',
      'route("/", () => view);',
      'void [Fragment, jsx, jsxs, view, keyed, createRouteRegistry, renderToString, createStaticGen, defineAction, defineWebMcpTool, webMcpTool];',
    ].join('\n')
  );
  // Without the peers, their own types degrade to `any`, but Askr's types
  // must stay exact: search values, params, and non-schema route search.
  writeFileSync(
    join(consumerRoot, 'no-peers.ts'),
    [
      'import { route, to } from "@askrjs/askr/router";',
      'const user = route("/users/{id}", () => null);',
      'to(user, { id: "1" }, { tab: "profile", page: 2 });',
      '// @ts-expect-error nested objects are not search values',
      'to(user, { id: "1" }, { nested: { deep: new Date() } });',
      '// @ts-expect-error params must match the path',
      'to(user, { slug: "1" });',
    ].join('\n')
  );
  writeFileSync(
    join(consumerRoot, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        lib: ['ES2022', 'DOM'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        jsx: 'react-jsx',
        jsxImportSource: '@askrjs/askr',
        strict: true,
        noEmit: true,
      },
      include: [
        'index.tsx',
        'no-peers.ts',
        'contracts/**/*.ts',
        'contracts/**/*.tsx',
      ],
    })
  );
  const compilers = [
    'node_modules/typescript/bin/tsc6',
    'node_modules/@typescript/native/bin/tsc',
  ].map((entry) => resolve(repositoryRoot, '../..', entry));
  writeFileSync(
    join(consumerRoot, 'tsconfig-accessible-node-next.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        lib: ['ES2022', 'DOM'],
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        jsxImportSource: '@askrjs/askr',
        strict: true,
        skipLibCheck: false,
        noEmit: true,
        types: [],
      },
      files: ['contracts/accessible-testing.tsx'],
    })
  );
  for (const compiler of compilers) {
    console.log(
      execFileSync(process.execPath, [compiler, '--version'], {
        encoding: 'utf8',
      }).trim()
    );
    for (const jsx of ['react-jsx', 'react-jsxdev']) {
      console.log(`Typechecking packed consumer with ${jsx}`);
      execFileSync(
        process.execPath,
        [compiler, '-p', join(consumerRoot, 'tsconfig.json'), '--jsx', jsx],
        {
          cwd: consumerRoot,
          stdio: 'inherit',
        }
      );
      console.log(`Typechecking accessible recipe with NodeNext and ${jsx}`);
      execFileSync(
        process.execPath,
        [
          compiler,
          '-p',
          join(consumerRoot, 'tsconfig-accessible-node-next.json'),
          '--jsx',
          jsx,
        ],
        { cwd: consumerRoot, stdio: 'inherit' }
      );
    }
  }
  writeFileSync(
    join(consumerRoot, 'vite.config.ts'),
    [
      'import { defineConfig } from "vite-plus";',
      'export default defineConfig({',
      '  oxc: { jsx: { runtime: "automatic", importSource: "@askrjs/askr" } },',
      '  test: { environment: "jsdom" },',
      '});',
    ].join('\n')
  );
  // The installed config must also load in native Node, outside the test runner.
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const { default: config } = await import(${JSON.stringify(pathToFileURL(join(consumerRoot, 'vite.config.ts')).href)}); if (config.test?.environment !== 'jsdom') throw new Error('Installed Vite+ config did not load'); await import('@askrjs/askr/webmcp');`,
    ],
    { cwd: consumerRoot, stdio: 'inherit' }
  );
  writeFileSync(
    join(consumerRoot, 'harness.test.tsx'),
    [
      'import { expect, test } from "vite-plus/test";',
      'import { state } from "@askrjs/askr";',
      'import { dispatch, render } from "@askrjs/askr/testing";',
      'import { route } from "@askrjs/askr/router";',
      'import { renderToString } from "@askrjs/askr/ssr";',
      'test("should load router and SSR entries without optional peers", () => {',
      '  expect([typeof route, typeof renderToString]).toEqual(["function", "function"]);',
      '});',
      'test("should render a packed consumer component", () => {',
      '  const view = render(() => {',
      '    const count = state(0);',
      '    return <button onClick={() => count.set(count() + 1)}>{count()}</button>;',
      '  });',
      '  const button = view.root.querySelector("button")!;',
      '  dispatch(button, "click");',
      '  view.flush();',
      '  expect(button.textContent).toBe("1");',
      '  view.cleanup();',
      '  expect(document.body.contains(view.root)).toBe(false);',
      '});',
      'test("should render JSX with a key after a spread through the classic factory", () => {',
      '  const props = { title: "spread props" };',
      '  const markup = renderToString(() => <span {...props} key="after-spread">keyed</span>);',
      `  expect(markup).toContain('title="spread props"');`,
      '  expect(markup).toContain(">keyed</span>");',
      '});',
    ].join('\n')
  );
  runNpm(['exec', '--', 'vp', 'test', 'run', '-c', 'vite.config.ts'], {
    cwd: consumerRoot,
    stdio: 'inherit',
  });
  // The declaration tests exercise route auth and schema-backed APIs, so they
  // run after the consumer opts into the optional peers.
  install(optionalPeers.map((peer) => `${peer}@${peerRanges[peer]}`));
  cpSync(join(repositoryRoot, 'tests/types'), join(consumerRoot, 'types'), {
    recursive: true,
  });
  writeFileSync(
    join(consumerRoot, 'absence-tsconfig.json'),
    JSON.stringify({
      extends: './tsconfig.json',
      include: [
        'types/public-entrypoints.test-d.ts',
        'types/app-meta-schema.test-d.ts',
      ],
    })
  );
  for (const compiler of compilers) {
    execFileSync(
      process.execPath,
      [compiler, '-p', join(consumerRoot, 'absence-tsconfig.json')],
      { cwd: consumerRoot, stdio: 'inherit' }
    );
  }
  runNpm(
    [
      'exec',
      '--',
      'tsd',
      '--typings',
      'node_modules/@askrjs/askr/dist/index.d.ts',
      '--files',
      'types/**/*.test-d.ts',
      '--files',
      'types/**/*.test-d.tsx',
    ],
    { cwd: consumerRoot, stdio: 'pipe' }
  );
} finally {
  rmSync(consumerRoot, { recursive: true, force: true });
}
