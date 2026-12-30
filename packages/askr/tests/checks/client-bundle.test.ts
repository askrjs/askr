import { brotliCompressSync } from 'node:zlib';
import { resolve } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { build } from 'vite-plus';

const packageRoot = resolve(import.meta.dirname, '../..');

async function bundle(entry: 'boot' | 'client') {
  const input = 'client-island-probe';
  const result = await build({
    configFile: false,
    root: packageRoot,
    logLevel: 'silent',
    build: { minify: true, write: false, rollupOptions: { input } },
    plugins: [
      {
        name: 'client-island-probe',
        resolveId(id) {
          if (id === input) return resolve(packageRoot, 'tests', input + '.js');
        },
        load(id) {
          if (
            !id.endsWith('/' + input + '.js') &&
            !id.endsWith('\\' + input + '.js')
          )
            return;
          return `
          import { state } from '@askrjs/askr';
          import { jsx } from '@askrjs/askr/jsx-runtime';
          import { createIsland } from '@askrjs/askr/${entry}';
          createIsland({ root: 'island', component() {
            const count = state(0);
            return jsx('button', { onClick: () => count.set(count() + 1), children: count });
          }});
        `;
        },
      },
    ],
  });
  if ('on' in result) throw new Error('Expected a single build');
  const chunks = (Array.isArray(result) ? result : [result]).flatMap(
    (item) => item.output
  );
  return chunks.reduce(
    (size, item) =>
      size + (item.type === 'chunk' ? brotliCompressSync(item.code).length : 0),
    0
  );
}

test('should ship less client code when mounting without hydration', async () => {
  const [boot, client] = await Promise.all([bundle('boot'), bundle('client')]);
  expect(client).toBeGreaterThan(0);
  expect(client).toBeLessThanOrEqual(boot * 0.9);
});
