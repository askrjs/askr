import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { cleanupApp, createSPA } from '../../../src/boot';
import { logger } from '../../../src/common/logger';
import { ErrorBoundary } from '../../../src/components';
import { For, Show } from '../../../src/control';
import {
  defineScope,
  derive,
  readScope,
  state,
} from '../../../src/index';
import { definePortal } from '../../../src/foundations/structures/portal';
import { watch } from '../../../src/resources';
import { navigate } from '../../../src/router/navigate';
import { currentRoute } from '../../../src/router/route';
import type { JSXElement } from '../../../src/common/jsx';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { routeRegistryFromTable } from '../../router-test-utils';

/**
 * Random trees of providers, elements, lists, branches, boundaries, portals
 * and readers, driven by random changes: from outside, from refs, effects and
 * handlers while a commit is finishing, and by renders that are discarded.
 * After every step the live tree must show what a fresh render of the same
 * tree shows.
 */

const SEEDS = Number(process.env.SCOPE_FUZZ_SEEDS ?? 15);
const STEPS = 30;
const VALUES = ['a', 'b', 'c'];

const Scopes = [defineScope('x'), defineScope('y')] as const;

interface ProviderNode {
  kind: 'provider';
  scope: 0 | 1;
  value: string;
  /** Whether the provider's probe shows the value it derived. */
  shown: boolean;
  kids: Node[];
}

type Node =
  | ProviderNode
  | { kind: 'element' | 'component' | 'portal'; kids: Node[] }
  | { kind: 'boundary'; kids: Node[] }
  | { kind: 'show'; on: boolean; kids: Node[] }
  | { kind: 'for'; all: Row[]; rows: Row[] }
  | { kind: 'reader'; how: number; own: number };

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
  const choice = depth <= 0 ? 0 : next(12);
  switch (choice) {
    case 1:
    case 2:
      return {
        kind: 'provider',
        scope: next(2) as 0 | 1,
        value: VALUES[next(3)]!,
        shown: next(2) === 0,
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
    case 9:
      return { kind: 'portal', kids: kids() };
    default:
      return { kind: 'reader', how: next(5), own: 0 };
  }
}

function read(): string {
  const value = `${readScope(Scopes[0])}${readScope(Scopes[1])}`;
  if (value.includes('!')) throw new Error('unreadable');
  return value;
}

type Sync = (node: Node, update: () => void) => void;

/** A reader of both scopes that also holds state of its own. */
function Reader(props: { node: Node & { kind: 'reader' }; sync: Sync }) {
  const { node } = props;
  const own = state(node.own);
  props.sync(node, () => own.set(node.own));
  switch (node.how) {
    case 0:
      return (
        <i>
          {read()}
          {own()}
        </i>
      );
    case 1:
      return <b>{() => `${read()}${own()}`}</b>;
    case 2:
      return <b data-v={() => `${read()}${own()}`} />;
    default:
      return <DerivedReader bound={node.how === 4} own={own()} />;
  }
}

function DerivedReader(props: { bound: boolean; own: number }) {
  const value = derive(read);
  return props.bound ? (
    <u data-v={() => value() + props.own} />
  ) : (
    <u>{value() + props.own}</u>
  );
}

/**
 * Rendered anew by every render of its provider, with a derived value it may
 * not read for many of them.
 */
function Probe(props: { value: string; shown: boolean }) {
  const value = derive(read);
  return <var>{props.shown ? value() : ''}</var>;
}

/** The provider whose next render fails, after everything before it. */
let poisoned: Node | null = null;

function Poison(props: { node: Node; value: string }) {
  if (poisoned === props.node) throw new Error('unreadable: poisoned');
  return null;
}

/** Whether the next commit of the root provider fails part way. */
let failing = false;

/** Changes to make while a commit is finishing. */
let during: Array<() => void> = [];
const takeJob = () => during.shift();

/** The updates of one mounted copy of a tree. */
type Handles = Map<Node, () => void>;

interface Mounted {
  container: HTMLElement;
  handles: Handles;
  cleanup(): void;
}

let navigations = 0;

/**
 * Elements are built once per mounted copy, so a component that renders again
 * hands the same element objects down, as `{props.children}` does. The root
 * provider renders from navigation, which commits outside a scheduled flush.
 */
async function mountTree(root: ProviderNode): Promise<Mounted> {
  const handles: Handles = new Map();
  const built = new Map<Node, unknown>();
  const sync: Sync = (node, update) => handles.set(node, update);

  function build(node: Node): unknown {
    let element = built.get(node);
    if (element === undefined) {
      const key = built.size;
      built.set(node, (element = { ...(create(node) as object), key }));
    }
    return element;
  }
  const all = (kids: Node[]) => kids.map(build) as JSXElement[];

  function provide(node: ProviderNode, value: string, shown: boolean) {
    const bumps = state(0);
    bumps();
    // Clicking renders this provider again, at once when no flush is running.
    const commit = (element: Element | null) => {
      const job = element ? takeJob() : undefined;
      if (!job) return;
      job();
      (element as HTMLElement).click();
    };
    watch(
      () => value,
      () => takeJob()?.()
    );
    const Scope = Scopes[node.scope];
    return (
      <Scope value={value}>
        {all(node.kids)}
        <Probe value={value} shown={shown} />
        <Poison node={node} value={value} />
        {node === root && failing ? <kbd /> : null}
        <s hidden onClick={() => {}} />
        <i hidden ref={commit} onClick={() => bumps.set((n) => n + 1)} />
      </Scope>
    );
  }
  function Root() {
    currentRoute();
    return provide(root, root.value, root.shown);
  }
  function Provider({ node }: { node: ProviderNode }) {
    const value = state(node.value);
    const shown = state(node.shown);
    sync(node, () => {
      value.set(node.value);
      shown.set(node.shown);
    });
    return provide(node, value(), shown());
  }
  function Plain({ node }: { node: Node & { kids: Node[] } }) {
    return <section>{all(node.kids)}</section>;
  }
  function Boundary({ node }: { node: Node & { kind: 'boundary' } }) {
    const key = state(0);
    sync(node, () => key.set((n) => n + 1));
    return (
      <ErrorBoundary resetKey={key()} fallback={<em>failed</em>}>
        {all(node.kids)}
      </ErrorBoundary>
    );
  }
  function Branch({ node }: { node: Node & { kind: 'show' } }) {
    const on = state(node.on);
    sync(node, () => on.set(node.on));
    return (
      <Show when={on()} fallback={<s>off</s>}>
        {all(node.kids)}
      </Show>
    );
  }
  function List({ node }: { node: Node & { kind: 'for' } }) {
    const rows = state(node.rows);
    sync(node, () => rows.set(node.rows));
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
      case 'portal': {
        const Target = definePortal();
        return (
          <aside>
            <Target.render>{all(node.kids)}</Target.render>
            <Target />
          </aside>
        );
      }
      case 'boundary':
        return <Boundary node={node} />;
      case 'show':
        return <Branch node={node} />;
      case 'for':
        return <List node={node} />;
      case 'reader':
        return <Reader node={node} sync={sync} />;
    }
  }

  const test = createTestContainer();
  await createSPA({
    root: test.container,
    registry: routeRegistryFromTable([{ path: '/', handler: Root }]),
  });
  flushScheduler();
  sync(root, () => {});
  return {
    container: test.container,
    handles,
    cleanup() {
      cleanupApp(test.container);
      test.cleanup();
    },
  };
}

function walk(node: Node, out: Node[] = []): Node[] {
  out.push(node);
  if (node.kind === 'for') for (const row of node.all) walk(row.node, out);
  else if (node.kind !== 'reader') for (const kid of node.kids) walk(kid, out);
  return out;
}

/**
 * Providers whose render can be discarded. A failed update inside a portal
 * that is itself inside a portal loses the inner content, with or without
 * scopes, so those are left out.
 */
function discardable(node: Node, portals = 0, out: Node[] = []): Node[] {
  if (node.kind === 'reader') return out;
  if (node.kind === 'provider' && portals < 2) out.push(node);
  const kids =
    node.kind === 'for' ? node.all.map((row) => row.node) : node.kids;
  const depth = node.kind === 'portal' ? portals + 1 : portals;
  for (const kid of kids) discardable(kid, depth, out);
  return out;
}

async function fresh(root: ProviderNode): Promise<string> {
  const mounted = await mountTree(root);
  try {
    return mounted.container.innerHTML;
  } finally {
    mounted.cleanup();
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

/**
 * A navigation whose commit fails while it writes to the DOM, after a click:
 * the click flushes anything already scheduled, before the commit is undone.
 */
async function failCommit(
  container: HTMLElement,
  root: ProviderNode,
  value: string
): Promise<void> {
  const previous = root.value;
  const insert = Node.prototype.insertBefore;
  const spy = vi
    .spyOn(Node.prototype, 'insertBefore')
    .mockImplementation(function (this: Node, node, before) {
      if (node.nodeName !== 'KBD') {
        return insert.call(this, node, before) as never;
      }
      container.querySelector<HTMLElement>('s[hidden]')!.click();
      throw new Error('insert failed');
    });
  root.value = value;
  failing = true;
  try {
    const navigation = async () => navigate(`/?n=${++navigations}`);
    await expect(navigation()).rejects.toThrow('insert failed');
  } finally {
    failing = false;
    root.value = previous;
    spy.mockRestore();
  }
}

/** Let effects run, along with whatever they and the commits schedule. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn++) {
    flush();
    await Promise.resolve();
  }
}

async function run(seed: number): Promise<void> {
  const next = random(seed);
  const root: ProviderNode = {
    kind: 'provider',
    scope: 0,
    value: 'a',
    shown: false,
    kids: Array.from({ length: 3 }, () => generate(next, 5)),
  };
  const nodes = walk(root);
  const providers = nodes.filter((node) => node.kind === 'provider');
  const inner = providers.slice(1);
  const breakable = discardable(root).slice(1);
  const structures = nodes.filter(
    (node) => node.kind === 'show' || node.kind === 'for'
  );
  const readers = nodes.filter((node) => node.kind === 'reader');
  const boundaries = nodes.filter((node) => node.kind === 'boundary');
  poisoned = null;
  failing = false;
  during = [];
  const live = await mountTree(root);
  const history: string[] = [];
  // An unmounted node has a stale handle, which writes to disposed state.
  const apply = (node: Node) => live.handles.get(node)?.();
  const other = (value: string) =>
    VALUES[(VALUES.indexOf(value) + 1 + next(2)) % 3]!;

  /** A change below the root provider, safe to make during a commit. */
  const mutate = () => {
    const choice = next(4);
    if (choice === 0 && structures.length) {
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
    } else if (choice === 1 && readers.length) {
      const node = readers[next(readers.length)]!;
      if (node.kind !== 'reader') return;
      node.own = (node.own + 1) % 10;
      history.push(`own ${readers.indexOf(node)}=${node.own}`);
      apply(node);
    } else if (inner.length) {
      const node = inner[next(inner.length)]!;
      if (node.kind !== 'provider') return;
      node.value = VALUES[next(3)]!;
      node.shown = next(2) === 0;
      history.push(
        `value ${providers.indexOf(node)}=${node.value} ${node.shown}`
      );
      apply(node);
    }
  };

  const navigateRoot = async () => {
    root.value = other(root.value);
    root.shown = next(2) === 0;
    history.push(`navigate ${root.value} ${root.shown}`);
    await navigate(`/?n=${++navigations}`);
  };

  try {
    for (let step = 0; step < STEPS; step++) {
      if (next(3) === 0) {
        during = Array.from({ length: 1 + next(3) }, () => () => {
          history.push('during commit:');
          mutate();
        });
      }
      const kind = next(7);
      if (kind === 0 && breakable.length) {
        // A render that is discarded, then a return to what was shown. A
        // boundary may catch it; resetting it renders its subtree again.
        const node = breakable[next(breakable.length)]!;
        if (node.kind !== 'provider') continue;
        const previous = node.value;
        node.value = other(previous);
        node.shown = true;
        history.push(`discard ${providers.indexOf(node)}=${node.value}`);
        poisoned = node;
        during = [];
        apply(node);
        flush();
        poisoned = null;
        node.value = previous;
        node.shown = next(2) === 0;
        history.push(`return ${node.value} ${node.shown}`);
        apply(node);
        await settle();
        // Once more, so a probe that stayed hidden is shown.
        node.shown = true;
        apply(node);
        await settle();
        for (const boundary of boundaries) apply(boundary);
      } else if (kind === 3) {
        during = [];
        history.push('failed commit');
        await failCommit(live.container, root, other(root.value));
      } else if (kind === 1 || kind === 2) {
        await navigateRoot();
      } else {
        for (let count = 1 + next(3); count > 0; count--) mutate();
      }
      await settle();
      during = [];
      expect(
        live.container.innerHTML,
        `seed ${seed}, step ${step}: ${history.join(', ')}`
      ).toBe(await fresh(root));
    }
  } finally {
    live.cleanup();
  }
}

describe('scope readers in random trees', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it(
    'should always show what a fresh render shows',
    { timeout: 0 },
    async () => {
      for (let seed = 1; seed <= SEEDS; seed++) await run(seed);
    }
  );
});
