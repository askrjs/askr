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
