import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { batch, derive, state } from '../../../src';
import { cleanupApp, createIsland } from '../../../src/boot';
import { logger } from '../../../src/common/logger';
import { ErrorBoundary } from '../../../src/components';
import { For } from '../../../src/control';
import { definePortal } from '../../../src/foundations/structures/portal';
import { watch } from '../../../src/resources';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

/**
 * Random components that read state directly and through shared and own
 * derived values, and throw at random points of a render. A change to anything
 * the last good render read must reach the page, nothing else may render, and
 * each failed render is reported once. The page ends up as a fresh render of
 * the final state.
 */

const SEEDS = Number(process.env.RENDER_FAILURE_FUZZ_SEEDS ?? 500);
const STEPS = 10;
const CELLS = 4;
const SHARED = 4;

type Place = 'plain' | 'row' | 'portal' | 'boundary' | 'watch';

/** `from` is a cell, a shared derived value, the own state or an own derived. */
interface Read {
  from: 'cell' | 'shared' | 'own' | 'mine';
  index: number;
  /** Only read while the component's own state is even. */
  conditional: boolean;
}

interface Spec {
  id: number;
  place: Place;
  reads: Read[];
}

function random(seed: number): (limit: number) => number {
  let value = seed >>> 0;
  return (limit) => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) % limit;
  };
}

/** The cells each shared derived value depends on. */
const SHARED_CELLS = [[0, 1], [0, 1, 2], [3], [3, 0]];

function shared(
  index: number,
  cell: (i: number) => number,
  at = index
): number {
  switch (at) {
    case 0:
      return cell(0) + cell(1);
    case 1:
      return shared(0, cell) + cell(2);
    case 2:
      // Cuts off small changes.
      return Math.floor(cell(3) / 3);
    default:
      return shared(2, cell) + cell(0);
  }
}

function generate(next: (limit: number) => number): Spec[] {
  const places: Place[] = ['plain', 'row', 'portal', 'boundary', 'watch'];
  return Array.from({ length: 2 + next(5) }, (_, id) => ({
    id,
    place: places[next(places.length)]!,
    reads: Array.from({ length: 1 + next(4) }, (): Read => {
      const from = (['cell', 'shared', 'shared', 'own', 'mine'] as const)[
        next(5)
      ]!;
      return {
        from,
        index: from === 'cell' ? next(CELLS) : next(SHARED),
        conditional: next(4) === 0,
      };
    }),
  }));
}

/** An input is a cell ("c1") or the own state of a component ("o2"). */
type Input = string;

interface Model {
  values: Map<Input, number>;
}

interface Run {
  model: Model;
  set: Map<Input, (value: number) => void>;
  /** Components that throw when they reach this read. */
  failAt: Map<number, number>;
  /** Inputs behind what each component's last good render read. */
  good: Map<number, Set<Input>>;
  /** Also what failed runs of a watch() have read since. */
  follows: Map<number, Set<Input>>;
  /** Render attempts in the current step. */
  attempts: Map<number, number>;
  failures: number;
  reports: unknown[];
  /** What each watch() last delivered. */
  watched: Map<number, string>;
  resets: Map<number, () => void>;
  rows: Spec[];
}

function newRun(specs: Spec[], model: Model): Run {
  return {
    model,
    set: new Map(),
    failAt: new Map(),
    good: new Map(),
    follows: new Map(),
    attempts: new Map(),
    failures: 0,
    reports: [],
    watched: new Map(),
    resets: new Map(),
    rows: specs.filter((spec) => spec.place === 'row'),
  };
}

/** What `spec` shows for the current state. */
function expected(spec: Spec, model: Model): string {
  const cell = (i: number) => model.values.get(`c${i}`)!;
  const own = model.values.get(`o${spec.id}`)!;
  return spec.reads
    .map((read) => {
      if (read.conditional && own % 2 !== 0) return '-';
      if (read.from === 'cell') return cell(read.index);
      if (read.from === 'shared') return shared(read.index, cell);
      if (read.from === 'own') return own;
      return shared(read.index, cell) + own;
    })
    .join(',');
}

function mount(specs: Spec[], run: Run) {
  const portals = new Map(
    specs
      .filter((spec) => spec.place === 'portal')
      .map((spec) => [spec.id, definePortal()])
  );

  function Leaf({
    spec,
    values,
  }: {
    spec: Spec;
    values: { cells: Array<() => number>; shared: Array<() => number> };
  }) {
    const { id } = spec;
    const own = state(run.model.values.get(`o${id}`)!);
    run.set.set(`o${id}`, own.set);
    const mine = spec.reads.map((read) =>
      read.from === 'mine'
        ? derive(() => values.shared[read.index]!() + own())
        : null
    );

    const evaluate = () => {
      run.attempts.set(id, (run.attempts.get(id) ?? 0) + 1);
      const inputs = new Set<Input>();
      const out = spec.reads.map((read, position) => {
        if (run.failAt.get(id) === position) {
          run.failures++;
          if (spec.place === 'watch') {
            run.follows.set(
              id,
              new Set([...(run.follows.get(id) ?? []), ...inputs])
            );
          }
          throw new Error(`component ${id}`);
        }
        if (read.conditional) {
          inputs.add(`o${id}`);
          if (own() % 2 !== 0) return '-';
        }
        if (read.from === 'cell') {
          inputs.add(`c${read.index}`);
          return values.cells[read.index]!();
        }
        if (read.from === 'own') {
          inputs.add(`o${id}`);
          return own();
        }
        for (const cell of SHARED_CELLS[read.index]!) inputs.add(`c${cell}`);
        if (read.from === 'shared') return values.shared[read.index]!();
        inputs.add(`o${id}`);
        return mine[position]!();
      });
      run.good.set(id, inputs);
      run.follows.set(id, inputs);
      return out.join(',');
    };

    if (spec.place === 'watch') {
      watch(evaluate, (value) => {
        run.watched.set(id, value);
      });
      return <p id={`n${id}`} />;
    }
    return <p id={`n${id}`}>{evaluate()}</p>;
  }

  function App() {
    const cells = Array.from({ length: CELLS }, (_, i) => {
      // eslint-disable-next-line react-hooks/rules-of-hooks
      const cell = state(run.model.values.get(`c${i}`)!);
      run.set.set(`c${i}`, cell.set);
      return cell;
    });
    const s0 = derive(() => cells[0]!() + cells[1]!());
    const s1 = derive(() => s0() + cells[2]!());
    const s2 = derive(() => Math.floor(cells[3]!() / 3));
    const s3 = derive(() => s2() + cells[0]!());
    const values = { cells, shared: [s0, s1, s2, s3] };
    return (
      <div>
        {specs.map((spec) => {
          if (spec.place === 'row') return null;
          const leaf = <Leaf spec={spec} values={values} />;
          if (spec.place === 'portal') {
            const Portal = portals.get(spec.id)!;
            return (
              <section key={spec.id}>
                <Portal />
                <Portal.render>{leaf}</Portal.render>
              </section>
            );
          }
          if (spec.place === 'boundary') {
            return (
              <ErrorBoundary
                key={spec.id}
                onError={(error: unknown) => run.reports.push(error)}
                fallback={(_error: unknown, reset: () => void) => {
                  run.resets.set(spec.id, reset);
                  return <b id={`f${spec.id}`}>failed</b>;
                }}
              >
                {leaf}
              </ErrorBoundary>
            );
          }
          return <section key={spec.id}>{leaf}</section>;
        })}
        <ul>
          <For each={run.rows} by={(spec) => spec.id}>
            {(spec) => (
              <li>
                <Leaf spec={spec} values={values} />
              </li>
            )}
          </For>
        </ul>
      </div>
    );
  }

  const target = createTestContainer();
  createIsland({ root: target.container, component: App });
  flushScheduler();
  return target;
}

function flatten(error: unknown): unknown[] {
  return error instanceof AggregateError
    ? error.errors.flatMap(flatten)
    : [error];
}

async function check(seed: number): Promise<void> {
  const next = random(seed);
  const specs = generate(next);
  const model: Model = { values: new Map() };
  for (let i = 0; i < CELLS; i++) model.values.set(`c${i}`, next(6));
  for (const spec of specs) model.values.set(`o${spec.id}`, next(6));
  const run = newRun(specs, model);
  vi.stubGlobal('reportError', (error: unknown) => run.reports.push(error));

  const { container, cleanup } = mount(specs, run);
  const trace: string[] = [];
  let unique = 0;
  const text = (spec: Spec) =>
    spec.place === 'watch'
      ? run.watched.get(spec.id)
      : (container.querySelector(`#n${spec.id}`)?.textContent ?? null);
  const tripped = (spec: Spec) =>
    container.querySelector(`#f${spec.id}`) !== null;
  const context = () =>
    `seed ${seed}\n${JSON.stringify(specs)}\n${trace.join('\n')}`;

  /** Run `work`, then check what rendered and what was reported. */
  const step = async (work: () => void, written: Input[], reset?: number) => {
    const before = new Map(
      [...run.follows].map(([id, inputs]) => [id, new Set(inputs)])
    );
    run.attempts.clear();
    run.failures = 0;
    run.reports = [];
    try {
      batch(work);
      flushScheduler();
    } catch (error) {
      run.reports.push(...flatten(error));
    }
    await Promise.resolve();
    for (const [id, count] of run.attempts) {
      expect(count, `renders of ${id}\n${context()}`).toBe(1);
      const inputs = before.get(id);
      expect(
        id === reset || written.some((input) => inputs?.has(input)),
        `${id} rendered with nothing changed\n${context()}`
      ).toBe(true);
    }
    expect(
      run.reports.length,
      `reports ${String(run.reports)}\n${context()}`
    ).toBe(run.failures);
  };

  const write = (input: Input, value: number) => {
    model.values.set(input, value);
    run.set.get(input)!(value);
  };

  /** Change one input and check everything whose last good render read it. */
  const probe = async (input: Input) => {
    run.failAt.clear();
    const readers = specs.filter(
      (spec) => !tripped(spec) && run.good.get(spec.id)?.has(input)
    );
    // Distinct from any earlier value, through every derived value as well.
    const value = model.values.get(input)! + 600 * ++unique;
    trace.push(`probe ${input}=${value}`);
    await step(() => write(input, value), [input]);
    for (const spec of readers) {
      expect(text(spec), `${spec.id} after ${input}\n${context()}`).toBe(
        expected(spec, model)
      );
    }
  };

  const inputs = [...model.values.keys()];
  const pick = () => inputs[next(inputs.length)]!;

  for (let index = 0; index < STEPS; index++) {
    const kind = next(8);
    if (kind === 0) {
      await probe(pick());
      continue;
    }
    if (kind === 1) {
      const failed = specs.filter(tripped);
      if (failed.length) {
        const spec = failed[next(failed.length)]!;
        if (next(3) !== 0) run.failAt.delete(spec.id);
        trace.push(`reset ${spec.id}`);
        await step(run.resets.get(spec.id)!, [], spec.id);
        continue;
      }
    }
    for (const spec of specs) {
      const roll = next(6);
      if (roll === 0) run.failAt.delete(spec.id);
      else if (roll === 1) run.failAt.set(spec.id, next(spec.reads.length));
    }
    const writes = Array.from(
      { length: 1 + next(3) },
      () => [pick(), next(9)] as const
    );
    trace.push(
      `write ${JSON.stringify(writes)} failing ${JSON.stringify([...run.failAt])}`
    );
    // A write of the value already there changes nothing.
    const changed = new Set<Input>();
    for (const [input, value] of writes) {
      if (model.values.get(input) !== value) changed.add(input);
    }
    await step(() => {
      for (const [input, value] of writes) write(input, value);
    }, [...changed]);
  }

  for (const input of inputs) await probe(input);
  run.failAt.clear();
  for (const spec of specs.filter(tripped)) {
    await step(run.resets.get(spec.id)!, [], spec.id);
  }
  for (const input of inputs) await probe(input);

  const fresh = newRun(specs, { values: new Map(model.values) });
  const reference = mount(specs, fresh);
  await Promise.resolve();
  flushScheduler();
  expect(container.innerHTML, context()).toBe(reference.container.innerHTML);
  for (const spec of specs) {
    if (spec.place !== 'watch') continue;
    expect(run.watched.get(spec.id), `watch\n${context()}`).toBe(
      fresh.watched.get(spec.id)
    );
  }

  cleanupApp(reference.container);
  reference.cleanup();
  cleanupApp(container);
  cleanup();
}

describe('random renders that fail', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('should keep following what the last good render read', async () => {
    // The reports and the warnings about reads a failed render skipped.
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    for (let seed = 1; seed <= SEEDS; seed++) await check(seed);
  }, 120_000);
});
