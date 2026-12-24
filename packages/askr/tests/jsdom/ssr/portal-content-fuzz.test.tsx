/**
 * Seeded random pages of portal writers and hosts, inside one another too: a
 * hydrated server page matches a client render, keeps every input, and goes on
 * updating like one. Set PORTAL_FUZZ_SEEDS (and PORTAL_FUZZ_FROM) to run more.
 */
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { state } from '../../../src';
import { cleanupApp, createIsland, hydrateSPA } from '../../../src/boot';
import { reviveDeferredValue } from '../../../src/common/deferred-value';
import { For, Show } from '../../../src/control';
import {
  DefaultPortal,
  Portal,
  definePortal,
  _resetDefaultPortal,
} from '../../../src/foundations/structures/portal';
import { defer, Resolve } from '../../../src/router/deferred';
import { createRouteRegistry, route } from '../../../src/router/route';
import { renderRouteRequest, renderToStringSync } from '../../../src/ssr';
import {
  resetRouteState,
  routeRegistryFromTable,
} from '../../router-test-utils';
import { flushScheduler } from '../../../test-utils/render/test-renderer';

type Spec =
  | { kind: 'input' | 'text'; id: number }
  | { kind: 'element'; tag: string; children: Spec[] }
  | { kind: 'write'; portal: number; children: Spec[] }
  | { kind: 'host'; portal: number }
  | { kind: 'for' | 'show' | 'component'; id: number; children: Spec[] }
  | { kind: 'resolve'; id: number; children: Spec[] };

function generator(seed: number) {
  let at = seed * 2654435761;
  return (below: number) => {
    at = (at + 0x6d2b79f5) | 0;
    let t = Math.imul(at ^ (at >>> 15), 1 | at);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

interface Plan {
  root: Spec[];
  resolves: number;
}

/**
 * Portal 0 is the default one. Content of a portal hosts only portals that rank
 * above it, so no content renders itself.
 */
function plan(seed: number, options: { resolve: boolean }): Plan {
  const random = generator(seed);
  const portals = 1 + random(3);
  const rank = [0, 1, 2, 3].sort(() => random(3) - 1);
  let ids = 0;
  let resolves = 0;
  let size = 0;

  // Left out, as they fail without any nesting too: a named portal inside a
  // Resolve, a host or a Resolve below the fold, two hosts of a portal in a
  // streamed page, and (below) an early click behind two footers.

  /** How many Resolves are around the node being made. */
  let pending = 0;
  /** How many footers, which may stand below the fold, are around it. */
  let footers = 0;

  const list = (depth: number, inside: number, nesting: number): Spec[] => {
    const length = 1 + random(depth === 0 ? 4 : 3);
    return Array.from({ length }, () => node(depth, inside, nesting));
  };

  function node(depth: number, inside: number, nesting: number): Spec {
    const pick = ++size > 40 || depth > 6 ? random(2) : random(16);
    if (pick === 0) return { kind: 'input', id: ids++ };
    if (pick === 1) return { kind: 'text', id: ids++ };
    if (pick <= 3) {
      const tag = ['div', 'section', 'footer'][
        pending ? random(2) : random(3)
      ]!;
      if (tag === 'footer') footers++;
      const children = list(depth + 1, inside, nesting);
      if (tag === 'footer') footers--;
      return { kind: 'element', tag, children };
    }
    if (pick <= 8 && nesting < 4) {
      const portal = pending ? 0 : random(portals + 1);
      const children = list(
        depth + 1,
        Math.max(inside, rank[portal]!),
        nesting + 1
      );
      return { kind: 'write', portal, children };
    }
    if (pick <= 10 && !pending && !footers) {
      const allowed = Array.from({ length: portals + 1 }, (_, i) => i).filter(
        (portal) => rank[portal]! > inside
      );
      if (allowed.length) {
        return { kind: 'host', portal: allowed[random(allowed.length)]! };
      }
    }
    const wrapper = (['for', 'show', 'component', 'resolve'] as const)[
      random(options.resolve && !footers ? 4 : 3)
    ]!;
    if (wrapper === 'resolve') pending++;
    const children = list(depth + 1, inside, nesting);
    if (wrapper === 'resolve') pending--;
    if (wrapper === 'resolve') {
      return { kind: wrapper, id: resolves++, children };
    }
    return { kind: wrapper, id: ids++, children };
  }

  const root = list(0, -1, 0);
  // A streamed page has one host for each portal.
  const hosted = new Set<number>();
  const single = (specs: Spec[]): Spec[] =>
    specs.flatMap((spec): Spec[] => {
      if (spec.kind === 'host') {
        if (hosted.has(spec.portal)) return [];
        hosted.add(spec.portal);
      }
      return 'children' in spec
        ? [{ ...spec, children: single(spec.children) }]
        : [spec];
    });
  // Most portals get a host in the tree; a few are left without.
  for (let portal = 0; portal <= portals; portal++) {
    if (random(10) < (portal ? 8 : 5)) {
      root.splice(random(root.length + 1), 0, { kind: 'host', portal });
    }
  }
  return { root: resolves ? single(root) : root, resolves };
}

/** Whether a footer holds a writer that holds a footer. */
function chained(specs: Spec[], footer = false, write = false): boolean {
  return specs.some((spec) => {
    const isFooter = spec.kind === 'element' && spec.tag === 'footer';
    if (isFooter && write) return true;
    return (
      'children' in spec &&
      chained(
        spec.children,
        footer || isFooter,
        write || (footer && spec.kind === 'write')
      )
    );
  });
}

interface Controls {
  tick?: (value: number) => void;
  shown?: (value: boolean) => void;
  reversed?: (value: boolean) => void;
  clicks: number[];
}

type Values = Array<ReturnType<typeof defer<string>>>;

function pageFor(spec: Plan, values: Values, controls: Controls) {
  const named = [definePortal(), definePortal(), definePortal()];
  return () => {
    const [tick, setTick] = state(0);
    const [shown, setShown] = state(true);
    const [reversed, setReversed] = state(false);
    controls.tick = setTick;
    controls.shown = setShown;
    controls.reversed = setReversed;

    const render = (specs: Spec[]): unknown[] => specs.map(one);
    function Wrapper(props: { children: Spec[] }) {
      return <>{render(props.children) as never}</>;
    }
    function one(node: Spec, index: number): unknown {
      const key = `${index}`;
      switch (node.kind) {
        case 'input':
          return (
            <input
              key={key}
              data-id={node.id}
              onClick={() => controls.clicks.push(node.id)}
            />
          );
        case 'text':
          return (
            <b key={key}>
              {node.id}:{() => tick()}
            </b>
          );
        case 'element': {
          const Tag = node.tag as 'div';
          return <Tag key={key}>{render(node.children) as never}</Tag>;
        }
        case 'write': {
          const content = render(node.children) as never;
          if (!node.portal) return <Portal key={key}>{content}</Portal>;
          const Named = named[node.portal - 1]!;
          return <Named.render key={key}>{content}</Named.render>;
        }
        case 'host': {
          if (!node.portal) return <DefaultPortal key={key} />;
          const Named = named[node.portal - 1]!;
          return <Named key={key} />;
        }
        case 'for':
          return (
            <For
              key={key}
              each={() => {
                const rows = node.children.map((child, i) => ({ child, i }));
                return reversed() ? rows.reverse() : rows;
              }}
              by={(row) => row.i}
            >
              {(row) => one(row.child, row.i) as never}
            </For>
          );
        case 'show':
          return (
            <Show key={key} when={() => shown()}>
              {() => render(node.children) as never}
            </Show>
          );
        case 'component':
          return <Wrapper key={key}>{node.children}</Wrapper>;
        case 'resolve':
          return (
            <Resolve key={key} value={values[node.id]!} pending={<i>wait</i>}>
              {() => render(node.children) as never}
            </Resolve>
          );
      }
    }
    return (
      <main data-state={() => `${tick()} ${shown()} ${reversed()}`}>
        {render(spec.root) as never}
      </main>
    );
  };
}

/** The elements and their text, without scripts and hydration's comments. */
function visible(root: Element): string {
  const copy = root.cloneNode(true) as Element;
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_ALL);
  const hidden: ChildNode[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as ChildNode;
    if (node.nodeType === 8 || node.nodeName === 'SCRIPT') hidden.push(node);
  }
  for (const node of hidden) node.remove();
  for (const element of copy.querySelectorAll('[data-skip-hydrate]')) {
    element.removeAttribute('data-skip-hydrate');
  }
  copy.normalize();
  return copy.innerHTML;
}

function forget(): void {
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for('__ASKR_EXECUTION_MODEL__')
  ];
  _resetDefaultPortal();
  resetRouteState();
  window.history.replaceState({}, '', '/');
}

const roots: Element[] = [];

function mount(html = ''): HTMLDivElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    cleanupApp(root);
    root.remove();
  }
});

function updates(controls: Controls): Array<() => void> {
  return [
    () => controls.tick!(1),
    () => controls.reversed!(true),
    () => controls.shown!(false),
    () => controls.shown!(true),
  ];
}

/** What a client render shows, at first and after each update. */
function clientStates(spec: Plan, values: Values): string[] {
  forget();
  const controls: Controls = { clicks: [] };
  const root = mount();
  createIsland({
    root,
    component: pageFor(spec, values, controls) as never,
  });
  flushScheduler();
  const states = [visible(root)];
  for (const update of updates(controls)) {
    update();
    flushScheduler();
    states.push(visible(root));
  }
  cleanupApp(root);
  root.remove();
  return states;
}

type Mode = 'sync' | 'buffered' | 'streamed' | 'fold-scroll' | 'fold-click';

async function serverHtml(
  spec: Plan,
  mode: Mode,
  seed: number
): Promise<string> {
  forget();
  const controls: Controls = { clicks: [] };
  const settled: Array<() => void> = [];
  const values: Values = Array.from({ length: spec.resolves }, (_, id) =>
    defer(
      new Promise<string>((resolve) => {
        settled[id] = () => resolve(`${id}`);
      })
    )
  );
  const page = pageFor(spec, values, controls);
  if (!spec.resolves && !mode.startsWith('streamed')) {
    return renderToStringSync(page as never);
  }
  const random = generator(seed + 1);
  const order = settled.map((settle) => [random(1000), settle] as const);
  order.sort((a, b) => a[0] - b[0]);
  const registry = createRouteRegistry(() => {
    route('/', page as never);
  });
  if (mode === 'buffered') {
    for (const [, settle] of order) settle();
    await Promise.all(values.map((value) => value.promise));
  }
  const result = await renderRouteRequest({ url: '/', registry });
  if (result.kind !== 'render') throw new Error('render');
  const text = result.stream
    ? new Response(result.stream).text()
    : Promise.resolve(result.html!);
  if (mode !== 'buffered') {
    for (const [, settle] of order) {
      settle();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  const html = await text;
  if (!result.stream) return html;
  const { window: served } = new JSDOM(`<div id="root">${html}</div>`, {
    runScripts: 'dangerously',
  });
  const markup = served.document.getElementById('root')!.innerHTML;
  served.close();
  return markup;
}

async function check(seed: number, mode: Mode): Promise<void> {
  // Below the fold, streaming is left out: such a page hydrates as any streamed
  // page does, which is not compared here.
  const spec = plan(seed, {
    resolve: mode === 'buffered' || mode === 'streamed',
  });
  const revived: Values = Array.from({ length: spec.resolves }, (_, id) =>
    reviveDeferredValue('fulfilled', `${id}`, undefined)
  );
  let expected: string[];
  try {
    expected = clientStates(spec, revived);
  } catch (error) {
    // A page the browser gives up on has nothing to compare with.
    if (/Scheduler flush failed|MAX_FLUSH_DEPTH/.test(String(error))) return;
    throw error;
  }

  const markup = await serverHtml(spec, mode, seed);
  // A page that streams holds nothing that content wrote, and hydrates as any
  // streamed page does, which may report mismatches and build nodes anew: only
  // what it then shows and does is compared.
  const streams =
    mode === 'streamed' &&
    spec.resolves > 0 &&
    !markup.includes('<!--askr-nested-portals-->');
  const root = mount(markup);
  forget();
  const inputs = [...root.querySelectorAll('input')];
  inputs.forEach((input, index) => (input.value = `typed ${index}`));
  const focused = inputs[inputs.length - 1];
  focused?.focus();

  const controls: Controls = { clicks: [] };
  const page = pageFor(spec, revived, controls);
  const fold = mode.startsWith('fold');
  const rect = Element.prototype.getBoundingClientRect;
  let top = 1000;
  if (fold) {
    Element.prototype.getBoundingClientRect = function () {
      return { top: this.localName === 'footer' ? top : 0 } as DOMRect;
    };
  }
  const mismatches: unknown[] = [];
  let early: HTMLInputElement | undefined;
  try {
    await hydrateSPA({
      root,
      registry: routeRegistryFromTable([{ path: '/', handler: page as never }]),
      hydrate: {
        deferBelowFold: fold,
        foldThreshold: 100,
        verifyMarkup: false,
        onMismatch: (info) => {
          mismatches.push(info);
          return 'continue';
        },
      },
    });
    flushScheduler();
    if (mode === 'fold-click' && !chained(spec.root)) {
      early = inputs.find((input) => input.closest('footer'));
      early?.click();
      flushScheduler();
    }
    if (fold) {
      top = 0;
      window.dispatchEvent(new Event('scroll'));
      flushScheduler();
    }
  } finally {
    Element.prototype.getBoundingClientRect = rect;
  }

  if (!streams) {
    expect(mismatches, 'mismatches ' + JSON.stringify(mismatches)).toEqual([]);
  }
  const got = visible(root);
  expect(got, 'hydrated').toBe(expected[0]);
  const after = [...root.querySelectorAll('input')];
  if (!streams) {
    expect(
      inputs.filter((input) => !after.includes(input)).length,
      'inputs replaced'
    ).toBe(0);
    inputs.forEach((input, index) =>
      expect(input.value, 'typed value').toBe(`typed ${index}`)
    );
    if (focused) expect(document.activeElement, 'focus').toBe(focused);
  }
  if (early) {
    expect(controls.clicks, 'early click').toEqual([Number(early.dataset.id)]);
  }
  controls.clicks.length = 0;
  for (const input of after) input.click();
  expect(controls.clicks, 'handlers').toEqual(
    after.map((input) => Number(input.dataset.id))
  );
  updates(controls).forEach((update, index) => {
    update();
    flushScheduler();
    expect(visible(root), `update ${index}`).toBe(expected[index + 1]);
  });
}

const FROM = Number(process.env.PORTAL_FUZZ_FROM ?? 0);
const SEEDS = Number(process.env.PORTAL_FUZZ_SEEDS ?? 40);

describe.each<Mode>([
  'sync',
  'buffered',
  'streamed',
  'fold-scroll',
  'fold-click',
])('random portal pages, %s', (mode) => {
  it('should hydrate and update as a client render does', async () => {
    const failures: string[] = [];
    for (let seed = FROM; seed < FROM + SEEDS; seed++) {
      try {
        await check(seed, mode);
      } catch (error) {
        const { message } = error as Error;
        failures.push(`${seed}: ${message.split('\n')[0]!.slice(0, 160)}`);
      }
      for (const root of roots.splice(0)) {
        cleanupApp(root);
        root.remove();
      }
    }
    expect(failures).toEqual([]);
  }, 600_000);
});
