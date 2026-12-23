import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { logger } from '../../../src/common/logger';
import { ErrorBoundary } from '../../../src/components';
import { For, Show } from '../../../src/control';
import {
  defineScope,
  derive,
  readScope,
  state,
  type State,
} from '../../../src/index';
import type { JSXElement } from '../../../src/common/jsx';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { createIsland } from '../../../test-utils/render/create-island';

/**
 * Random trees of providers, elements, lists, branches, boundaries and
 * readers, driven by random changes. After every step the live tree must show
 * what a fresh render of the same tree shows.
 */

const SEEDS = Number(process.env.SCOPE_FUZZ_SEEDS ?? 15);
const STEPS = 30;
const VALUES = ['a', 'b', 'c'];

const Scopes = [defineScope('x'), defineScope('y')] as const;

type Node =
  | { kind: 'provider'; scope: 0 | 1; value: string; kids: Node[] }
  | { kind: 'element' | 'component'; kids: Node[] }
  | { kind: 'boundary'; kids: Node[] }
  | { kind: 'show'; on: boolean; kids: Node[] }
  | { kind: 'for'; all: Row[]; rows: Row[] }
  | { kind: 'reader'; how: number };

interface Row {
  id: number;
  node: Node;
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

function generate(next: (limit: number) => number, depth: number): Node {
  const kids = () =>
    Array.from({ length: 1 + next(3) }, () => generate(next, depth - 1));
  const choice = depth <= 0 ? 0 : next(11);
  switch (choice) {
    case 1:
    case 2:
      return {
        kind: 'provider',
        scope: next(2) as 0 | 1,
        value: VALUES[next(3)]!,
        kids: kids(),
      };
    case 3:
    case 4:
      return { kind: 'element', kids: kids() };
    case 5:
      return { kind: 'component', kids: kids() };
    case 6:
      return { kind: 'boundary', kids: kids() };
    case 7:
      return { kind: 'show', on: next(2) === 0, kids: kids() };
    case 8: {
      const all = kids().map((node, id) => ({ id, node }));
      return { kind: 'for', all, rows: all.slice() };
    }
    default:
      return { kind: 'reader', how: next(5) };
  }
}

function read(): string {
  const value = `${readScope(Scopes[0])}${readScope(Scopes[1])}`;
  if (value.includes('!')) throw new Error('unreadable');
  return value;
}

function Reader() {
  return <i>{read()}</i>;
}

function DerivedReader(props: { bound: boolean }) {
  const value = derive(read);
  return props.bound ? <u data-v={() => value()} /> : <u>{value()}</u>;
}

/** The setters of one mounted copy of a tree. */
type Handles = Map<Node, () => void>;

/**
 * Elements are built once per mounted copy, so a component that renders again
 * hands the same element objects down, as `{props.children}` does.
 */
function mountTree(root: Node, container: HTMLElement): Handles {
  const handles: Handles = new Map();
  const built = new Map<Node, unknown>();

  function build(node: Node): unknown {
    let element = built.get(node);
    if (element === undefined) {
      const key = built.size;
      built.set(node, (element = { ...(create(node) as object), key }));
    }
    return element;
  }
  const all = (kids: Node[]) => kids.map(build) as JSXElement[];

  function sync<T>(node: Node, cell: State<T>, current: () => T) {
    handles.set(node, () => cell.set(current() as never));
  }

  function Provider({ node }: { node: Node & { kind: 'provider' } }) {
    const value = state(node.value);
    sync(node, value, () => node.value);
    const Scope = Scopes[node.scope];
    return <Scope value={value()}>{all(node.kids)}</Scope>;
  }
  function Plain({ node }: { node: Node & { kids: Node[] } }) {
    return <section>{all(node.kids)}</section>;
  }
  function Boundary({ node }: { node: Node & { kind: 'boundary' } }) {
    const key = state(0);
    handles.set(node, () => key.set((n) => n + 1));
    return (
      <ErrorBoundary resetKey={key()} fallback={<em>failed</em>}>
        {all(node.kids)}
      </ErrorBoundary>
    );
  }
  function Branch({ node }: { node: Node & { kind: 'show' } }) {
    const on = state(node.on);
    sync(node, on, () => node.on);
    return (
      <Show when={on()} fallback={<s>off</s>}>
        {all(node.kids)}
      </Show>
    );
  }
  function List({ node }: { node: Node & { kind: 'for' } }) {
    const rows = state(node.rows);
    sync(node, rows, () => node.rows);
    return (
      <ul>
        <For each={rows} by={(row: Row) => row.id}>
          {(row: Row) => <li>{build(row.node)}</li>}
        </For>
      </ul>
    );
  }

  function create(node: Node): unknown {
    switch (node.kind) {
      case 'provider':
        return <Provider node={node} />;
      case 'element':
        return <div>{all(node.kids)}</div>;
      case 'component':
        return <Plain node={node} />;
      case 'boundary':
        return <Boundary node={node} />;
      case 'show':
        return <Branch node={node} />;
      case 'for':
        return <List node={node} />;
      case 'reader':
        switch (node.how) {
          case 0:
            return <Reader />;
          case 1:
            return <b>{() => read()}</b>;
          case 2:
            return <b data-v={() => read()} />;
          default:
            return <DerivedReader bound={node.how === 4} />;
        }
    }
  }

  createIsland({ root: container, component: () => <>{build(root)}</> });
  flushScheduler();
  return handles;
}

function walk(node: Node, out: Node[] = []): Node[] {
  out.push(node);
  if (node.kind === 'for') for (const row of node.all) walk(row.node, out);
  else if (node.kind !== 'reader') for (const kid of node.kids) walk(kid, out);
  return out;
}

function fresh(root: Node): string {
  const { container, cleanup } = createTestContainer();
  try {
    mountTree(root, container);
    return container.innerHTML;
  } finally {
    cleanup();
  }
}

function flush(): void {
  try {
    flushScheduler();
  } catch (error) {
    const errors = error instanceof AggregateError ? error.errors : [error];
    for (const each of errors) {
      if (!String(each).includes('unreadable')) throw each;
    }
  }
}

function run(seed: number): void {
  const next = random(seed);
  const root: Node = {
    kind: 'provider',
    scope: 0,
    value: 'a',
    kids: Array.from({ length: 3 }, () => generate(next, 5)),
  };
  const nodes = walk(root);
  const providers = nodes.filter((node) => node.kind === 'provider');
  const structures = nodes.filter(
    (node) => node.kind === 'show' || node.kind === 'for'
  );
  const boundaries = nodes.filter((node) => node.kind === 'boundary');
  const { container, cleanup } = createTestContainer();
  const history: string[] = [];
  try {
    const handles = mountTree(root, container);
    // An unmounted node has a stale handle, which writes to disposed state.
    const apply = (node: Node) => handles.get(node)?.();

    const mutate = () => {
      if (structures.length && next(2) === 0) {
        const node = structures[next(structures.length)]!;
        if (node.kind === 'show') {
          node.on = !node.on;
          history.push('toggle');
        } else {
          const shuffled = node.all.slice();
          for (let i = shuffled.length - 1; i > 0; i--) {
            const j = next(i + 1);
            [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
          }
          node.rows = shuffled.slice(0, next(shuffled.length + 1));
          history.push(`rows ${node.rows.map((row) => row.id).join('')}`);
        }
        apply(node);
      } else {
        const node = providers[next(providers.length)]!;
        if (node.kind !== 'provider') return;
        node.value = VALUES[next(3)]!;
        history.push(`value ${providers.indexOf(node)}=${node.value}`);
        apply(node);
      }
    };

    for (let step = 0; step < STEPS; step++) {
      if (next(5) === 0) {
        // A failing change, then a recovery. Nothing else changes with it: a
        // state change whose render throws is not retried by itself.
        const node = providers[next(providers.length)]!;
        if (node.kind !== 'provider') continue;
        history.push(`fail ${providers.indexOf(node)}`);
        node.value = '!';
        apply(node);
        flush();
        node.value = VALUES[next(3)]!;
        history.push(`recover ${node.value}`);
        apply(node);
        flush();
        for (const boundary of boundaries) apply(boundary);
      } else {
        for (let count = 1 + next(3); count > 0; count--) mutate();
      }
      flush();
      expect(
        container.innerHTML,
        `seed ${seed}, step ${step}: ${history.join(', ')}`
      ).toBe(fresh(root));
    }
  } finally {
    cleanup();
  }
}

describe('scope readers in random trees', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('should always show what a fresh render shows', { timeout: 0 }, () => {
    for (let seed = 1; seed <= SEEDS; seed++) run(seed);
  });
});
