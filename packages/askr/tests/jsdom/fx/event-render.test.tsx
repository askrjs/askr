import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';
import { state, type State } from '@askrjs/askr';
import { For } from '@askrjs/askr/control';
import { task } from '@askrjs/askr/resources';
import { renderToString } from '@askrjs/askr/ssr';
import { debounceEvent, rafEvent, throttleEvent } from '@askrjs/askr/fx';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { currentComponent } from '../../../src/core/api/hooks';

let dom: ReturnType<typeof createTestContainer>;

beforeEach(() => {
  vi.useFakeTimers();
  dom = createTestContainer();
});

afterEach(() => {
  dom.cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function advance(ms: number): void {
  vi.advanceTimersByTime(ms);
  flushScheduler();
}

function mount(component: () => unknown): HTMLDivElement {
  createIsland({ root: dom.container, component: component as never });
  flushScheduler();
  return dom.container;
}

function type(input: Element, value: string): void {
  (input as HTMLInputElement).value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushScheduler();
}

function click(element: Element): void {
  (element as HTMLElement).click();
  flushScheduler();
}

const valueOf = (event: Event) => (event.target as HTMLInputElement).value;

describe('event wrappers created during render', () => {
  it.each([
    ['debounceEvent', (fn: EventListener) => debounceEvent(100, fn), 1],
    ['throttleEvent', (fn: EventListener) => throttleEvent(100, fn), 2],
    ['rafEvent', (fn: EventListener) => rafEvent(fn), 1],
  ] as const)(
    '%s on an element should keep its timer across rerenders',
    (_name, wrap, expected) => {
      const calls: string[] = [];
      let tick!: State<number>;
      mount(() => {
        tick = state(0);
        return (
          <input
            data-tick={tick()}
            onInput={wrap((event) => calls.push(valueOf(event)))}
          />
        );
      });
      const input = dom.container.querySelector('input')!;
      for (let index = 1; index <= 10; index++) {
        type(input, 'x'.repeat(index));
        tick.set(index);
        flushScheduler();
        advance(1);
      }
      advance(200);

      expect(calls).toHaveLength(expected);
      expect(calls.at(-1)).toBe('x'.repeat(10));
    }
  );

  it('should run a pending call with the handler that received its event', () => {
    const saved: string[] = [];
    let selected!: State<string>;
    mount(() => {
      selected = state('A');
      const id = selected();
      return (
        <input
          data-id={id}
          onInput={debounceEvent(100, (event) =>
            saved.push(`${id}=${valueOf(event)}`)
          )}
        />
      );
    });
    const input = dom.container.querySelector('input')!;
    type(input, 'for A');
    selected.set('B');
    flushScheduler();
    advance(100);
    expect(saved).toEqual(['A=for A']);

    // A new event uses the new handler and replaces the pending call.
    saved.length = 0;
    type(input, 'old');
    selected.set('C');
    flushScheduler();
    type(input, 'new');
    advance(100);
    expect(saved).toEqual(['C=new']);
  });

  it('should not move a pending call to the only item that replaces another', () => {
    const saved: string[] = [];
    let items!: State<string[]>;
    mount(() => {
      items = state(['A']);
      return (
        <div>
          {items().map((item) => (
            <input
              key={item}
              onInput={debounceEvent(100, (event) =>
                saved.push(`${item}=${valueOf(event)}`)
              )}
            />
          ))}
        </div>
      );
    });
    type(dom.container.querySelector('input')!, 'text');
    items.set(['B']);
    flushScheduler();
    advance(100);

    expect(saved).toEqual(['A=text']);
  });

  it('should not move a pending call to another bound argument', () => {
    const saved: string[] = [];
    let field!: State<string>;
    const save = (name: string, event: Event) =>
      saved.push(`${name}=${valueOf(event)}`);
    mount(() => {
      field = state('name');
      return (
        <input
          data-field={field()}
          onInput={debounceEvent(
            100,
            save.bind(null, field()) as EventListener
          )}
        />
      );
    });
    type(dom.container.querySelector('input')!, 'Ada');
    field.set('email');
    flushScheduler();
    advance(100);

    expect(saved).toEqual(['name=Ada']);
  });

  it('should keep each keyed row’s cancel on its own timer through a reorder', () => {
    const saved: string[] = [];
    const wrappers = new Map<string, EventListener & { cancel(): void }>();
    let items!: State<string[]>;
    mount(() => {
      items = state(['a', 'b']);
      return (
        <ul>
          {items().map((item) => {
            const handler = debounceEvent(100, () => saved.push(item));
            wrappers.set(item, handler);
            return (
              <li key={item}>
                <input id={item} onInput={handler} />
              </li>
            );
          })}
        </ul>
      );
    });
    const input = (id: string) => dom.container.querySelector(`#${id}`)!;
    const reorder = () => {
      items.set([...items()].reverse());
      flushScheduler();
    };

    type(input('a'), '1');
    reorder();
    wrappers.get('b')!.cancel();
    advance(100);
    expect(saved).toEqual(['a']);

    saved.length = 0;
    type(input('a'), '2');
    reorder();
    wrappers.get('a')!.cancel();
    advance(100);
    expect(saved).toEqual([]);
  });

  it('should keep an element’s timer when a like wrapper appears or goes', () => {
    const saved: string[] = [];
    let second!: State<boolean>;
    mount(() => {
      second = state(false);
      const names = second() ? ['first', 'second'] : ['first'];
      return (
        <div>
          {names.map((name) => (
            <input
              key={name}
              id={name}
              onInput={debounceEvent(100, () => saved.push(name))}
            />
          ))}
        </div>
      );
    });
    const first = () => dom.container.querySelector('#first')!;
    type(first(), '1');
    second.set(true);
    flushScheduler();
    type(first(), '2');
    second.set(false);
    flushScheduler();
    type(first(), '3');
    advance(100);

    expect(saved).toEqual(['first']);
  });

  it('should share a reused element’s timer unless a key separates the items', () => {
    const saved: string[] = [];
    let item!: State<string>;
    let keyed = false;
    mount(() => {
      item = state('A');
      const id = item();
      return (
        <div>
          <input
            key={keyed ? id : 'input'}
            onInput={debounceEvent(100, () => saved.push(id))}
          />
        </div>
      );
    });
    const input = () => dom.container.querySelector('input')!;
    const select = (next: string) => {
      item.set(next);
      flushScheduler();
    };
    type(input(), '1');
    select('B');
    type(input(), '2');
    advance(100);
    expect(saved).toEqual(['B']);

    saved.length = 0;
    keyed = true;
    select('C');
    type(input(), '3');
    select('D');
    type(input(), '4');
    advance(100);
    expect(saved).toEqual(['C', 'D']);
  });

  it('should not take over anything for a render that fails', () => {
    const calls: number[] = [];
    let version!: State<number>;
    let handler!: EventListener & { cancel(): void };
    let abandoned!: EventListener & { cancel(): void };
    mount(() => {
      version = state(1);
      const current = version();
      const next = debounceEvent(100, () => calls.push(current));
      if (current === 2) {
        abandoned = next;
        throw new Error('render failed');
      }
      handler = next;
      return <button onClick={handler}>{current}</button>;
    });
    click(dom.container.querySelector('button')!);
    expect(() => {
      version.set(2);
      flushScheduler();
    }).toThrow('render failed');
    abandoned.cancel();
    advance(100);

    expect(calls).toEqual([1]);
  });

  it('should cancel and flush through the old and the new wrapper', () => {
    const calls: number[] = [];
    let version!: State<number>;
    const wrappers: Array<EventListener & { cancel(): void; flush(): void }> =
      [];
    mount(() => {
      version = state(1);
      const current = version();
      const handler = debounceEvent(100, () => calls.push(current));
      wrappers.push(handler);
      return <button onClick={handler}>{current}</button>;
    });
    const button = dom.container.querySelector('button')!;
    for (const [next, pick] of [
      [2, () => wrappers[0]!],
      [3, () => wrappers.at(-1)!],
    ] as const) {
      click(button);
      version.set(next);
      flushScheduler();
      pick().cancel();
      advance(100);
    }
    expect(calls).toEqual([]);

    click(button);
    version.set(4);
    flushScheduler();
    wrappers[0]!.flush();
    flushScheduler();
    expect(calls).toEqual([3]);
    advance(100);
    expect(calls).toEqual([3]);
  });

  it('should apply a changed delay from the next event', () => {
    const calls: number[] = [];
    let delay!: State<number>;
    mount(() => {
      delay = state(100);
      return (
        <button onClick={debounceEvent(delay(), () => calls.push(1))}>
          go
        </button>
      );
    });
    const button = dom.container.querySelector('button')!;
    click(button);
    delay.set(300);
    flushScheduler();
    advance(100);
    expect(calls).toHaveLength(1);

    click(button);
    advance(100);
    expect(calls).toHaveLength(1);
    advance(200);
    expect(calls).toHaveLength(2);
  });

  it('should not take over the timer of another kind of wrapper', () => {
    const calls: string[] = [];
    let kind!: State<string>;
    mount(() => {
      kind = state('debounce');
      return (
        <button
          data-kind={kind()}
          onClick={
            kind() === 'debounce'
              ? debounceEvent(100, () => calls.push('debounce'))
              : throttleEvent(100, () => calls.push('throttle'))
          }
        >
          go
        </button>
      );
    });
    const button = dom.container.querySelector('button')!;
    click(button);
    kind.set('throttle');
    flushScheduler();
    click(button);
    advance(100);

    expect(calls).toEqual(['throttle', 'debounce']);
  });

  it('should keep a timer per <For> row through reorder', () => {
    const saved: string[] = [];
    let items!: State<string[]>;
    let suffix!: State<string>;
    mount(() => {
      items = state(['a', 'b']);
      suffix = state('1');
      return (
        <ul>
          <For each={items} by={(item: string) => item}>
            {(item: string) => {
              const current = suffix();
              return (
                <li>
                  <button
                    id={item}
                    onClick={debounceEvent(100, () =>
                      saved.push(item + current)
                    )}
                  >
                    {current}
                  </button>
                </li>
              );
            }}
          </For>
        </ul>
      );
    });
    const button = (id: string) => dom.container.querySelector(`#${id}`)!;
    click(button('a'));
    click(button('b'));
    suffix.set('2');
    flushScheduler();
    click(button('a'));
    items.set(['b', 'a']);
    flushScheduler();
    advance(100);

    expect(saved.sort()).toEqual(['a2', 'b1']);
  });

  it('should keep one timer for a wrapper created once and called from a closure', () => {
    const calls: string[] = [];
    let text!: State<string>;
    mount(() => {
      text = state('');
      const [debounced] = state(debounceEvent(100, () => calls.push(text())));
      const save = debounced();
      return (
        <input
          value={text()}
          onInput={(event: Event) => {
            save(event);
            text.set(valueOf(event));
          }}
        />
      );
    });
    const input = dom.container.querySelector('input')!;
    for (let index = 1; index <= 10; index++) type(input, 'x'.repeat(index));
    advance(100);

    expect(calls).toEqual(['x'.repeat(10)]);
  });

  it('should register one cleanup however often the component renders', () => {
    const counts: number[] = [];
    let version!: State<number>;
    mount(() => {
      version = state(0);
      const rows = [1, 2, 3].map(() => debounceEvent(100, () => {}));
      const framed = rafEvent(() => {});
      const throttled = throttleEvent(100, () => {});
      counts.push(currentComponent()!.cleanups?.length ?? 0);
      return (
        <button
          onClick={(event: Event) => {
            for (const row of rows) row(event);
            framed(event);
            throttled(event);
          }}
        >
          {version()}
        </button>
      );
    });
    const button = dom.container.querySelector('button')!;
    for (let index = 1; index <= 20; index++) {
      click(button);
      version.set(index);
      flushScheduler();
    }

    expect(counts.length).toBeGreaterThan(20);
    expect(new Set(counts.slice(1)).size).toBe(1);
  });

  it('should drop pending calls when the component unmounts', () => {
    const calls = vi.fn();
    mount(() => {
      const debounced = debounceEvent(100, () => calls('debounce'));
      const framed = rafEvent(() => calls('raf'));
      const rows = ['a', 'b'].map((id) => (
        <button key={id} id={id} onClick={debounceEvent(100, () => calls(id))}>
          {id}
        </button>
      ));
      return (
        <div>
          <button
            id="one"
            onClick={(event: Event) => {
              debounced(event);
              framed(event);
            }}
          >
            one
          </button>
          {rows}
        </div>
      );
    });
    for (const id of ['one', 'a', 'b']) {
      click(dom.container.querySelector(`#${id}`)!);
    }
    cleanupApp(dom.container);
    advance(200);

    expect(calls).not.toHaveBeenCalled();
  });

  it('should work when called by a child before the first commit finishes', () => {
    const calls: string[] = [];
    function Child({ notify }: { notify: EventListener }) {
      task(() => {
        notify(new Event('ready'));
      });
      return <span>child</span>;
    }
    mount(() => (
      <Child notify={debounceEvent(100, (event) => calls.push(event.type))} />
    ));
    advance(100);

    expect(calls).toEqual(['ready']);
  });

  it('should render on the server with inert handlers', () => {
    const calls = vi.fn();
    const html = renderToString(() => {
      const debounced = debounceEvent(100, calls);
      const throttled = throttleEvent(100, calls);
      const framed = rafEvent(calls);
      debounced(null as unknown as Event);
      throttled(null as unknown as Event);
      framed(null as unknown as Event);
      debounced.flush();
      return <p>server</p>;
    });
    advance(200);

    expect(html).toContain('server');
    expect(calls).not.toHaveBeenCalled();
  });
});
