import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  batch,
  defineScope,
  derive,
  getSignal,
  readScope,
  state,
} from '../../../src';
import { cleanupApp, createSPA, hydrateSPA } from '../../../src/boot';
import { logger } from '../../../src/common/logger';
import { ErrorBoundary } from '../../../src/components';
import { For, Show } from '../../../src/control';
import { definePortal } from '../../../src/foundations/structures/portal';
import { navigate } from '../../../src/router/navigate';
import { currentRoute } from '../../../src/router/route';
import { renderToStringSync } from '../../../src/ssr';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import {
  resetRouteState,
  routeRegistryFromTable,
} from '../../router-test-utils';

/**
 * Random trees whose refs and handlers write state at random moments of a
 * commit. After every step the tree must show what a fresh render of the final
 * state shows, and no removed component may render.
 */

const SEEDS = Number(process.env.COMMIT_FUZZ_SEEDS ?? 40);
const STEPS = 12;
const CELLS = 4;

type Spec =
  | { kind: 'box' | 'scope' | 'portal'; id: number; kids: Spec[] }
  | { kind: 'show'; id: number; cell: number; kids: Spec[] }
  | { kind: 'list'; id: number; cell: number; kids: Spec[] }
  | { kind: 'boundary'; id: number; cell: number; kids: Spec[] }
  | { kind: 'leaf'; id: number };

function random(seed: number): (limit: number) => number {
  let value = seed >>> 0;
  return (limit) => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) % limit;
  };
}

function generate(next: (limit: number) => number) {
  let ids = 0;
  const node = (depth: number): Spec => {
    const id = ids++;
    const kids = () =>
      Array.from({ length: 1 + next(3) }, () => node(depth - 1));
    const cell = next(CELLS);
    switch (depth <= 0 ? 0 : 1 + next(7)) {
      case 1:
        return { kind: 'box', id, kids: kids() };
      case 2:
        return { kind: 'scope', id, kids: kids() };
      case 3:
        return { kind: 'portal', id, kids: kids() };
      case 4:
        return { kind: 'show', id, cell, kids: kids() };
      case 5:
        return { kind: 'list', id, cell, kids: kids() };
      case 6:
        return { kind: 'boundary', id, cell, kids: kids() };
      default:
        return { kind: 'leaf', id };
    }
  };
  return { id: -1, kids: [node(3), node(3), node(3)] };
}

const Provided = defineScope<() => number>(() => -1);

/** The state the tree shows; a fresh render starts from it. */
interface Model {
  cells: number[];
  own: Map<number, number>;
}

interface Run {
  model: Model;
  /** Writes left for refs and handlers to make during commits. */
  budget: number;
  next: (limit: number) => number;
  cells: Array<(value: number) => void>;
  own: Map<number, (value: number) => void>;
  stale: number;
  /** Also commit by navigating, which renders the whole tree again. */
  navigates: boolean;
}

function app(spec: ReturnType<typeof generate>, run: Run) {
  const portals = new Map<number, ReturnType<typeof definePortal>>();
  const collect = (nodes: Spec[]) => {
    for (const node of nodes) {
      if (node.kind === 'leaf') continue;
      if (node.kind === 'portal') portals.set(node.id, definePortal());
      collect(node.kids);
    }
  };
  collect(spec.kids);

  /** Write something, from wherever this is called. */
  const write = () => {
    if (run.budget <= 0 || run.next(3) !== 0) return;
    run.budget--;
    const ids = [...run.own.keys()];
    if (ids.length === 0 || run.next(2) === 0) {
      const cell = run.next(CELLS);
      const value = run.next(6);
      run.model.cells[cell] = value;
      run.cells[cell]!(value);
      return;
    }
    const id = ids[run.next(ids.length)]!;
    const value = run.next(6);
    run.model.own.set(id, value);
    run.own.get(id)!(value);
  };

  /** A ref that writes directly, or through a handler run at once. */
  const ref = (element: Element | null) => {
    if (run.budget <= 0) return;
    if (!element) return;
    switch (run.next(5)) {
      case 4:
        // An explicit flush in the middle of the commit.
        write();
        flushScheduler();
        break;
      case 0:
        (element as HTMLElement).click();
        break;
      case 1:
        (element as HTMLElement).focus();
        break;
      case 2:
        batch(write);
        break;
      default:
        write();
    }
  };

  function Node(props: {
    spec: Spec;
    cells: Array<() => number>;
    step: string;
  }) {
    const { spec } = props;
    const own = state(run.model.own.get(spec.id) ?? 0);
    const signal = getSignal();
    if (signal.aborted) run.stale++;
    run.own.set(spec.id, (value) => own.set(value));
    signal.addEventListener('abort', () => run.own.delete(spec.id), {
      once: true,
    });
    const doubled = derive(() => own() * 2);
    const provided = readScope(Provided);
    const head = (
      <button
        ref={ref}
        data-id={String(spec.id)}
        onClick={write}
        onFocus={write}
      >
        {`${own()} ${doubled()} ${provided()}`}
      </button>
    );
    const render = (kid: Spec) => (
      <Node spec={kid} cells={props.cells} step={props.step} />
    );
    switch (spec.kind) {
      case 'leaf':
        return head;
      case 'box':
        return (
          <div>
            {head}
            {spec.kids.map(render)}
          </div>
        );
      case 'scope':
        return (
          <Provided value={() => own()}>
            <div>
              {head}
              {spec.kids.map(render)}
            </div>
          </Provided>
        );
      case 'portal': {
        const Layer = portals.get(spec.id)!;
        return (
          <div>
            {head}
            {Layer.render({
              children: <section>{spec.kids.map(render)}</section>,
            })}
          </div>
        );
      }
      case 'show':
        return (
          <div>
            {head}
            <Show when={() => props.cells[spec.cell]!() % 2 === 0}>
              <div>{spec.kids.map(render)}</div>
            </Show>
          </div>
        );
      case 'list':
        return (
          <div>
            {head}
            <For
              each={() => {
                const length = props.cells[spec.cell]!() % 4;
                return spec.kids.slice(0, length).reverse();
              }}
              by={(kid) => kid.id}
            >
              {(kid) => render(kid)}
            </For>
          </div>
        );
      case 'boundary': {
        const value = props.cells[spec.cell]!();
        return (
          <div>
            {head}
            <ErrorBoundary resetKey={value} fallback={<i>failed</i>}>
              <Fragile broken={value === 5} />
              {spec.kids.map(render)}
            </ErrorBoundary>
          </div>
        );
      }
    }
  }

  function Fragile(props: { broken: boolean }) {
    if (props.broken) throw new Error('broken');
    return <s ref={ref} onClick={write} />;
  }

  return function App() {
    // Reading the route renders the tree once more after it mounts, so only
    // the trees that navigate do it.
    const step = run.navigates ? (currentRoute().query.get('step') ?? '') : '';
    const cells = run.model.cells.map((value) => state(value));
    cells.forEach((cell, index) => {
      run.cells[index] = (value) => cell.set(value);
    });
    const getters = cells.map((cell) => () => cell());
    return (
      <main>
        {spec.kids.map((kid) => (
          <Node spec={kid} cells={getters} step={step} />
        ))}
        {[...portals].map(([id, Layer]) => (
          <aside data-host={String(id)}>
            <Layer />
          </aside>
        ))}
      </main>
    );
  };
}

describe('state written at random moments of a commit', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    resetRouteState();
    vi.restoreAllMocks();
  });

  async function start(
    component: () => unknown,
    hydrate: boolean
  ): Promise<HTMLElement> {
    const { container, cleanup } = createTestContainer();
    cleanups.push(() => {
      cleanupApp(container);
      cleanup();
    });
    resetRouteState();
    const registry = () =>
      routeRegistryFromTable([{ path: '/', handler: component as never }]);
    if (hydrate) {
      container.innerHTML = renderToStringSync(component as never);
      await hydrateSPA({ root: container, registry: registry() });
    } else {
      await createSPA({ root: container, registry: registry() });
    }
    flushScheduler();
    return container;
  }

  async function fresh(spec: ReturnType<typeof generate>, model: Model) {
    const run: Run = {
      model: { cells: [...model.cells], own: new Map(model.own) },
      budget: 0,
      next: random(0),
      cells: [],
      own: new Map(),
      stale: 0,
      navigates: false,
    };
    return (await start(app(spec, run), false)).innerHTML;
  }

  it(`should match a fresh render of the final state (${SEEDS} trees)`, async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    let written = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const next = random(seed);
      const spec = generate(next);
      const run: Run = {
        model: {
          cells: Array.from({ length: CELLS }, () => next(6)),
          own: new Map(),
        },
        budget: 0,
        next,
        cells: [],
        own: new Map(),
        stale: 0,
        navigates: seed % 4 >= 2,
      };
      // Server markup is rendered without refs, then adopted with them.
      const hydrate = seed % 2 === 0;
      const component = app(spec, run);
      run.budget = 20;
      const container = await start(component, hydrate);
      const check = async (step: number) => {
        written += 20 - run.budget;
        const expected = await fresh(spec, run.model);
        // The fresh render registered its own route and cleared this one's.
        expect(container.innerHTML, `seed ${seed}, step ${step}`).toBe(
          expected
        );
        expect(run.stale, `seed ${seed}, step ${step}`).toBe(0);
        cleanups.pop()!();
      };
      await check(0);
      for (let step = 1; step <= STEPS; step++) {
        run.budget = 20;
        const cell = next(CELLS);
        const value = next(6);
        run.model.cells[cell] = value;
        run.cells[cell]!(value);
        // A navigation commits outside a flush, a state change inside one.
        if (run.navigates && step % 2 === 0) await navigate(`/?step=${step}`);
        flushScheduler();
        await check(step);
      }
      cleanups.pop()!();
    }
    expect(written).toBeGreaterThan(SEEDS * STEPS);
  }, 120_000);
});
