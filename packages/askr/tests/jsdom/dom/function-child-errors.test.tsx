/**
 * A component that throws while it mounts or updates inside a function child
 * fails once, like one in a conditional of its parent's render.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { derive, state } from '../../../src/index';
import { Case, For, Match, Show } from '../../../src/control';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { createIsland } from '../../../test-utils/render/create-island';
import { allowFrameworkWarnings } from '../../setup-env';

type Cell<T> = ReturnType<typeof state<T>>;

describe('a component that throws inside a function child', () => {
  let container: HTMLElement;
  let cleanup: () => void;
  let open: Cell<boolean>;
  let tick: Cell<number>;
  /** Makes `Panel` throw. No component reads it through a signal. */
  let failing: boolean;
  let runs: number;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    allowFrameworkWarnings('Unused state variable');
    failing = true;
    runs = 0;
  });

  afterEach(() => cleanup());

  const Panel = (_props: { version?: number }) => {
    runs++;
    if (failing) throw new Error('boom');
    return <b>panel</b>;
  };

  function mount(view: () => unknown): void {
    createIsland({
      root: container,
      component: () => {
        open = state(false);
        tick = state(0);
        return <main>{view() as never}</main>;
      },
    });
    flushScheduler();
  }

  /** The errors that one change reports. */
  function failures(change: () => void): number {
    try {
      change();
      flushScheduler();
    } catch (error) {
      return error instanceof AggregateError ? error.errors.length : 1;
    }
    return 0;
  }

  const content = () => (open() ? <Panel /> : <i>closed</i>);
  const Child = () => <p>{content}</p>;

  const shapes: [string, () => unknown][] = [
    ['a function child', () => <div>{() => content()}</div>],
    ['a function child of a component', () => <Child />],
    [
      'a function child in Show',
      () => (
        <div>
          {() => (
            <Show when={open()} fallback={<i>closed</i>}>
              <Panel />
            </Show>
          )}
        </div>
      ),
    ],
    [
      'a function child in Case',
      () => (
        <div>
          {() => (
            <Case fallback={<i>closed</i>}>
              <Match when={open()}>
                <Panel />
              </Match>
            </Case>
          )}
        </div>
      ),
    ],
    [
      'a For row',
      () => (
        <For each={() => [1]} by={(item: number) => item}>
          {() => <p>{content}</p>}
        </For>
      ),
    ],
    ['nested function children', () => <div>{() => <p>{content}</p>}</div>],
  ];

  it.each(shapes)('should run once and report once in %s', (_name, view) => {
    mount(view);

    expect(failures(() => open.set(true))).toBe(1);
    expect(runs).toBe(1);
    expect(container.textContent).toBe('closed');

    failing = false;
    expect(failures(() => open.set(false))).toBe(0);
    expect(failures(() => open.set(true))).toBe(0);
    expect(container.textContent).toBe('panel');
  });

  it.each([
    [
      'a function child',
      () => <div>{() => <Panel version={tick()} />}</div>,
    ] as const,
    [
      'a function child that its parent replaced',
      () => {
        const version = tick();
        return <div>{() => <Panel version={version} />}</div>;
      },
    ] as const,
  ])(
    'should keep the page and run once when %s fails to update',
    (_name, view) => {
      failing = false;
      mount(view);
      runs = 0;
      failing = true;

      expect(failures(() => tick.set(1))).toBe(1);
      expect(runs).toBe(1);
      expect(container.textContent).toBe('panel');

      failing = false;
      expect(failures(() => tick.set(2))).toBe(0);
      expect(runs).toBe(2);
    }
  );

  it('should run once when a component rerendered by its parent fails below a function child', () => {
    const Versioned = (props: { version: number }) => (
      <p>{() => <Panel version={props.version} />}</p>
    );
    failing = false;
    mount(() => <Versioned version={tick()} />);
    failing = true;
    runs = 0;

    expect(failures(() => tick.set(1))).toBe(1);
    expect(runs).toBe(1);
    expect(container.textContent).toBe('panel');
  });

  it('should render again after failing on a derived value', () => {
    mount(() => {
      const shown = derive(() => open() && tick() < 2);
      return <div>{() => (shown() ? <Panel /> : <i>closed</i>)}</div>;
    });
    expect(failures(() => open.set(true))).toBe(1);

    failing = false;
    expect(failures(() => tick.set(2))).toBe(0);
    expect(failures(() => tick.set(0))).toBe(0);

    expect(container.textContent).toBe('panel');
  });

  it('should keep its own change when its parent rerenders it in the same flush', () => {
    const Label = () => {
      throw new Error('boom');
    };
    let own!: Cell<number>;
    const Row = (props: { broken: boolean }) => {
      own = state(0);
      return (
        <p>
          {own()}
          {props.broken ? <Label /> : null}
        </p>
      );
    };
    mount(() => <Row broken={open()} />);

    failures(() => {
      own.set(1);
      open.set(true);
    });

    expect(container.textContent).toBe('1');
  });
});
