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
import { Slot } from '@askrjs/askr/foundations/structures';
import {
  composeHandlers,
  mergeProps,
} from '@askrjs/askr/foundations/utilities';
import { debounceEvent, throttleEvent } from '@askrjs/askr/fx';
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

type Handler = (event: Event) => void;
type Wrapper = EventListener & { cancel(): void };

const calls: string[] = [];
beforeEach(() => {
  calls.length = 0;
});

const valueOf = (event: Event) => (event.target as HTMLInputElement).value;
const record = (name: string) => (event: Event) =>
  calls.push(`${name}=${valueOf(event)}`);
const own: Handler = () => {};

/** Mount an input whose props depend on the render number. */
function mount(
  props: (tick: number) => Record<string, unknown>
): () => Promise<void> | void {
  let tick!: State<number>;
  createIsland({
    root: dom.container,
    component: () => {
      tick = state(0);
      return <input data-tick={tick()} {...props(tick())} />;
    },
  });
  flushScheduler();
  return () => {
    tick.set(tick() + 1);
    flushScheduler();
  };
}

function type(value: string): void {
  const input = dom.container.querySelector('input')!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushScheduler();
}

function advance(ms: number): void {
  vi.advanceTimersByTime(ms);
  flushScheduler();
}

/** Ten events with a rerender after each. */
function typeAcrossRenders(rerender: () => void): void {
  for (let index = 1; index <= 10; index++) {
    type(`${index}`);
    rerender();
    advance(1);
  }
  advance(200);
}

const wrapper = () => debounceEvent(100, record('w'));

describe('composed handlers and event wrappers', () => {
  it.each([
    ['after an own handler', () => composeHandlers(own, wrapper())],
    ['before an own handler', () => composeHandlers(wrapper(), own)],
    [
      'nested',
      () => composeHandlers(own, composeHandlers(own, wrapper() as Handler)),
    ],
    [
      'nested first',
      () => composeHandlers(composeHandlers(wrapper() as Handler, own), own),
    ],
  ] as const)('should keep the timer %s', (_name, compose) => {
    typeAcrossRenders(mount(() => ({ onInput: compose() })));

    expect(calls).toEqual(['w=10']);
  });

  it('should keep the timer through mergeProps', () => {
    typeAcrossRenders(
      mount(() => mergeProps({ onInput: wrapper() }, { onInput: own }))
    );

    expect(calls).toEqual(['w=10']);
  });

  it('should keep the timer of a wrapper passed through Slot asChild', () => {
    let tick!: State<number>;
    createIsland({
      root: dom.container,
      component: () => {
        tick = state(0);
        return (
          <Slot asChild onInput={wrapper()}>
            <input data-tick={tick()} />
          </Slot>
        );
      },
    });
    flushScheduler();
    typeAcrossRenders(() => {
      tick.set(tick() + 1);
      flushScheduler();
    });

    expect(calls).toEqual(['w=10']);
  });

  it.each(['own first', 'wrapper first'] as const)(
    'should keep the timer while an own handler comes and goes (%s)',
    (order) => {
      typeAcrossRenders(
        mount((tick) => {
          const extra = tick % 2 ? own : undefined;
          return {
            onInput:
              order === 'own first'
                ? composeHandlers(extra, wrapper())
                : composeHandlers(wrapper(), extra),
          };
        })
      );

      expect(calls).toEqual(['w=10']);
    }
  );

  it('should keep the timer when a nested own handler comes and goes', () => {
    typeAcrossRenders(
      mount((tick) => ({
        onInput: composeHandlers(
          own,
          composeHandlers(tick % 2 ? own : undefined, wrapper() as Handler)
        ),
      }))
    );

    expect(calls).toEqual(['w=10']);
  });

  it('should match two composed wrappers by position', () => {
    const kept: Array<[Wrapper, Wrapper]> = [];
    const rerender = mount(() => {
      const pair: [Wrapper, Wrapper] = [
        debounceEvent(100, record('a')),
        debounceEvent(100, record('b')),
      ];
      kept.push(pair);
      return { onInput: composeHandlers(...(pair as [Handler, Handler])) };
    });
    type('1');
    rerender();
    kept.at(-1)![0].cancel();
    advance(100);

    expect(calls).toEqual(['b=1']);
  });

  it('should match two kinds when the composition goes away', () => {
    let debounced!: Wrapper;
    const rerender = mount((tick) => {
      debounced = debounceEvent(100, record('d'));
      return {
        onInput: tick
          ? debounced
          : composeHandlers(
              throttleEvent(100, record('t'), { leading: false }),
              debounced
            ),
      };
    });
    type('1');
    rerender();
    debounced.cancel();
    advance(100);

    expect(calls).toEqual(['t=1']);
  });

  it.each(['composed to bare', 'bare to composed'] as const)(
    'should start fresh when two wrappers could match (%s)',
    (direction) => {
      let latest!: Wrapper;
      const rerender = mount((tick) => {
        latest = debounceEvent(100, record('a'));
        const pair = composeHandlers(
          latest as Handler,
          debounceEvent(100, record('b')) as Handler
        );
        const composed = direction === 'composed to bare' ? !tick : !!tick;
        return { onInput: composed ? pair : latest };
      });
      type('1');
      rerender();
      latest.cancel();
      advance(100);

      expect(calls.sort()).toEqual(
        direction === 'composed to bare' ? ['a=1', 'b=1'] : ['a=1']
      );
    }
  );

  /** An event that still says what it was when its call runs later. */
  function send(data: string): void {
    dom.container
      .querySelector('input')!
      .dispatchEvent(new InputEvent('input', { bubbles: true, data }));
    flushScheduler();
  }

  const layouts = {
    'right-nested': ([a, b, c]: (Handler | undefined)[]) =>
      composeHandlers(a, composeHandlers(b, c)),
    'left-nested': ([a, b, c]: (Handler | undefined)[]) =>
      composeHandlers(composeHandlers(a, b), c),
  };
  const changes = Object.keys(layouts).flatMap((layout) =>
    ['a', 'b', 'c'].flatMap((part) =>
      ['goes', 'comes'].map(
        (change) => [layout as keyof typeof layouts, part, change] as const
      )
    )
  );

  it.each(changes)(
    'should never move a timer to another part (%s: %s %s)',
    (layout, part, change) => {
      const rerender = mount((tick) => ({
        onInput: layouts[layout](
          ['a', 'b', 'c'].map((name) =>
            name === part && tick === (change === 'goes' ? 1 : 0)
              ? undefined
              : (debounceEvent(100, (event) =>
                  calls.push(`${name}=${(event as InputEvent).data}`)
                ) as Handler)
          )
        ),
      }));
      send('1');
      rerender();
      send('2');
      advance(100);

      for (const name of ['a', 'b', 'c']) {
        const seen = calls.filter((call) => call.startsWith(`${name}=`));
        const first = `${name}=1`;
        const second = `${name}=2`;
        if (name !== part) {
          // Taken over, or started fresh: both are safe.
          expect([[second], [first, second]]).toContainEqual(seen);
        } else {
          expect(seen).toEqual([change === 'goes' ? first : second]);
        }
      }
    }
  );

  it.each(['goes', 'comes'] as const)(
    'should keep a lone timer when a plain handler around it %s',
    (change) => {
      const rerender = mount((tick) => ({
        onInput: composeHandlers(
          tick === (change === 'goes' ? 1 : 0) ? undefined : own,
          composeHandlers(wrapper() as Handler, own)
        ),
      }));
      type('1');
      rerender();
      type('2');
      advance(100);

      expect(calls).toEqual(['w=2']);
    }
  );

  it('should add nothing to handlers that have no timer to pass on', () => {
    const plain = composeHandlers(
      own,
      composeHandlers(own, () => {})
    );

    expect(Object.getOwnPropertySymbols(plain)).toEqual([]);
    expect(Object.keys(plain)).toEqual([]);
  });
});
