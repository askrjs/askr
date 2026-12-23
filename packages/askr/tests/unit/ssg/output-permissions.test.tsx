import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRouteRegistry, route } from '../../../src/router/route';
import { createStaticGen } from '../../../src/ssg';

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, chown: vi.fn(original.chown) };
});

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

test('keeps the group and setgid bit of an existing output directory', async ({
  skip,
}) => {
  const { gid } = await fs.stat(root);
  const group = process.getgroups?.().find((other) => other !== gid);
  if (group === undefined) return skip();
  const outputDir = path.join(root, 'site');
  await fs.mkdir(outputDir);
  await fs.chown(outputDir, -1, group);
  await fs.chmod(outputDir, 0o2775);

  await generate(outputDir);

  expect((await fs.stat(outputDir)).gid).toBe(group);
  expect(await mode(outputDir)).toBe(0o2775);
  expect((await fs.stat(path.join(outputDir, 'index.html'))).gid).toBe(group);
});

test('drops setgid rather than give it to another group', async ({ skip }) => {
  const { gid } = await fs.stat(root);
  const group = process.getgroups?.().find((other) => other !== gid);
  if (group === undefined) return skip();
  const outputDir = path.join(root, 'site');
  await fs.mkdir(outputDir);
  await fs.chown(outputDir, -1, group);
  await fs.chmod(outputDir, 0o2775);
  const denied = Object.assign(new Error('denied'), { code: 'EPERM' });
  vi.mocked(fs.chown).mockRejectedValue(denied);

  await expect(generate(outputDir)).resolves.toMatchObject({ successful: 1 });

  expect(await mode(outputDir)).toBe(0o775);
});
