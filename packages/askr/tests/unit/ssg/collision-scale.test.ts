import { expect, it } from 'vite-plus/test';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { validateOutputPathCollisions } from '../../../src/ssg/route-utils';
import { validateAssetOutputCollisions } from '../../../src/ssg/output-publication';

const filePaths = Array.from(
  { length: 20_000 },
  (_, index) => `posts/post-${index}/index.html`
);

const descriptors = filePaths.map((filePath) => {
  const route = { path: `/${path.posix.dirname(filePath)}` };
  return {
    route: { ...route, handler: () => null },
    path: route.path,
    filePath,
    routeId: `${route.path}::${filePath}`,
    invalidationKeys: [],
  };
});

// The limits leave ample room for a busy machine: comparing every pair takes
// minutes at this size.
it('should check 20,000 routes for collisions quickly', () => {
  expect(() => validateOutputPathCollisions(descriptors)).not.toThrow();
}, 10_000);

it('should check many assets against 20,000 files quickly', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'askr-ssg-assets-'));
  try {
    await Promise.all(
      Array.from({ length: 1_000 }, (_, index) =>
        fs.writeFile(path.join(root, `asset-${index}.txt`), '')
      )
    );

    await expect(
      validateAssetOutputCollisions(
        [{ from: root, to: 'posts' }],
        path.join(root, 'site'),
        filePaths
      )
    ).resolves.toBeUndefined();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}, 10_000);
