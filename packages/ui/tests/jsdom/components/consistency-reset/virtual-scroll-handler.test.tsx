import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { state, type State } from '@askrjs/askr';
import { debounceEvent, throttleEvent } from '@askrjs/askr/fx';
import { flush } from '@askrjs/askr/testing';
import { For } from '@askrjs/askr/control';
import { VirtualList } from '../../../../src/components/virtual-list';
import { VirtualTable } from '../../../../src/components/virtual-table';
import { mount, unmount } from '../../test-utils';

let container: HTMLElement | undefined;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  unmount(container);
  container = undefined;
  await settle();
  vi.useRealTimers();
});

async function settle() {
  for (let index = 0; index < 6; index++) {
    await Promise.resolve();
    flush();
  }
}

const rows = Array.from({ length: 50 }, (_, index) => ({ id: String(index) }));
const columns = [
  {
    id: 'id',
    header: 'Id',
    cellComponent: ({ row }: { row: { id: string } }) => <span>{row.id}</span>,
  },
];
const getKey = (row: { id: string }) => row.id;
const Row = ({ item }: { item: { id: string } }) => <span>{item.id}</span>;

type Handler = ((event: Event) => void) | undefined;

const hosts = [
  [
    'VirtualList',
    'virtual-list',
    (onScroll: Handler, tick: number) => (
      <VirtualList
        items={rows}
        getKey={getKey}
        rowHeight={20}
        rowComponent={Row}
        data-tick={tick}
        style={{ height: '100px' }}
        onScroll={onScroll}
      />
    ),
  ],
  [
    'VirtualTable',
    'virtual-table',
    (onScroll: Handler, tick: number) => (
      <VirtualTable
        rows={rows}
        columns={columns}
        getKey={getKey}
        rowHeight={20}
        headerHeight={20}
        data-tick={tick}
        style={{ height: '100px' }}
        onScroll={onScroll}
      />
    ),
  ],
] as const;

describe.each(hosts)('%s onScroll', (_name, slot, render) => {
  let tick: State<number>;

  async function setup(handler: (tick: number) => Handler) {
    const Host = () => {
      tick = state(0);
      return render(handler(tick()), tick());
    };
    container = mount(<Host />);
    await settle();
  }

  async function scroll(top: number) {
    const viewport = container!.querySelector<HTMLElement>(
      `[data-slot="${slot}"]`
    )!;
    viewport.scrollTop = top;
    viewport.dispatchEvent(new Event('scroll'));
    await settle();
  }

  async function rerender(next: number) {
    tick.set(next);
    await settle();
  }

  it.each([
    ['debounceEvent', (fn: EventListener) => debounceEvent(100, fn), 1],
    ['throttleEvent', (fn: EventListener) => throttleEvent(100, fn), 2],
  ] as const)(
    'should keep the %s timer across rerenders',
    async (_kind, wrap, expected) => {
      let calls = 0;
      await setup(() => wrap(() => calls++));

      for (let index = 1; index <= 10; index++) {
        await scroll(index * 20);
        await rerender(index);
        await vi.advanceTimersByTimeAsync(1);
      }
      await vi.advanceTimersByTimeAsync(200);

      expect(calls).toBe(expected);
    }
  );

  it('should follow a changed and a removed handler and cancel on unmount', async () => {
    const calls: number[] = [];
    await setup((value) =>
      value === 2 ? undefined : debounceEvent(100, () => calls.push(value))
    );

    await scroll(20);
    await rerender(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual([0]);

    await scroll(40);
    await rerender(2);
    await scroll(60);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual([0, 1]);

    await rerender(3);
    await scroll(80);
    unmount(container);
    container = undefined;
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toEqual([0, 1]);
  });
});

describe.each(['VirtualList', 'VirtualTable'] as const)(
  '%s viewport',
  (kind) => {
    const slot = kind === 'VirtualList' ? 'virtual-list' : 'virtual-table';
    const api = () => ({
      current: null as { getScrollTop(): number } | null,
    });
    const view = (props: Record<string, unknown>, children?: unknown) =>
      kind === 'VirtualList' ? (
        <VirtualList
          items={rows}
          getKey={getKey}
          rowHeight={20}
          rowComponent={Row}
          style={{ height: '100px' }}
          {...(props as object)}
        >
          {children as never}
        </VirtualList>
      ) : (
        <VirtualTable
          rows={rows}
          columns={columns}
          getKey={getKey}
          rowHeight={20}
          headerHeight={20}
          style={{ height: '100px' }}
          {...(props as object)}
        >
          {children as never}
        </VirtualTable>
      );
    const viewports = () => [
      ...container!.querySelectorAll<HTMLElement>(`[data-slot="${slot}"]`),
    ];
    async function scroll(viewport: HTMLElement, top: number) {
      viewport.scrollTop = top;
      viewport.dispatchEvent(new Event('scroll'));
      await settle();
    }

    it('should ignore a scroll event of a nested element', async () => {
      const apiRef = api();
      let calls = 0;
      container = mount(view({ apiRef, onScroll: () => calls++ }) as never);
      await settle();
      const viewport = viewports()[0]!;
      viewport.scrollTop = 40;
      viewport.firstElementChild!.dispatchEvent(new Event('scroll'));
      await settle();

      expect(calls).toBe(0);
      expect(apiRef.current!.getScrollTop()).toBe(0);
    });

    it('should run onScroll after the component has read the new offset', async () => {
      const apiRef = api();
      const offsets: number[] = [];
      container = mount(
        view({
          apiRef,
          onScroll: () => offsets.push(apiRef.current!.getScrollTop()),
        }) as never
      );
      await settle();
      await scroll(viewports()[0]!, 40);

      expect(offsets).toEqual([40]);
    });

    // With `asChild` the component listens on the viewport node itself.
    it('should call onScroll when an asChild component passes on only ref', async () => {
      const receivers: unknown[] = [];
      const Host = (props: Record<string, unknown>) => (
        <section ref={props.ref as never}>{props.children as never}</section>
      );
      container = mount(
        view(
          {
            asChild: true,
            onScroll: function (this: unknown) {
              receivers.push(this);
            },
          },
          <Host />
        ) as never
      );
      await settle();
      const viewport = container.querySelector('section')!;
      await scroll(viewport, 40);

      expect(receivers).toHaveLength(1);
      expect(receivers[0]).toBeTypeOf('object');
      expect(receivers[0]).not.toBe(viewport);
    });

    it('should run an asChild child onScroll, then the component one, with their own receivers', async () => {
      const calls: [string, unknown][] = [];
      const record = (name: string) =>
        function (this: unknown) {
          calls.push([name, this]);
        };
      container = mount(
        view(
          { asChild: true, onScroll: record('component') },
          <section onScroll={record('child')} />
        ) as never
      );
      await settle();
      const viewport = viewports()[0]!;
      await scroll(viewport, 40);

      expect(calls.map(([name]) => name)).toEqual(['child', 'component']);
      expect(calls[0]![1]).toBe(viewport);
      expect(calls[1]![1]).toBeTypeOf('object');
      expect(calls[1]![1]).not.toBe(viewport);
    });

    it('should keep the timer of an asChild child, not of the component', async () => {
      const calls: string[] = [];
      let tick!: State<number>;
      const Host = () => {
        tick = state(0);
        return view(
          {
            asChild: true,
            'data-tick': tick(),
            onScroll: debounceEvent(100, () => calls.push('component')),
          },
          <section onScroll={debounceEvent(100, () => calls.push('child'))} />
        );
      };
      container = mount(<Host />);
      await settle();
      for (let index = 1; index <= 3; index++) {
        await scroll(viewports()[0]!, index * 20);
        tick.set(index);
        await settle();
      }
      await vi.advanceTimersByTimeAsync(200);

      expect(calls.filter((name) => name === 'child')).toHaveLength(1);
      expect(calls.filter((name) => name === 'component')).toHaveLength(3);
    });

    it('should keep the timer when a keyed For moves it', async () => {
      const calls: string[] = [];
      let order!: State<string[]>;
      const Host = () => {
        order = state(['a', 'b']);
        return (
          <div>
            <For each={order} by={(name) => name}>
              {(name) => (
                <div data-name={name}>
                  {view({
                    'data-order': order().join(''),
                    onScroll: debounceEvent(100, () => calls.push(name)),
                  })}
                </div>
              )}
            </For>
          </div>
        );
      };
      container = mount(<Host />);
      await settle();
      const first = () =>
        container!.querySelector<HTMLElement>(
          `[data-name="a"] [data-slot="${slot}"]`
        )!;
      await scroll(first(), 20);
      order.set(['b', 'a']);
      await settle();
      await scroll(first(), 40);
      await vi.advanceTimersByTimeAsync(200);

      expect(calls).toEqual(['a']);
    });

    it('should keep the pending call when a later render throws', async () => {
      const calls: number[] = [];
      let tick!: State<number>;
      const Guard = ({ value }: { value: number }) => {
        if (value === 1) throw new Error('rejected render');
        return <span />;
      };
      const Host = () => {
        tick = state(0);
        const value = tick();
        return (
          <div>
            {view({
              'data-tick': value,
              onScroll: debounceEvent(100, () => calls.push(value)),
            })}
            <Guard value={value} />
          </div>
        );
      };
      container = mount(<Host />);
      await settle();
      await scroll(viewports()[0]!, 20);
      expect(() => {
        tick.set(1);
        flush();
      }).toThrow('rejected render');
      await vi.advanceTimersByTimeAsync(100);
      expect(calls).toEqual([0]);

      await scroll(viewports()[0]!, 40);
      tick.set(2);
      await settle();
      await scroll(viewports()[0]!, 60);
      await vi.advanceTimersByTimeAsync(100);
      expect(calls).toEqual([0, 2]);
    });
  }
);
