/**
 * Portal content that fails while its host renders for the first time, and
 * writers into nested portals that fail together.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { state } from '../../../src/index';
import { ErrorBoundary } from '../../../src/components';
import { definePortal, DefaultPortal, Portal } from '../../../src/foundations';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { createIsland } from '../../../test-utils/render/create-island';

type Cell<T> = ReturnType<typeof state<T>>;

describe('portal content that fails as its host mounts', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function mount(view: () => unknown): void {
    createIsland({ root: container, component: () => view() as never });
    flushScheduler();
  }

  function change(run: () => void): void {
    run();
    flushScheduler();
  }

  function Content(props: { bad: boolean }) {
    if (props.bad) throw new Error('boom');
    return <b>content</b>;
  }

  it('should show only the fallback of a default host that failed to mount', () => {
    let bad!: Cell<boolean>;
    let host!: Cell<boolean>;
    let reset!: () => void;
    const Writer = () => (
      <Portal>
        <Content bad={bad()} />
      </Portal>
    );
    mount(() => {
      bad = state(false);
      host = state(false);
      return (
        <div>
          {host() ? (
            <ErrorBoundary
              fallback={(_error: unknown, again: () => void) => {
                reset = again;
                return <u>failed</u>;
              }}
            >
              <DefaultPortal />
            </ErrorBoundary>
          ) : null}
          <Writer />
        </div>
      );
    });

    expect(() => change(() => bad.set(true))).toThrow('boom');
    change(() => host.set(true));
    expect(container.textContent).toBe('failed');

    change(() => bad.set(false));
    expect(container.textContent).toBe('failed');

    change(() => reset());
    expect(container.textContent).toBe('content');

    change(() => host.set(false));
    expect(container.textContent).toBe('content');
  });

  it.each(['the component that places it', 'a child of that component'])(
    'should show a host that failed to mount in %s once its content works',
    (where) => {
      const Layer = definePortal();
      let bad!: Cell<boolean>;
      let host!: Cell<boolean>;
      const Writer = () => Layer.render({ children: <Content bad={bad()} /> });
      const Toggle = (props: { on: boolean }) => (props.on ? <Layer /> : null);
      mount(() => {
        bad = state(true);
        host = state(false);
        return (
          <div>
            {where === 'a child of that component' ? (
              <Toggle on={host()} />
            ) : host() ? (
              <Layer />
            ) : null}
            <Writer />
          </div>
        );
      });

      expect(() => change(() => host.set(true))).toThrow('boom');
      change(() => bad.set(false));

      expect(container.textContent).toBe('content');
    }
  );
});
