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
  ['draggable', false],
  ['draggable', 1],
  ['spellcheck', true],
  ['spellcheck', false],
  ['translate', true],
  ['translate', false],
  ['popover', false],
  ['popover', true],
  ['autocorrect', false],
  ['contentEditable', 1],
  ['hidden', 0],
  ['inert', 0],
  ['autofocus', 1],
  ['autocapitalize', false],
  ['title', false],
  ['lang', false],
  ['dir', false],
  ['nonce', true],
  ['slot', false],
  ['id', false],
  ['tabIndex', 0],
] as Array<[string, boolean | number]>)(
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

test('should assign a global attribute name that the element defines itself', () => {
  const seen: unknown[] = [];
  customElements.define(
    'x-own-translate',
    class extends HTMLElement {
      set translate(value: boolean) {
        seen.push(value);
      }
    }
  );
  const { container, cleanup } = createTestContainer();
  cleanups.push(() => {
    cleanupApp(container);
    cleanup();
  });
  createIsland({
    root: container,
    component: () => <x-own-translate {...({ translate: false } as object)} />,
  });
  flushScheduler();

  expect(seen).toEqual([false]);
});
