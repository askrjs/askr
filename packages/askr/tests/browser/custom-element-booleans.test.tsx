import { afterEach, expect, test } from 'vite-plus/test';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';
import { renderToStringSync } from '@askrjs/askr/ssr';
import {
  createTestContainer,
  flushScheduler,
} from '../../test-utils/render/test-renderer';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const attributes = (root: ParentNode) =>
  Object.fromEntries(
    Array.from(root.querySelector('my-element')!.attributes, (a) => [
      a.name,
      a.value,
    ])
  );

test.each([
  ['hidden', true],
  ['hidden', false],
  ['inert', true],
  ['autofocus', true],
  ['active', true],
] as Array<[string, boolean]>)(
  'should render %s={%s} on a custom element the same on both sides',
  (name, value) => {
    const Component = () => <my-element {...{ [name]: value }} />;
    const server = document.createElement('div');
    server.innerHTML = renderToStringSync(Component);
    const { container, cleanup } = createTestContainer();
    cleanups.push(() => {
      cleanupApp(container);
      cleanup();
    });
    createIsland({ root: container, component: Component });
    flushScheduler();

    expect(attributes(server)).toEqual(attributes(container));
  }
);
