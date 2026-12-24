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

  it('should keep the content when an error outside discards the catch', () => {
    let host!: Cell<boolean>;
    let label!: Cell<string>;
    const Writer = () => {
      label = state('content');
      return (
        <Portal>
          <b>{label()}</b>
        </Portal>
      );
    };
    function Bomb(): never {
      throw new Error('boom');
    }
    mount(() => {
      host = state(false);
      return (
        <div>
          <ErrorBoundary fallback={<u>failed</u>}>
            {host() ? <DefaultPortal /> : null}
            {host() ? <Bomb /> : null}
          </ErrorBoundary>
          {host() ? <Bomb /> : null}
          <Writer />
        </div>
      );
    });

    expect(() => change(() => host.set(true))).toThrow('boom');
    expect(container.textContent).toBe('content');

    change(() => label.set('next'));
    expect(container.textContent).toBe('next');
    change(() => host.set(false));
    expect(container.textContent).toBe('next');
  });

  it('should show only the outer fallback when the inner one fails too', () => {
    let host!: Cell<boolean>;
    function Bomb(): never {
      throw new Error('boom');
    }
    mount(() => {
      host = state(false);
      return (
        <div>
          {host() ? (
            <ErrorBoundary fallback={<u>outer</u>}>
              <ErrorBoundary fallback={<Bomb />}>
                <DefaultPortal />
                <Bomb />
              </ErrorBoundary>
            </ErrorBoundary>
          ) : null}
          <Portal>
            <b>content</b>
          </Portal>
        </div>
      );
    });

    change(() => host.set(true));

    expect(container.textContent).toBe('outer');
  });

  it.each(['a component', 'a function child'])(
    'should report once for each write to a host that %s deep down places',
    (by) => {
      const Layer = definePortal();
      let host!: Cell<boolean>;
      let label!: Cell<string>;
      let renders = 0;
      function Failing(): never {
        throw new Error('boom');
      }
      const Writer = () => {
        label = state('a');
        return Layer.render({
          children: (
            <>
              {label()}
              {label() === 'good' ? <b>content</b> : <Failing />}
            </>
          ),
        });
      };
      const Placer = () => {
        renders++;
        host = state(false);
        return by === 'a component' ? (
          <div>{host() ? <Layer /> : null}</div>
        ) : (
          <div>{() => (host() ? <Layer /> : null)}</div>
        );
      };
      const Deep = (props: { levels: number }): unknown => {
        renders++;
        return props.levels ? <Deep levels={props.levels - 1} /> : <Placer />;
      };
      mount(() => (
        <main>
          <Deep levels={12} />
          <Writer />
        </main>
      ));
      const errors = (run: () => void): number => {
        try {
          change(run);
        } catch (error) {
          return (error as AggregateError).errors?.length ?? 1;
        }
        return 0;
      };
      expect(errors(() => host.set(true))).toBeGreaterThan(0);
      const before = renders;

      for (const next of ['b', 'c']) {
        const reported = errors(() => label.set(next));
        if (by === 'a component') expect(reported).toBeLessThanOrEqual(1);
      }
      // Only the component whose update failed runs again, not those above.
      expect(renders - before).toBeLessThanOrEqual(2);

      errors(() => label.set('good'));
      expect(container.textContent).toContain('content');
    }
  );

  it('should give one boundary both failures of writers into a nested portal', () => {
    const Outer = definePortal();
    const Inner = definePortal();
    let bad!: Cell<boolean>;
    function Failing() {
      if (bad()) throw new Error('boom');
      return <b>content</b>;
    }
    const Around = () => Outer.render({ children: <Inner /> });
    const Writer = () => Inner.render({ children: <Failing /> });
    // The outer host renders after the writers' content has had its turn.
    const Deep = (props: { levels: number }): unknown =>
      props.levels ? <Deep levels={props.levels - 1} /> : <Outer />;
    mount(() => {
      bad = state(false);
      return (
        <div>
          <Deep levels={8} />
          <ErrorBoundary fallback={<u>failed</u>}>
            <Around />
          </ErrorBoundary>
          <Writer />
          <Writer />
        </div>
      );
    });
    expect(container.textContent).toBe('contentcontent');

    change(() => bad.set(true));

    expect(container.textContent).toBe('failed');
  });
});
