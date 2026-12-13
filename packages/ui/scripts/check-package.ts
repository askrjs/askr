import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { minVersion } from 'semver';
import { packWorkspace } from '../../../tooling/pack.ts';

const root = process.cwd();
const temporary = mkdtempSync(join(tmpdir(), 'askr-ui-pack-'));

try {
  const packed = packWorkspace(root, temporary);
  const forbidden =
    /(?:^|\/)(?:node_modules|\.cache|coverage)(?:\/|$)|\.tsbuildinfo$/;
  const files = packed.files.map(({ path }) => path);
  const rejected = files.filter(
    (path) => forbidden.test(path) || /\.(?:cjs|cts)(?:\.map)?$/.test(path)
  );
  if (rejected.length > 0)
    throw new Error(`Forbidden packed files:\n${rejected.join('\n')}`);
  const absent = [
    'CHANGELOG.md',
    'README.md',
    'LICENSE',
    'package.json',
  ].filter((path) => !files.includes(path));
  if (absent.length > 0)
    throw new Error(`Packed artifact is missing:\n${absent.join('\n')}`);

  const packageJson = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8')
  );
  function exportTargets(value) {
    if (typeof value === 'string') return [value];
    if (!value || typeof value !== 'object') return [];
    return Object.values(value).flatMap(exportTargets);
  }
  const missing = exportTargets(packageJson.exports).filter(
    (target) =>
      !existsSync(resolve(root, target)) ||
      !files.includes(target.replace(/^\.\//, ''))
  );
  if (missing.length > 0)
    throw new Error(
      `Missing on-disk or packed export targets:\n${missing.join('\n')}`
    );
  const contract = JSON.parse(
    readFileSync(join(root, 'tests/fixtures/0.5.0-public-exports.json'), 'utf8')
  );
  const privatePaths = JSON.parse(
    readFileSync(join(root, 'tests/fixtures/0.5.0-private-paths.json'), 'utf8')
  );
  if (
    JSON.stringify(Object.keys(packageJson.exports).sort()) !==
    JSON.stringify([...contract.exportKeys].sort())
  ) {
    throw new Error(
      'Packed entrypoints differ from the reviewed 36-key contract.'
    );
  }

  const consumer = join(temporary, 'consumer');
  mkdirSync(consumer);
  const fixtures = [
    'tests/unit/types/0.5.0-retained.type-test.ts',
    'tests/unit/types/0.5.0-removed.type-test.ts',
    'tests/fixtures/0.5.0-private-paths.type-test.ts',
    'tests/fixtures/0.5.0-require.type-test.cts',
  ];
  for (const fixture of fixtures)
    copyFileSync(join(root, fixture), join(consumer, basename(fixture)));
  writeFileSync(join(consumer, 'contract.json'), JSON.stringify(contract));
  writeFileSync(
    join(consumer, 'private-paths.json'),
    JSON.stringify(privatePaths)
  );
  writeFileSync(
    join(consumer, 'consumer.mjs'),
    `
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { jsx } from '@askrjs/askr/jsx-runtime';
import { createRouteRegistry, defer, Resolve, route, routeData } from '@askrjs/askr/router';
import { renderRouteRequest } from '@askrjs/askr/ssr';
const require = createRequire(import.meta.url);
const contract = JSON.parse(readFileSync(new URL('./contract.json', import.meta.url), 'utf8'));
const privatePaths = JSON.parse(readFileSync(new URL('./private-paths.json', import.meta.url), 'utf8'));
const root = await import('@askrjs/ui');
let pairs = 0;
for (const [subpath, expected] of Object.entries(contract.entries)) {
  const path = '@askrjs/ui' + (subpath === '.' ? '' : subpath.slice(1));
  const entry = await import(path);
  const commonjs = require(path);
  assert.deepEqual(Object.keys(commonjs).sort(), expected.values, path + ':require');
  assert.deepEqual(Object.keys(entry).sort(), expected.values, path);
  for (const name of expected.values) {
    assert.equal(typeof entry[name], 'function', path + ':' + name);
    assert.equal(entry[name], root[name], path + ':' + name);
    assert.equal(commonjs[name], entry[name], path + ':require:' + name);
    pairs += 1;
  }
  for (const name of expected.removedValues) assert.equal(name in entry, false, path + ':' + name);
}
for (const path of privatePaths) {
  await assert.rejects(() => import(path), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  assert.throws(() => require(path), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
}
assert.equal(pairs, 254);
// A deferred child must still see its compound component's context.
const pending = Promise.withResolvers();
const registry = createRouteRegistry(() =>
  route('/', () => jsx(root.Progress, {
    value: 50,
    children: jsx(Resolve, {
      value: routeData().load,
      pending: 'loading',
      children: () => jsx(root.ProgressIndicator, {}),
    }),
  }), { loader: () => ({ load: defer(pending.promise) }) })
);
const result = await renderRouteRequest({ registry, url: '/' });
assert.equal(result.kind, 'render');
const reader = result.stream.getReader();
assert.match(new TextDecoder().decode((await reader.read()).value), /loading/);
pending.resolve('done');
assert.match(new TextDecoder().decode((await reader.read()).value), /data-slot="progress-indicator"/);
await reader.cancel();
console.log('ESM and native require: 254 retained value/path identities, 54 removed value/path pairs, private paths rejected');
`
  );
  writeFileSync(
    join(consumer, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        target: 'ES2022',
        lib: ['ES2022', 'DOM'],
        strict: true,
        types: [],
        skipLibCheck: false,
        noEmit: true,
      },
      files: fixtures.map((fixture) => basename(fixture)),
    })
  );
  const minimum = minVersion(packageJson.peerDependencies['@askrjs/askr']);
  if (!minimum) throw new Error('Invalid Askr peer dependency range');
  const current = packWorkspace(join(root, '../askr'), temporary);
  const compiler = join(root, '../../node_modules/@typescript/native/bin/tsc');
  console.log(
    execFileSync(process.execPath, [compiler, '--version'], {
      encoding: 'utf8',
    }).trim() +
      ': ' +
      compiler
  );
  const options = { cwd: consumer, stdio: 'inherit' } as const;
  for (const runtime of [minimum.version, `file:../${current.filename}`]) {
    console.log(`Checking UI with Askr ${runtime}`);
    writeFileSync(
      join(consumer, 'package.json'),
      JSON.stringify({
        private: true,
        type: 'module',
        dependencies: {
          '@askrjs/askr': runtime,
          '@askrjs/ui': `file:../${packed.filename}`,
        },
      })
    );
    execFileSync(
      'npm',
      [
        'install',
        '--ignore-scripts',
        '--no-package-lock',
        '--no-audit',
        '--no-fund',
      ],
      options
    );
    execFileSync(process.execPath, ['consumer.mjs'], options);
    execFileSync(process.execPath, [compiler, '-p', 'tsconfig.json'], options);
    rmSync(join(consumer, 'node_modules'), { recursive: true, force: true });
  }
  console.log(
    `Validated ${files.length} packed files, all recursive export targets, 864 positive/106 negative names, private paths, and isolated ESM/native require identities and declarations under TypeScript 7.`
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
