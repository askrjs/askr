import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { batch, derive, selector, state, type State } from '../../../src';
import { cleanupApp, createIsland } from '../../../src/boot';
import { logger } from '../../../src/common/logger';
import { selectorCandidateCount } from '../../../src/core/api/state';
import { ErrorBoundary } from '../../../src/components';
import { For } from '../../../src/control';
import { definePortal } from '../../../src/foundations/structures/portal';
import { watch } from '../../../src/resources';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

/** A render that throws before it reads a derived value that changed. */
describe('updates after a failed render', () => {
  let container: HTMLElement;
  let cleanup: () => void;
  let fail: boolean;
  let renders: number;
  let source: State<number>;
  let other: State<number>;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    fail = false;
    renders = 0;
  });
  afterEach(() => {
    cleanupApp(container);
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function mount(component: () => unknown): void {
    createIsland({ root: container, component: component as () => null });
    flushScheduler();
  }

  /** Change both states in one batch and return what the flush threw. */
  function failOnce(): unknown {
    fail = true;
    let thrown: unknown;
    try {
      batch(() => {
        source.set(1);
        other.set(1);
      });
    } catch (error) {
      thrown = error;
    }
    fail = false;
    return thrown;
  }

  function write(value: number): void {
    source.set(value);
    flushScheduler();
  }

  /** Reads `other`, may throw, then reads `value`. */
  function Reader({ value }: { value: () => number }) {
    other = state(0);
    other();
    renders++;
    if (fail) throw new Error('render failed');
    return <p>{value()}</p>;
  }

  it('should follow a derived value that the failed render did not read', () => {
    function App() {
      source = state(0);
      other = state(0);
      other();
      if (fail) throw new Error('render failed');
      const tens = derive(() => source() * 10);
      return <p>{tens()}</p>;
    }
    mount(App);

    expect(failOnce()).toEqual(new Error('render failed'));
    write(2);
    expect(container.textContent).toBe('20');
    write(3);
    expect(container.textContent).toBe('30');
  });

  it('should follow a chain of derived values', () => {
    function App() {
      source = state(0);
      const tens = derive(() => source() * 10);
      const more = derive(() => tens() + 1);
      return <Reader value={more} />;
    }
    mount(App);

    failOnce();
    write(2);
    expect(container.textContent).toBe('21');
  });

  it.each(['before', 'after'])(
    'should follow a derived value another component reads %s the failure',
    (order) => {
      function Other({ value }: { value: () => number }) {
        return <i>{value()}</i>;
      }
      function App() {
        source = state(0);
        const tens = derive(() => source() * 10);
        const reader = <Reader key="r" value={tens} />;
        const sibling = <Other key="o" value={tens} />;
        return (
          <div>
            {order === 'before' ? [sibling, reader] : [reader, sibling]}
          </div>
        );
      }
      mount(App);

      failOnce();
      expect(container.querySelector('i')!.textContent).toBe('10');
      write(2);
      expect(container.querySelector('p')!.textContent).toBe('20');
      write(3);
      expect(container.querySelector('p')!.textContent).toBe('30');
    }
  );

  it('should render a failing component once for each change', () => {
    function App() {
      source = state(0);
      const tens = derive(() => source() * 10);
      return <Reader value={tens} />;
    }
    mount(App);
    failOnce();
    fail = true;
    renders = 0;

    expect(() => write(2)).toThrow('render failed');
    expect(() => write(3)).toThrow('render failed');
    expect(renders).toBe(2);
  });

  it('should not report a failure again when a derived value settles unchanged', () => {
    function App() {
      source = state(0);
      const even = derive(() => source() % 2 === 0);
      return <Reader value={() => (even() ? 1 : 0)} />;
    }
    mount(App);
    fail = true;
    expect(() => {
      other.set(1);
      flushScheduler();
    }).toThrow('render failed');
    renders = 0;

    write(2);
    expect(renders).toBe(0);
  });

  it('should follow a derived value in a For row', () => {
    function App() {
      source = state(0);
      const tens = derive(() => source() * 10);
      return (
        <ul>
          <For each={[1]} by={(row) => row}>
            {() => (
              <li>
                <Reader value={tens} />
              </li>
            )}
          </For>
        </ul>
      );
    }
    mount(App);

    failOnce();
    write(2);
    expect(container.textContent).toBe('20');
  });

  it('should follow a derived value in a portal', () => {
    const Portal = definePortal();
    function App() {
      source = state(0);
      const tens = derive(() => source() * 10);
      return (
        <div>
          <Portal />
          <Portal.render>
            <Reader value={tens} />
          </Portal.render>
        </div>
      );
    }
    mount(App);

    failOnce();
    write(2);
    expect(container.textContent).toBe('20');
  });

  it('should follow a derived value from above an ErrorBoundary after reset', () => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    const onError = vi.fn();
    let reset!: () => void;
    function App() {
      source = state(0);
      const tens = derive(() => source() * 10);
      return (
        <div>
          <ErrorBoundary
            onError={onError}
            fallback={(_error: unknown, retry: () => void) => {
              reset = retry;
              return <b>failed</b>;
            }}
          >
            <Reader value={tens} />
          </ErrorBoundary>
          <i>{tens()}</i>
        </div>
      );
    }
    mount(App);

    failOnce();
    expect(container.querySelector('b')).not.toBeNull();
    write(2);
    expect(onError).toHaveBeenCalledTimes(1);
    reset();
    flushScheduler();
    expect(container.querySelector('p')!.textContent).toBe('20');
    write(3);
    expect(container.querySelector('p')!.textContent).toBe('30');
  });

  it('should follow a derived value after another derived value failed to read it', () => {
    function Shown({ value }: { value: () => number }) {
      return <p>{value()}</p>;
    }
    function App() {
      source = state(0);
      other = state(0);
      const tens = derive(() => source() * 10);
      const sum = derive(() => {
        other();
        if (fail) throw new Error('derive failed');
        return tens();
      });
      return <Shown value={sum} />;
    }
    mount(App);

    expect(failOnce()).toEqual(new Error('derive failed'));
    write(2);
    expect(container.textContent).toBe('20');
  });

  it('should follow a derived value after a child failed and the render was discarded', () => {
    function Child(): null {
      throw new Error('child failed');
    }
    function Parent({ value }: { value: () => number }) {
      other = state(0);
      return other() === 0 ? <p>{value()}</p> : <Child />;
    }
    function App() {
      source = state(0);
      const tens = derive(() => source() * 10);
      return <Parent value={tens} />;
    }
    mount(App);

    expect(failOnce()).toEqual(new Error('child failed'));
    // The parent's last good render read the derived value, so it retries.
    expect(() => write(2)).toThrow('child failed');
    other.set(0);
    flushScheduler();
    expect(container.textContent).toBe('20');
  });

  it('should follow a derived value in a function child', () => {
    function App() {
      source = state(0);
      other = state(0);
      const tens = derive(() => source() * 10);
      return (
        <p title="function child">
          {() => {
            other();
            if (fail) throw new Error('child failed');
            return tens();
          }}
        </p>
      );
    }
    mount(App);

    expect(failOnce()).toEqual(new Error('child failed'));
    write(2);
    expect(container.textContent).toBe('20');
  });

  it('should keep watching what watch() did not read when its source threw', async () => {
    const report = vi.fn();
    vi.stubGlobal('reportError', report);
    const seen: string[] = [];
    function App() {
      source = state(0);
      other = state(0);
      const tens = derive(() => source() * 10);
      watch(
        () => {
          const first = other();
          if (fail) throw new Error('source failed');
          return `${first}:${tens()}`;
        },
        (value) => {
          seen.push(value);
        }
      );
      return <p />;
    }
    mount(App);

    failOnce();
    write(2);
    await Promise.resolve();
    expect(seen).toEqual(['0:0', '1:20']);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('should not collect what each failed call of a watch() source read', async () => {
    vi.stubGlobal('reportError', vi.fn());
    const seen: number[] = [];
    let isSelected!: (value: number) => boolean;
    function App() {
      source = state(0);
      other = state(0);
      isSelected = selector(() => source());
      watch(
        () => {
          const value = source();
          isSelected(value);
          if (value > 0 && value < 100) throw new Error('source failed');
          return value + other();
        },
        (value) => {
          seen.push(value);
        }
      );
      return <p />;
    }
    mount(App);

    for (let value = 1; value < 100; value++) write(value);
    await Promise.resolve();
    // What the last complete call read, and what the last call read.
    expect(selectorCandidateCount(isSelected)).toBeLessThanOrEqual(2);

    write(100);
    await Promise.resolve();
    expect(selectorCandidateCount(isSelected)).toBe(1);
    other.set(1);
    await Promise.resolve();
    expect(seen).toEqual([0, 100, 101]);
  });
});
