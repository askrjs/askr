import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { ErrorBoundary } from '@askrjs/askr/components';
import { state } from '../../../src';
import {
  definePortal,
  _resetDefaultPortal,
} from '../../../src/foundations/structures/portal';
import { hydrateSPA } from '../../../src/boot';
import type { JSXElement } from '../../../src/common/jsx';
import { logger } from '../../../src/common/logger';
import { renderToStringSync } from '../../../src/ssr';
import { routeRegistryFromTable } from '../../router-test-utils';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

describe('nested portals after server rendering', () => {
  beforeEach(() => {
    _resetDefaultPortal();
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  /** The markup without the comment the server left at the end of the root. */
  const shown = (container: Element) =>
    container.innerHTML.replace('<!--askr-nested-portals-->', '');

  async function hydrate(depth: number, boundary: boolean) {
    const portals = Array.from({ length: depth }, () =>
      definePortal<JSXElement>()
    );
    let set!: (value: number) => void;
    function Subject() {
      const value = state(0);
      set = value.set;
      if (value() === 1) throw new Error('boom');
      return <b>{value()}</b>;
    }
    let node: JSXElement = <Subject />;
    for (let index = depth - 1; index >= 0; index--) {
      const Target = portals[index]!;
      const inner = node;
      const Writer = () => (
        <>
          <Target.render>{inner}</Target.render>
          <Target />
        </>
      );
      node = <Writer />;
    }
    const tree = node;
    const App = () => (
      <main>
        {boundary ? (
          <ErrorBoundary fallback={<em>failed</em>}>{tree}</ErrorBoundary>
        ) : (
          tree
        )}
      </main>
    );
    const { container, cleanup } = createTestContainer();
    container.innerHTML = renderToStringSync(App);
    // Each host's content stands in a range of its own, and a comment tells
    // hydration that content wrote some of it.
    expect(
      container.innerHTML.replace(/<!--askr-range-(start|end)-->/g, '')
    ).toBe(
      `<main><b>0</b></main>${depth > 1 ? '<!--askr-nested-portals-->' : ''}`
    );
    const content = container.querySelector('b');
    await hydrateSPA({
      root: container,
      registry: routeRegistryFromTable([{ path: '/', handler: App }]),
    });
    flushScheduler();
    expect(container.querySelector('b')).toBe(content);
    return { container, cleanup, set: (value: number) => set(value) };
  }

  it.each([1, 2, 3])(
    'should recover from a failed update (depth %i)',
    async (depth) => {
      const app = await hydrate(depth, false);
      app.set(1);
      expect(() => flushScheduler()).toThrow('boom');
      expect(shown(app.container)).toBe('<main><b>0</b></main>');
      app.set(2);
      flushScheduler();
      expect(shown(app.container)).toBe('<main><b>2</b></main>');
      app.cleanup();
    }
  );

  it.each([1, 2, 3])(
    'should give a failed update to the writer boundary (depth %i)',
    async (depth) => {
      const app = await hydrate(depth, true);
      app.set(1);
      flushScheduler();
      expect(shown(app.container)).toBe('<main><em>failed</em></main>');
      app.cleanup();
    }
  );
});
