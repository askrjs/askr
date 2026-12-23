import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRouteRegistry, route } from '../../../src/router/route';
import { createStaticGen } from '../../../src/ssg';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'askr-ssg-permissions-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const mode = async (directory: string) =>
  (await fs.stat(directory)).mode & 0o7777;

const generate = (outputDir: string) =>
  createStaticGen({
    registry: createRouteRegistry(() => {
      route('/', () => <main>Home</main>);
    }),
    outputDir,
  }).generate();

test('creates a new output directory with the default permissions', async () => {
  const reference = path.join(root, 'reference');
  await fs.mkdir(reference);

  await generate(path.join(root, 'site'));

  expect(await mode(path.join(root, 'site'))).toBe(await mode(reference));
});

// Windows has no modes: chmod and stat leave these equal.
test.each([0o755, 0o775, 0o750, 0o700])(
  'keeps the permissions of an existing output directory (%i)',
  async (permissions) => {
    const outputDir = path.join(root, 'site');
    await fs.mkdir(outputDir);
    await fs.chmod(outputDir, permissions);
    const before = await mode(outputDir);

    await generate(outputDir);
    expect(await mode(outputDir)).toBe(before);
    await generate(outputDir);
    expect(await mode(outputDir)).toBe(before);
  }
);
