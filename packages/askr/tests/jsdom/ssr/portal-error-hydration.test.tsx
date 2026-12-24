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
import { configureRenderDiagnostics } from '../../../src';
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
  let restoreDiagnostics: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    _resetDefaultPortal();
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    // A busy machine renders slowly, which is not what these tests look for.
    restoreDiagnostics = configureRenderDiagnostics({
      slowRenderWarnings: false,
    });
  });

  afterEach(() => {
    cleanup();
    restoreDiagnostics();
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

  /** The page without comments and hydration data. */
  const shown = () => {
    const copy = container.cloneNode(true) as Element;
    for (const script of copy.querySelectorAll('script')) script.remove();
    const comments = document.createTreeWalker(copy, NodeFilter.SHOW_COMMENT);
    const found: ChildNode[] = [];
    while (comments.nextNode()) found.push(comments.currentNode as ChildNode);
    for (const comment of found) comment.remove();
    return copy.innerHTML;
  };

  async function hydrate(App: () => unknown, verifyMarkup = true) {
    const registry = routeRegistryFromTable([
      { path: '/', handler: App as never },
    ]);
    await hydrateSPA({
      root: container,
      registry,
      hydrate: { verifyMarkup },
    });
    flushScheduler();
  }

  const render = (App: () => unknown) =>
    renderToString({
      url: '/',
      registry: routeRegistryFromTable([{ path: '/', handler: App as never }]),
    });

  describe.each<Host>(['automatic', 'before', 'after', 'named'])(
    'with the %s host',
    (host) => {
      it('should keep the server fallback and reset', async () => {
        let failing = true;
        const { App, reset } = app(host, () => failing);
        container.innerHTML = render(App);
        expect(shown()).toBe('<main><em>failed</em></main>');

        await hydrate(App);

        expect(shown()).toBe('<main><em>failed</em></main>');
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

        // Verification would rightly report that the server saw no failure.
        await hydrate(App, false);

        expect(shown()).toBe('<main><em>failed</em></main>');
        failing = false;
        reset();
        flushScheduler();
        expect(container.querySelector('b')?.textContent).toBe('content');
      });
    }
  );

  it('should leave the content around a longer server fallback', async () => {
    let failing = true;
    function Content() {
      if (failing) throw failure;
      return <b>content</b>;
    }
    const App = () => (
      <main>
        <header>top</header>
        <ErrorBoundary
          fallback={
            [
              <p key="1">one</p>,
              <p key="2">two</p>,
              <p key="3">three</p>,
            ] as never
          }
        >
          <Portal>
            <Content />
          </Portal>
        </ErrorBoundary>
        <p>after</p>
        <footer>end</footer>
      </main>
    );
    container.innerHTML = render(App);
    const header = container.querySelector('header');

    await hydrate(App);

    expect(shown()).toBe(
      '<main><header>top</header><p>one</p><p>two</p><p>three</p><p>after</p><footer>end</footer></main>'
    );
    expect(container.querySelector('header')).toBe(header);
    expect(warn).not.toHaveBeenCalled();
  });

  it('should keep another writer and a boundary inside the content', async () => {
    const Outer = definePortal();
    const Inner = definePortal();
    function Fail(): never {
      throw failure;
    }
    const Middle = () => (
      <>
        <Inner.render>
          <Fail />
        </Inner.render>
        <Inner />
      </>
    );
    const App = () => (
      <main>
        <ErrorBoundary fallback={<em>nested</em>}>
          <Outer.render>
            <Middle />
          </Outer.render>
        </ErrorBoundary>
        <Portal>
          <ErrorBoundary fallback={<em>inside</em>}>
            <Fail />
          </ErrorBoundary>
        </Portal>
        <Portal>
          <b>kept</b>
        </Portal>
        <Outer />
        <DefaultPortal />
      </main>
    );
    container.innerHTML = render(App);

    await hydrate(App);

    expect(shown()).toBe(
      '<main><em>nested</em><em>inside</em><b>kept</b></main>'
    );
    expect(warn).not.toHaveBeenCalled();
  });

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
    await expect(hydrate(App, false)).rejects.toBe(failure);
  });
});
