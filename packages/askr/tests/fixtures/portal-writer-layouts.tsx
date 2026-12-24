/**
 * Pages of portal writers laid out differently on the server and in the
 * browser, made from a seed, and a run of one with text typed into every field.
 */
import { vi } from 'vite-plus/test';
import { JSDOM } from 'jsdom';
import { hydrateSPA, cleanupApp } from '../../src/boot';
import { logger } from '../../src/common/logger';
import { reviveDeferredValue } from '../../src/common/deferred-value';
import {
  DefaultPortal,
  Portal,
  definePortal,
  _resetDefaultPortal,
} from '../../src/foundations/structures/portal';
import { defer, Resolve } from '../../src/router/deferred';
import { createRouteRegistry, route } from '../../src/router/route';
import { renderRouteRequest } from '../../src/ssr';
import { routeRegistryFromTable } from '../router-test-utils';
import { flushScheduler } from '../../test-utils/render/test-renderer';

const N1 = definePortal();
const N2 = definePortal();
/** p: <Portal>; n1/n2: definePortal(); dr: DefaultPortal.render; plain: no portal. */
export type Kind = 'p' | 'n1' | 'n2' | 'dr' | 'plain';
/** What precedes the writer. 'wrap' puts it in an <article> of its own. */
export type Sep = 'h3' | 'hr' | 'text' | 'none' | 'wrap';
export type Item = { id: string; kind: Kind; sep: Sep };
export type Zone = {
  tag: 'div' | 'section' | 'footer';
  /** Below the fold: hydrated later with deferBelowFold. */
  below: boolean;
  /** Non-zero: inside a Resolve. */
  late: number;
  items: Item[];
};
export type Spec = { zones: Zone[]; hosts: 'start' | 'end' };
export type Case = {
  server: Spec;
  client: Spec;
  streamed: boolean;
  fold: boolean;
  fail: boolean;
};

let seed = 1;
export const reseed = (value: number) => {
  seed = value;
};
export const rnd = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const pick = <T,>(a: readonly T[]) => a[rnd(a.length)]!;
let counter = 0;
let kindsPool: Kind[] = ['p'];
const item = (): Item => ({
  id: `i${counter++}`,
  kind: pick(kindsPool),
  sep: pick(['h3', 'hr', 'text', 'none', 'none', 'wrap'] as const),
});

function gen(streamed: boolean, fold: boolean): Spec {
  kindsPool = pick([
    ['p'],
    ['p'],
    ['n1'],
    ['n1'],
    ['dr'],
    ['p', 'plain'],
    ['p', 'n1'],
    ['n1', 'n2'],
    ['p', 'n1', 'n2', 'dr', 'plain'],
  ] as Kind[][]);
  const zones: Zone[] = [];
  for (let z = 0, n = 1 + rnd(3); z < n; z++) {
    const below = fold && rnd(2) === 0;
    zones.push({
      tag: below ? 'footer' : pick(['div', 'div', 'section'] as const),
      below,
      late: streamed && rnd(2) === 0 ? z + 1 : 0,
      items: Array.from({ length: rnd(4) }, item),
    });
  }
  return { zones, hosts: pick(['end', 'start'] as const) };
}

function mutate(spec: Spec): Spec {
  const s: Spec = JSON.parse(JSON.stringify(spec));
  for (let m = 0, n = rnd(3) + (rnd(5) ? 1 : 0); m < n; m++) {
    const zone = pick(s.zones);
    const at = rnd(zone.items.length + 1);
    switch (rnd(6)) {
      case 0:
        zone.items.splice(at, 0, item());
        break;
      case 1:
        zone.items.splice(at, 1);
        break;
      case 2:
        zone.items.reverse();
        break;
      case 3:
        if (zone.items[at])
          zone.items[at] = { ...zone.items[at]!, id: `i${counter++}` };
        break;
      case 4: {
        const [moved] = zone.items.splice(at, 1);
        if (moved) pick(s.zones).items.push(moved);
        break;
      }
      case 5: {
        const [moved] = zone.items.splice(at, 1);
        if (moved) zone.items.splice(rnd(zone.items.length + 1), 0, moved);
        break;
      }
    }
  }
  return s;
}

/** The case of run number `run`. Leaves the random state ready to run it. */
export function generate(run: number): Case {
  seed = run * 7919 + 11;
  rnd(3);
  rnd(3);
  counter = 0;
  const streamed = rnd(2) === 0;
  const fold = rnd(2) === 0;
  const fail = fold && rnd(3) === 0;
  const same = rnd(6) === 0;
  const server = gen(streamed, fold);
  const client = same ? server : mutate(server);
  return { server, client, streamed, fold, fail };
}

let isClient = false;
let failures = new Set<number>();
function Fragile({ z }: { z: number }) {
  if (isClient && failures.delete(z)) throw new Error('not yet');
  return <i>ready</i>;
}
function Dr({ input }: { input: unknown }) {
  DefaultPortal.render({ children: input as never });
  return null;
}
function view(it: Item) {
  const input = <input id={it.id} />;
  const writer =
    it.kind === 'p' ? (
      <Portal>{input}</Portal>
    ) : it.kind === 'n1' ? (
      <N1.render>{input}</N1.render>
    ) : it.kind === 'n2' ? (
      <N2.render>{input}</N2.render>
    ) : it.kind === 'dr' ? (
      <Dr input={input} />
    ) : (
      input
    );
  if (it.sep === 'wrap') return <article>{writer}</article>;
  const sep =
    it.sep === 'h3' ? (
      <h3>{it.id}</h3>
    ) : it.sep === 'hr' ? (
      <hr />
    ) : it.sep === 'text' ? (
      `t ${it.id} `
    ) : null;
  return [sep, writer];
}

function page(spec: Spec, data: unknown[]) {
  const used = spec.zones.flatMap((z) => z.items.map((i) => i.kind));
  const hosts = [
    used.some((k) => k === 'p' || k === 'dr') ? (
      <aside>
        <DefaultPortal />
      </aside>
    ) : null,
    <nav>
      <N1 />
    </nav>,
    <menu>
      <N2 />
    </menu>,
  ];
  return (
    <main>
      {spec.hosts === 'start' ? hosts : null}
      {spec.zones.map((z, index) => {
        const body = () => z.items.map(view);
        const Tag = z.tag as 'div';
        return (
          <Tag class={z.below ? 'below' : 'above'} data-z={String(index)}>
            {z.below ? <Fragile z={index} /> : null}
            {z.late ? (
              <Resolve value={data[index] as never} pending={<p>wait</p>}>
                {body as never}
              </Resolve>
            ) : (
              body()
            )}
          </Tag>
        );
      })}
      {spec.hosts === 'end' ? hosts : null}
    </main>
  );
}

async function serve(spec: Spec, client: Spec, streamed: boolean) {
  const release: Array<() => void> = [];
  const data = spec.zones.map(() =>
    defer(new Promise<string>((resolve) => release.push(() => resolve('late'))))
  );
  const registry = createRouteRegistry(() => {
    route('/', () => page(spec, data) as never);
  });
  const result = await renderRouteRequest({ url: '/', registry });
  if (result.kind !== 'render') throw new Error('render');
  while (release.length) release.splice(rnd(release.length), 1)[0]!();
  const html = streamed
    ? await new Response(result.stream).text()
    : (result as { html: string }).html;
  const { document: parsed } = new JSDOM(`<div id="root">${html}</div>`, {
    runScripts: 'dangerously',
  }).window;
  const values = client.zones.map(() =>
    reviveDeferredValue('fulfilled', 'late', undefined)
  );
  return { html: parsed.getElementById('root')!.innerHTML, values };
}

export type Result = {
  /** Fields that hold another field's text: id -> value. */
  moved: Map<string, string>;
  /** The ids rendered, when they are not the client's. */
  content: string | null;
  /** The ids and values after the first hydration, before any activation. */
  first: string;
};

/**
 * Server-render `server`, type `typed <id>` into every field, hydrate `client`,
 * then click each below-fold zone twice in a random order.
 */
export async function run(c: Case): Promise<Result> {
  const rect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    return { top: this.classList.contains('below') ? 1000 : 0 } as DOMRect;
  };
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
  // The setup file fails a test on a framework warning, such as missing keys.
  const logged = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  // A boundary that fails once reports it.
  vi.stubGlobal('reportError', (error: Error) => {
    if (!/not yet/.test(error.message)) throw error;
  });
  const root = document.createElement('div');
  document.body.appendChild(root);
  try {
    _resetDefaultPortal();
    isClient = false;
    failures = new Set();
    const { html, values } = await serve(c.server, c.client, c.streamed);
    root.innerHTML = html;
    delete (globalThis as Record<symbol, unknown>)[
      Symbol.for('__ASKR_EXECUTION_MODEL__')
    ];
    const all = () => Array.from(root.querySelectorAll('input'));
    for (const input of all()) input.value = `typed ${input.id}`;
    isClient = true;
    if (c.fail)
      c.client.zones.forEach((z, i) => {
        if (z.below && rnd(2)) failures.add(i);
      });
    window.history.replaceState({}, '', '/');
    await hydrateSPA({
      root,
      registry: routeRegistryFromTable([
        { path: '/', handler: (() => page(c.client, values)) as never },
      ]),
      hydrate: {
        verifyMarkup: false,
        deferBelowFold: c.fold,
        foldThreshold: 100,
        onMismatch: () => 'continue',
      },
    });
    flushScheduler();
    const moved = new Map<string, string>();
    const check = () => {
      for (const input of all())
        if (input.value && input.value !== `typed ${input.id}`)
          moved.set(input.id, input.value);
    };
    check();
    const first = all()
      .map((i) => `${i.id}=${i.value}`)
      .join(' ');
    const order = Array.from(root.querySelectorAll<HTMLElement>('.below'));
    while (order.length) {
      const el = order.splice(rnd(order.length), 1)[0]!;
      for (let i = 0; i < 2; i++) {
        el.click();
        flushScheduler();
        await Promise.resolve();
        check();
      }
    }
    flushScheduler();
    const want = c.client.zones
      .flatMap((z) => z.items.map((i) => i.id))
      .sort()
      .join();
    const got = all()
      .map((i) => i.id)
      .sort()
      .join();
    cleanupApp(root);
    return {
      moved,
      content: want === got ? null : `want ${want} got ${got}`,
      first,
    };
  } finally {
    root.remove();
    vi.unstubAllGlobals();
    Element.prototype.getBoundingClientRect = rect;
    errors.mockRestore();
    warnings.mockRestore();
    logged.mockRestore();
  }
}
