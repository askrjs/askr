import { describe, it, expect, beforeEach, afterEach } from 'vite-plus/test';
import { state } from '../../../src';
import { jsx as typedJsx, type JSXElement } from '../../../src/jsx-runtime';
import { createIsland } from '../../../test-utils/render/create-island';
import {
  captureSSRSnapshot,
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

const jsx = typedJsx as unknown as (
  type: unknown,
  props: Record<string, unknown> | null
) => JSXElement;

const spellings = [
  'on',
  'On',
  'ON',
  'oN',
  'OnClick',
  'ONMOUSEOVER',
  'oNerror',
  'One',
  'Once',
  'one',
  'once',
  'online',
  'Online',
];

const names = (element: Element) =>
  Array.from(element.attributes, (attribute) => attribute.name).sort();

describe('props whose name begins with "on"', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
  });

  afterEach(() => {
    cleanup();
  });

  for (const tag of ['div', 'x-widget']) {
    it(`should render no such attribute on <${tag}>, on the server or the client`, async () => {
      let calls = 0;
      for (const value of ['x', true, () => (calls++, 'x')]) {
        const props: Record<string, unknown> = { 'data-on': 'kept' };
        for (const name of spellings) props[name] = value;
        const Component = () => jsx(tag, props);

        const server = document.createElement('div');
        server.innerHTML = await captureSSRSnapshot(Component);
        expect(names(server.querySelector(tag)!)).toEqual(['data-on']);

        const root = document.createElement('div');
        container.appendChild(root);
        createIsland({ root, component: Component });
        flushScheduler();
        expect(names(root.querySelector(tag)!)).toEqual(['data-on']);
      }
      expect(calls).toBe(0);
    });
  }

  it('should add no such attribute on update', () => {
    let set!: (props: Record<string, unknown>) => void;
    const Component = () => {
      const props = state<Record<string, unknown>>({});
      set = (next) => props.set(next);
      return jsx('div', props());
    };
    createIsland({ root: container, component: Component });
    flushScheduler();
    for (const value of ['x', 'y', () => 'z', undefined]) {
      set(Object.fromEntries(spellings.map((name) => [name, value])));
      flushScheduler();
      expect(names(container.querySelector('div')!)).toEqual([]);
    }
  });
});
