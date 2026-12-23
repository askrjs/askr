import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { createIsland } from '@askrjs/askr/boot';
import { state, type State } from '@askrjs/askr';
import { For } from '@askrjs/askr/control';
import { debounceEvent, rafEvent, throttleEvent } from '@askrjs/askr/fx';
import { Link } from '@askrjs/askr/router';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

let dom: ReturnType<typeof createTestContainer>;

beforeEach(() => {
  vi.useFakeTimers();
  dom = createTestContainer();
});

afterEach(() => {
  dom.cleanup();
  vi.useRealTimers();
});

function advance(ms: number): void {
  vi.advanceTimersByTime(ms);
  flushScheduler();
}

function mount(component: () => unknown): void {
  createIsland({ root: dom.container, component: component as never });
  flushScheduler();
}

function click(): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  dom.container.querySelector('a')!.dispatchEvent(event);
  flushScheduler();
  return event;
}

// A link with another target is left to the browser.
const link = { href: '/next', target: '_blank' };

describe.each(['onClick', 'onPress'] as const)('Link %s', (prop) => {
  it.each([
    ['debounceEvent', (fn: EventListener) => debounceEvent(100, fn), 1],
    ['throttleEvent', (fn: EventListener) => throttleEvent(100, fn), 2],
    ['rafEvent', (fn: EventListener) => rafEvent(fn), 1],
  ] as const)(
    'should keep the %s timer across rerenders',
    (_name, wrap, expected) => {
      let calls = 0;
      let tick!: State<number>;
      mount(() => {
        tick = state(0);
        return (
          <Link
            {...link}
            data-tick={tick()}
            {...{ [prop]: wrap(() => calls++) }}
          >
            go
          </Link>
        );
      });
      for (let index = 1; index <= 10; index++) {
        click();
        tick.set(index);
        flushScheduler();
        advance(1);
      }
      advance(200);

      expect(calls).toBe(expected);
    }
  );

  it('should follow a changed and a removed handler as an element does', () => {
    const calls: string[] = [];
    let name!: State<string>;
    mount(() => {
      name = state('A');
      const id = name();
      return (
        <Link
          {...link}
          {...{
            [prop]: id ? debounceEvent(100, () => calls.push(id)) : undefined,
          }}
        >
          go
        </Link>
      );
    });
    const rename = (next: string) => {
      name.set(next);
      flushScheduler();
    };

    click();
    rename('B');
    advance(100);
    expect(calls).toEqual(['A']);

    click();
    rename('');
    click();
    advance(100);
    expect(calls).toEqual(['A', 'B']);

    rename('C');
    click();
    advance(100);
    expect(calls).toEqual(['A', 'B', 'C']);
  });

  it('should cancel a pending call on unmount', () => {
    let calls = 0;
    mount(() => (
      <Link {...link} {...{ [prop]: debounceEvent(100, () => calls++) }}>
        go
      </Link>
    ));
    click();
    dom.cleanup();
    advance(200);

    expect(calls).toBe(0);
  });
});

it('should keep both timers when a Link has onPress and onClick', () => {
  const calls: string[] = [];
  let tick!: State<number>;
  mount(() => {
    tick = state(0);
    return (
      <Link
        {...link}
        data-tick={tick()}
        onPress={debounceEvent(100, () => calls.push('press'))}
        onClick={debounceEvent(100, () => calls.push('click'))}
      >
        go
      </Link>
    );
  });
  click();
  tick.set(1);
  flushScheduler();
  click();
  advance(100);

  expect(calls).toEqual(['press', 'click']);
});

it('should run onPress then onClick even when onPress prevents default', () => {
  const calls: string[] = [];
  mount(() => (
    <Link
      href="/next"
      onPress={(event) => {
        calls.push('press');
        event.preventDefault();
      }}
      onClick={() => calls.push('click')}
    >
      go
    </Link>
  ));
  const from = window.location.pathname;
  const event = click();

  expect(calls).toEqual(['press', 'click']);
  expect(event.defaultPrevented).toBe(true);
  expect(window.location.pathname).toBe(from);
});

it('should run both calls when a debounced onClick replaces a debounced onPress', () => {
  const calls: string[] = [];
  let prop!: State<'onPress' | 'onClick'>;
  mount(() => {
    prop = state<'onPress' | 'onClick'>('onPress');
    const name = prop();
    return (
      <Link
        {...link}
        {...{ [name]: debounceEvent(100, () => calls.push(name)) }}
      >
        go
      </Link>
    );
  });
  click();
  prop.set('onClick');
  flushScheduler();
  click();
  advance(100);

  expect(calls).toEqual(['onPress', 'onClick']);
});

it('should keep a Link timer when a keyed For moves its row', () => {
  const calls: string[] = [];
  let rows!: State<string[]>;
  mount(() => {
    rows = state(['a', 'b']);
    return (
      <ul>
        <For each={rows} by={(row) => row}>
          {(row) => (
            <li>
              <Link
                {...link}
                data-row={row}
                data-order={rows().join('')}
                onClick={debounceEvent(100, () => calls.push(row))}
              >
                {row}
              </Link>
            </li>
          )}
        </For>
      </ul>
    );
  });
  const press = () => {
    dom.container.querySelector<HTMLElement>('[data-row="a"]')!.click();
    flushScheduler();
  };
  press();
  rows.set(['b', 'a']);
  flushScheduler();
  press();
  advance(100);

  expect(calls).toEqual(['a']);
});

it('should keep the pending call when a later render throws', () => {
  const calls: number[] = [];
  let tick!: State<number>;
  mount(() => {
    tick = state(0);
    const value = tick();
    const onClick = debounceEvent(100, () => calls.push(value));
    if (value === 1) throw new Error('rejected render');
    return (
      <Link {...link} data-tick={value} onClick={onClick}>
        go
      </Link>
    );
  });
  click();
  expect(() => {
    tick.set(1);
    flushScheduler();
  }).toThrow('rejected render');
  advance(100);
  expect(calls).toEqual([0]);

  click();
  tick.set(2);
  flushScheduler();
  click();
  advance(100);
  expect(calls).toEqual([0, 2]);
});
