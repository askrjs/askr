/**
 * Hydration gives a failure in portal content to the boundary around the
 * writer, whether the server already rendered its fallback or only the browser
 * fails.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { ErrorBoundary } from '../../../src/components';
import {
  DefaultPortal,
  Portal,
  definePortal,
  _resetDefaultPortal,
} from '../../../src/foundations/structures/portal';
import { hydrateSPA } from '../../../src/boot';
import { logger } from '../../../src/common/logger';
import { renderToString } from '../../../src/ssr';
import { routeRegistryFromTable } from '../../router-test-utils';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

const failure = new Error('boom');

describe('hydrating a portal writer inside an ErrorBoundary', () => {
  let container: HTMLDivElement;
  let cleanup: () => void;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    _resetDefaultPortal();
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  type Host = 'automatic' | 'before' | 'after' | 'named';

  function app(host: Host, fails: () => boolean) {
    const Target = definePortal();
    let reset!: () => void;
    function Content() {
      if (fails()) throw failure;
      return <b>content</b>;
    }
    const App = () => (
      <main>
        {host === 'before' ? <DefaultPortal /> : null}
        <ErrorBoundary
          fallback={(_error, retry) => {
            reset = retry;
            return <em>failed</em>;
          }}
        >
          {host === 'named' ? (
            <Target.render>
              <Content />
            </Target.render>
          ) : (
            <Portal>
              <Content />
            </Portal>
          )}
          <i>sibling</i>
        </ErrorBoundary>
        {host === 'after' ? <DefaultPortal /> : null}
        {host === 'named' ? <Target /> : null}
      </main>
    );
    return { App, reset: () => reset() };
  }

  const shown = () =>
    container.innerHTML
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<script[\s\S]*?<\/script>/g, '');

  async function hydrate(App: () => unknown) {
    const registry = routeRegistryFromTable([
      { path: '/', handler: App as never },
    ]);
    await hydrateSPA({
      root: container,
      registry,
      hydrate: { verifyMarkup: true },
    });
    flushScheduler();
  }

  const render = (App: () => unknown) =>
    renderToString({
      url: '/',
      registry: routeRegistryFromTable([
        { path: '/', handler: App as never },
      ]),
    });

  describe.each<Host>(['automatic', 'before', 'after', 'named'])(
    'with the %s host',
    (host) => {
      it('should keep the server fallback and reset', async () => {
        let failing = true;
        const { App, reset } = app(host, () => failing);
        container.innerHTML = render(App);
        const fallback = container.querySelector('em');

        await hydrate(App);

        expect(shown()).toBe('<main><em>failed</em></main>');
        expect(container.querySelector('em')).toBe(fallback);
        expect(warn).not.toHaveBeenCalled();

        failing = false;
        reset();
        flushScheduler();
        expect(container.querySelector('em')).toBeNull();
        expect(container.querySelector('i')?.textContent).toBe('sibling');
        expect(container.querySelector('b')?.textContent).toBe('content');
      });

      it('should show the fallback when only the browser fails', async () => {
        let failing = false;
        const { App, reset } = app(host, () => failing);
        container.innerHTML = render(App);
        failing = true;

        await hydrate(App);

        expect(shown()).toBe('<main><em>failed</em></main>');
        failing = false;
        reset();
        flushScheduler();
        expect(container.querySelector('b')?.textContent).toBe('content');
      });
    }
  );

  it('should reject with the original error without a boundary', async () => {
    let failing = false;
    function Content() {
      if (failing) throw failure;
      return <b>content</b>;
    }
    const App = () => (
      <main>
        <Portal>
          <Content />
        </Portal>
      </main>
    );
    container.innerHTML = render(App);
    failing = true;
    await expect(hydrate(App)).rejects.toBe(failure);
  });
});
