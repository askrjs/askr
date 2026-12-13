import { describe, expect, test } from 'vite-plus/test';
import { BenchmarkRow } from '../../src/bench/components/benchmark-row';
import { createIsland } from '../../src/boot';
import { For } from '../../src/control';
import { state, type State } from '../../src';
import {
  createTestContainer,
  flushScheduler,
} from '../../test-utils/render/test-renderer';
import {
  assertOrderTransition,
  assertToggleMutationGuard,
  buildRows,
  createRowToggle,
  extendBenchOptions,
  tier2BenchOptions,
  type BenchToggle,
  type RowData,
  runBench,
} from '../shared/_shared';

const initialRows = buildRows(2_000);

function interleaveRows(rows: readonly RowData[]): RowData[] {
  const evenRows: RowData[] = [];
  const oddRows: RowData[] = [];

  // Keep each half ordered so the permutation still has a long LIS.
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (index % 2 === 0) {
      evenRows.push(row);
    } else {
      oddRows.push(row);
    }
  }

  return [...evenRows, ...oddRows];
}

const interleavedRows = interleaveRows(initialRows);
const initialRowIds = initialRows.map((row) => row.id);
const interleavedRowIds = interleavedRows.map((row) => row.id);

const keyedLisBenchOptions = extendBenchOptions(tier2BenchOptions, {
  time: 4_000,
  iterations: 5,
  warmupTime: 800,
  warmupIterations: 3,
});

const noop = () => undefined;

function TableShell({
  rows,
  memoize,
}: {
  rows: readonly RowData[] | (() => readonly RowData[]);
  memoize?: boolean;
}) {
  return (
    <table class="table table-hover table-striped test-data">
      <tbody>
        <For
          each={rows}
          by={(item) => item.id}
          rowDeps={memoize ? [] : undefined}
        >
          {(item) => (
            <BenchmarkRow
              item={item}
              isSelected={() => false}
              onSelect={noop}
              onRemove={noop}
            />
          )}
        </For>
      </tbody>
    </table>
  );
}

function createKeyedLisHarness(initial: readonly RowData[]) {
  const result = createTestContainer();
  let rowsState!: State<readonly RowData[]>;

  const App = () => {
    rowsState = state<readonly RowData[]>(initial);
    return <TableShell rows={rowsState()} />;
  };

  createIsland({ root: result.container, component: App });
  flushScheduler();

  return {
    container: result.container,
    cleanup: result.cleanup,
    rowsState,
  };
}

{
  const mounted = createKeyedLisHarness(initialRows);
  const toggle = createRowToggle(initialRows, interleavedRows, 'initial');
  const originalSecondRow = mounted.container.querySelectorAll('tr')[1];

  try {
    assertToggleMutationGuard(
      mounted.container,
      () => {
        mounted.rowsState.set(toggle.next());
        flushScheduler();
      },
      () => {
        mounted.rowsState.set(toggle.next());
        flushScheduler();
      },
      {
        label: 'tier2 keyed LIS prop boundary',
        afterForward: () => {
          expect(mounted.container.querySelectorAll('tr')[1000]).toBe(
            originalSecondRow
          );
          assertOrderTransition(mounted.container, interleavedRowIds);
        },
        afterBackward: () => {
          assertOrderTransition(mounted.container, initialRowIds);
        },
      }
    );
  } finally {
    mounted.cleanup();
  }
}

describe('tier2 subsystem keyed lis prop boundary', () => {
  let mounted: ReturnType<typeof createKeyedLisHarness> | null = null;
  let toggle: BenchToggle<readonly RowData[]> | null = null;

  test('reorder 2,000 keyed rows through a component boundary', async ({
    bench,
  }) => {
    await runBench(
      bench,
      'reorder 2,000 keyed rows through a component boundary',
      () => {
        mounted!.rowsState.set(toggle!.next());
        flushScheduler();
      },
      {
        ...keyedLisBenchOptions,
        setup() {
          mounted = createKeyedLisHarness(initialRows);
          toggle = createRowToggle(initialRows, interleavedRows, 'initial');
        },
        teardown() {
          mounted?.cleanup();
          mounted = null;
          toggle = null;
        },
      }
    );
  });
});

describe('tier2 one changed row through a component boundary', () => {
  const rows = buildRows(5_000);
  const updated = rows.slice();
  updated[2500] = { ...rows[2500], label: 'Updated' };

  for (const mode of ['inline', 'rowDeps', 'getter'] as const) {
    const name = 'change one label in 5,000 rows with ' + mode;
    test(name, async ({ bench }) => {
      const { container, cleanup } = createTestContainer();
      let data!: State<readonly RowData[]>;
      function App() {
        data = state<readonly RowData[]>(rows);
        return (
          <TableShell
            rows={mode === 'getter' ? data : data()}
            memoize={mode === 'rowDeps'}
          />
        );
      }
      const toggle = createRowToggle(rows, updated, 'initial');
      const change = () => {
        data.set(toggle.next());
        flushScheduler();
      };
      try {
        createIsland({ root: container, component: App });
        flushScheduler();
        const row = container.querySelectorAll('tr')[2500];
        assertToggleMutationGuard(container, change, change, {
          label: name,
          afterForward() {
            expect(row.textContent).toContain('Updated');
          },
          afterBackward() {
            expect(row.textContent).toContain(rows[2500].label);
          },
        });
        expect(container.querySelectorAll('tr')[2500]).toBe(row);
        await runBench(bench, name, change, tier2BenchOptions);
      } finally {
        cleanup();
      }
    });
  }
});
