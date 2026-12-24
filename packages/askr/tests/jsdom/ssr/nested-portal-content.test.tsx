/**
 * Content that portal content writes to a portal is in the server's markup,
 * in the order the browser shows it, and hydration adopts it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { JSDOM } from 'jsdom';
import { cleanupApp, createIsland, hydrateSPA } from '../../../src/boot';
import { state } from '../../../src';
import { reviveDeferredValue } from '../../../src/common/deferred-value';
import { ErrorBoundary } from '../../../src/components';
import type { HydrationMismatchInfo } from '../../../src/common/dom-path';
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
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

let container: HTMLDivElement;
let cleanup: () => void;

beforeEach(() => {
  _resetDefaultPortal();
  ({ container, cleanup } = createTestContainer());
  window.history.replaceState({}, '', '/');
});

afterEach(() => cleanup());

/** The HTML without the scripts and comments that hydration uses. */
function visible(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  const walker = document.createTreeWalker(
    template.content,
    NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_ELEMENT
  );
  const hidden: ChildNode[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as ChildNode;
    if (node.nodeType === 8 || node.nodeName === 'SCRIPT') hidden.push(node);
  }
  for (const node of hidden) node.remove();
  return template.innerHTML;
}

function forgetExecutionModel(): void {
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for('__ASKR_EXECUTION_MODEL__')
  ];
}

function clientMarkup(page: () => unknown): string {
  forgetExecutionModel();
  resetRouteState();
  const root = document.createElement('div');
  document.body.append(root);
  createIsland({ root, component: page as never });
  flushScheduler();
  const html = visible(root.innerHTML);
  cleanupApp(root);
  root.remove();
  _resetDefaultPortal();
  forgetExecutionModel();
  return html;
}

async function hydrate(page: () => unknown) {
  const mismatches: HydrationMismatchInfo[] = [];
  await hydrateSPA({
    root: container,
    registry: routeRegistryFromTable([{ path: '/', handler: page as never }]),
    hydrate: {
      verifyMarkup: false,
      onMismatch: (info) => {
        mismatches.push(info);
        return 'continue';
      },
    },
  });
  flushScheduler();
  return mismatches;
}

const Named = definePortal();
const Other = definePortal();

const outerAndInner = (
  <Portal>
    <u>outer</u>
    <Portal>
      <b>inner</b>
    </Portal>
  </Portal>
);

const pair = (
  <>
    <Portal>
      <u>A</u>
      <Portal>
        <b>a</b>
      </Portal>
    </Portal>
    <Portal>
      <u>B</u>
      <Portal>
        <b>b</b>
      </Portal>
    </Portal>
  </>
);

const layouts: Array<[string, () => unknown]> = [
  [
    'DefaultPortal after the writer',
    () => (
      <main>
        {outerAndInner}
        <DefaultPortal />
      </main>
    ),
  ],
  [
    'DefaultPortal before the writer',
    () => (
      <main>
        <DefaultPortal />
        {outerAndInner}
      </main>
    ),
  ],
  ['the automatic host', () => <main>{outerAndInner}</main>],
  [
    'a portal from definePortal()',
    () => (
      <main>
        <Named.render>
          <u>outer</u>
          <Named.render>
            <b>inner</b>
          </Named.render>
        </Named.render>
        <Named />
      </main>
    ),
  ],
  [
    'three levels',
    () => (
      <main>
        <Portal>
          <u>one</u>
          <Portal>
            <u>two</u>
            <Portal>
              <u>three</u>
            </Portal>
          </Portal>
        </Portal>
      </main>
    ),
  ],
  [
    'two writers before the host, each with an inner one',
    () => (
      <main>
        {pair}
        <DefaultPortal />
      </main>
    ),
  ],
  [
    'two writers after the host, each with an inner one',
    () => (
      <main>
        <DefaultPortal />
        {pair}
      </main>
    ),
  ],
  [
    'two writers with inner ones and the automatic host',
    () => <main>{pair}</main>,
  ],
  [
    'an inner write before the writers beside its writer',
    () => (
      <main>
        <Portal>
          <u>A</u>
          <Portal>
            <b>a</b>
          </Portal>
        </Portal>
        <DefaultPortal />
        <Portal>
          <u>B</u>
        </Portal>
      </main>
    ),
  ],
  [
    'a write from the content of another portal whose host is earlier',
    () => (
      <main>
        <Named />
        <Portal>
          <u>outer</u>
          <Named.render>
            <b>named</b>
          </Named.render>
        </Portal>
        <DefaultPortal />
      </main>
    ),
  ],
  [
    'a write from a host that portal content renders',
    () => (
      <main>
        <Portal>
          <u>outer</u>
          <Other />
        </Portal>
        <Other.render>
          <i>other</i>
          <Portal>
            <b>late</b>
          </Portal>
        </Other.render>
        <DefaultPortal />
      </main>
    ),
  ],
  [
    'writes to two portals from portal content, hosts in either order',
    () => (
      <main>
        <Other />
        <Named.render>
          <u>n</u>
          <Other.render>
            <b>o</b>
            <Named.render>
              <i>n2</i>
            </Named.render>
          </Other.render>
        </Named.render>
        <Other.render>
          <b>o0</b>
        </Other.render>
        <Named />
      </main>
    ),
  ],
  [
    'an empty writer around the inner one',
    () => (
      <main>
        <Portal>
          <Portal>
            <b>inner</b>
          </Portal>
        </Portal>
        <DefaultPortal />
      </main>
    ),
  ],
];

describe('portal content that writes to a portal', () => {
  it.each(layouts)('should render %s as the browser does', (_, page) => {
    expect(visible(renderToStringSync(page as never))).toBe(clientMarkup(page));
  });

  it.each(layouts)('should hydrate %s without a mismatch', async (_, page) => {
    const expected = clientMarkup(page);
    container.innerHTML = renderToStringSync(page as never);
    const before = [...container.querySelectorAll('u, b, i')];

    const mismatches = await hydrate(page);

    expect(mismatches).toEqual([]);
    expect(visible(container.innerHTML)).toBe(expected);
    const after = [...container.querySelectorAll('u, b, i')];
    expect(after).toHaveLength(before.length);
    before.forEach((node, index) => expect(after[index]).toBe(node));
  });

  function Broken(): never {
    throw new Error('inner broke');
  }

  it('should hand a failure of inner content to its own boundary', async () => {
    const page = () => (
      <main>
        <Portal>
          <u>outer</u>
          <ErrorBoundary fallback={<em>failed</em>}>
            <p>kept out</p>
            <Portal>
              <Broken />
            </Portal>
          </ErrorBoundary>
        </Portal>
        <DefaultPortal />
      </main>
    );
    const html = renderToStringSync(page as never);
    expect(visible(html)).toBe(clientMarkup(page));
    expect(visible(html)).toBe('<main><u>outer</u><em>failed</em></main>');

    // As with a writer in the tree, hydration tries the protected content
    // again before it shows the fallback.
    container.innerHTML = html;
    await hydrate(page);
    expect(visible(container.innerHTML)).toBe(visible(html));
  });

  it('should hand a failure of inner content to the outer boundary', () => {
    const page = () => (
      <main>
        <ErrorBoundary fallback={<em>failed</em>}>
          <Portal>
            <u>outer</u>
            <Portal>
              <Broken />
            </Portal>
          </Portal>
        </ErrorBoundary>
        <DefaultPortal />
      </main>
    );
    expect(visible(renderToStringSync(page as never))).toBe(
      '<main><em>failed</em></main>'
    );
  });

  function Nest(props: { depth: number }): unknown {
    return props.depth ? (
      <Portal>
        <i>{props.depth}</i>
        <Nest depth={props.depth - 1} />
      </Portal>
    ) : null;
  }

  it('should render content that writes several levels deep', () => {
    const page = () => <Nest depth={20} />;
    expect(visible(renderToStringSync(page as never))).toBe(clientMarkup(page));
  });

  function Endless(): unknown {
    return (
      <Portal>
        <Endless />
      </Portal>
    );
  }

  it('should refuse content that writes portal content without end', () => {
    expect(() => renderToStringSync(() => (<Endless />) as never)).toThrow(
      /without end/
    );
  });

  it('should still refuse a portal hosted through content it writes', () => {
    const page = () => (
      <main>
        <Named.render>
          <Other.render>
            <Named />
          </Other.render>
          <Other />
        </Named.render>
        <Named />
      </main>
    );
    expect(() => renderToStringSync(page as never)).toThrow(/renders its own/);
  });
});

/** Type into each input, hydrate, and expect the same, untouched elements. */
async function adoptsInputs(page: () => unknown, ids: string[]) {
  const inputs = ids.map((id) =>
    container.querySelector<HTMLInputElement>(`#${id}`)!
  );
  inputs.forEach((input) => (input.value = `typed ${input.id}`));
  const focused = inputs[inputs.length - 1]!;
  focused.focus();

  const mismatches = await hydrate(page);

  expect(mismatches).toEqual([]);
  expect(container.querySelectorAll('input')).toHaveLength(ids.length);
  for (const input of inputs) {
    expect(container.querySelector(`#${input.id}`)).toBe(input);
    expect(input.value).toBe(`typed ${input.id}`);
  }
  expect(document.activeElement).toBe(focused);
}

describe('hydrating inner portal content', () => {
  it('should keep what was typed, at two explicit hosts', async () => {
    const page = () => (
      <main>
        <DefaultPortal />
        <Portal>
          <u>outer</u>
          <Portal>
            <b>inner</b>
          </Portal>
        </Portal>
        <DefaultPortal />
      </main>
    );
    const html = renderToStringSync(page as never);
    expect(visible(html)).toBe(clientMarkup(page));
    container.innerHTML = html;
    expect(await hydrate(page)).toEqual([]);
    expect(visible(container.innerHTML)).toBe(visible(html));
  });

  it('should keep typed values and focus at every level', async () => {
    const page = () => (
      <main>
        <section>
          <DefaultPortal />
        </section>
        <Portal>
          <input id="a" />
          <Portal>
            <input id="b" />
            <Portal>
              <input id="c" />
            </Portal>
          </Portal>
        </Portal>
      </main>
    );
    container.innerHTML = renderToStringSync(page as never);
    await adoptsInputs(page, ['a', 'b', 'c']);
  });

  it.each(['the whole host', 'the writer'])(
    'should adopt it with %s below the fold',
    async (below) => {
      const writer = (
        <Portal>
          <input id="a" />
          <Portal>
            <input id="b" />
          </Portal>
        </Portal>
      );
      const page = () => (
        <main>
          {below === 'the writer' ? <div id="below">{writer}</div> : writer}
          {below === 'the writer' ? (
            <DefaultPortal />
          ) : (
            <div id="below">
              <DefaultPortal />
            </div>
          )}
        </main>
      );
      container.innerHTML = renderToStringSync(page as never);
      const inputs = [...container.querySelectorAll('input')];
      inputs.forEach((input) => (input.value = `typed ${input.id}`));
      const rect = Element.prototype.getBoundingClientRect;
      let top = 1000;
      Element.prototype.getBoundingClientRect = function () {
        return { top: this.id === 'below' ? top : 0 } as DOMRect;
      };
      const expectKept = () => {
        expect([...container.querySelectorAll('input')]).toEqual(inputs);
        inputs.forEach((input) =>
          expect(input.value).toBe(`typed ${input.id}`)
        );
      };
      try {
        await hydrateSPA({
          root: container,
          registry: routeRegistryFromTable([
            { path: '/', handler: page as never },
          ]),
          hydrate: {
            deferBelowFold: true,
            foldThreshold: 100,
            verifyMarkup: false,
          },
        });
        flushScheduler();
        // A host that is wholly below the fold has not mounted yet, so the
        // automatic host stands in for it meanwhile.
        if (below === 'the writer') expectKept();
        top = 0;
        window.dispatchEvent(new Event('scroll'));
        flushScheduler();
        expectKept();
      } finally {
        Element.prototype.getBoundingClientRect = rect;
      }
    }
  );

  const writerBelow = (
    <div id="below">
      <Portal>
        <input id="low" />
        <Portal>
          <input id="low-inner" />
          <Portal>
            <input id="low-innermost" />
          </Portal>
        </Portal>
      </Portal>
    </div>
  );
  const writerAbove = (
    <Portal>
      <input id="high" />
      <Portal>
        <input id="high-inner" />
      </Portal>
    </Portal>
  );

  it.each([
    [
      'waiting writers beside inner content above the fold',
      () => (
        <main>
          {writerAbove}
          {writerBelow}
          <DefaultPortal />
        </main>
      ),
    ],
    [
      'the host before every writer',
      () => (
        <main>
          <DefaultPortal />
          {writerBelow}
          {writerAbove}
        </main>
      ),
    ],
    [
      'an inner writer that alone is below the fold',
      () => (
        <main>
          <Portal>
            <input id="high" />
            <div id="below">
              <Portal>
                <input id="low" />
              </Portal>
            </div>
          </Portal>
          <DefaultPortal />
        </main>
      ),
    ],
  ])('should adopt %s', async (_, page) => {
    container.innerHTML = renderToStringSync(page as never);
    const inputs = [...container.querySelectorAll('input')];
    inputs.forEach((input) => (input.value = `typed ${input.id}`));
    const expectKept = () => {
      expect([...container.querySelectorAll('input')]).toEqual(inputs);
      inputs.forEach((input) => expect(input.value).toBe(`typed ${input.id}`));
    };
    const rect = Element.prototype.getBoundingClientRect;
    let top = 1000;
    Element.prototype.getBoundingClientRect = function () {
      return { top: this.id === 'below' ? top : 0 } as DOMRect;
    };
    try {
      await hydrateSPA({
        root: container,
        registry: routeRegistryFromTable([
          { path: '/', handler: page as never },
        ]),
        hydrate: {
          deferBelowFold: true,
          foldThreshold: 100,
          verifyMarkup: false,
        },
      });
      flushScheduler();
      expectKept();
      top = 0;
      window.dispatchEvent(new Event('scroll'));
      flushScheduler();
      expectKept();
    } finally {
      Element.prototype.getBoundingClientRect = rect;
    }
  });

  it.each(['outer', 'inner'])(
    'should stream and adopt a Resolve around the %s portal',
    async (around) => {
      let release!: () => void;
      const late = defer(
        new Promise<string>((resolve) => {
          release = () => resolve('b');
        })
      );
      const page = (value: typeof late) => () => {
        const inner = (id: string) => (
          <Portal>
            <input id={id} />
          </Portal>
        );
        const outer = (content: unknown) => (
          <Portal>
            <input id="a" />
            {content as never}
          </Portal>
        );
        const wait = (content: (id: string) => unknown) => (
          <Resolve value={value} pending={<p>wait</p>}>
            {(id) => content(id) as never}
          </Resolve>
        );
        return (
          <main>
            {around === 'outer'
              ? wait((id) => outer(inner(id)))
              : outer(wait(inner))}
            <DefaultPortal />
          </main>
        );
      };
      const registry = createRouteRegistry(() => {
        route('/', page(late));
      });
      const result = await renderRouteRequest({ url: '/', registry });
      if (result.kind !== 'render') throw new Error('render');
      release();
      const html = result.stream
        ? await new Response(result.stream).text()
        : result.html!;
      const { document: served } = new JSDOM(`<div id="root">${html}</div>`, {
        runScripts: 'dangerously',
      }).window;
      container.innerHTML = served.getElementById('root')!.innerHTML;
      expect(
        [...container.querySelectorAll('input')].map((input) => input.id).sort()
        // A patch fills its host once, so hydration adds what content wrote.
      ).toEqual(around === 'outer' ? ['a'] : ['a', 'b']);

      expect(container.innerHTML).not.toContain('askr-nested-portals');
      // As on any streamed page, hydration may report what it adds.
      await hydrate(page(reviveDeferredValue('fulfilled', 'b', undefined)));
      expect(
        [...container.querySelectorAll('input')].map((input) => input.id).sort()
      ).toEqual(['a', 'b']);
    }
  );
});

/** Hydrate with `#below` or `footer` below the fold, then reveal it. */
async function hydrateBelowFold(page: () => unknown) {
  const rect = Element.prototype.getBoundingClientRect;
  let top = 1000;
  Element.prototype.getBoundingClientRect = function () {
    return { top: this.localName === 'footer' ? top : 0 } as DOMRect;
  };
  const mismatches: HydrationMismatchInfo[] = [];
  try {
    await hydrateSPA({
      root: container,
      registry: routeRegistryFromTable([{ path: '/', handler: page as never }]),
      hydrate: {
        deferBelowFold: true,
        foldThreshold: 100,
        verifyMarkup: false,
        onMismatch: (info) => {
          mismatches.push(info);
          return 'continue';
        },
      },
    });
    flushScheduler();
    top = 0;
    window.dispatchEvent(new Event('scroll'));
    flushScheduler();
  } finally {
    Element.prototype.getBoundingClientRect = rect;
  }
  return mismatches;
}

/** Type into every input, hydrate with `load`, and expect them all kept. */
async function keepsInputs(load: () => Promise<HydrationMismatchInfo[]>) {
  const inputs = [...container.querySelectorAll('input')];
  inputs.forEach((input, index) => (input.value = `typed ${index}`));
  const focused = inputs[inputs.length - 1]!;
  focused.focus();

  expect(await load()).toEqual([]);

  const after = [...container.querySelectorAll('input')];
  expect(after).toHaveLength(inputs.length);
  after.forEach((input, index) => expect(input).toBe(inputs[index]));
  inputs.forEach((input, index) => expect(input.value).toBe(`typed ${index}`));
  expect(document.activeElement).toBe(focused);
}

describe('portal content below the fold that writes to a portal', () => {
  it.each([
    [
      'a writer whose content is only another writer',
      () => (
        <main>
          <footer>
            <Portal>
              <Portal>
                <input />
              </Portal>
            </Portal>
          </footer>
          <DefaultPortal />
        </main>
      ),
    ],
    [
      'three such levels, with the automatic host',
      () => (
        <main>
          <footer>
            <Portal>
              <Portal>
                <Portal>
                  <input />
                </Portal>
              </Portal>
            </Portal>
          </footer>
        </main>
      ),
    ],
    [
      'a named writer whose content writes to the default portal',
      () => (
        <main>
          <Named />
          <footer>
            <Named.render>
              <Portal>
                <input />
              </Portal>
            </Named.render>
          </footer>
          <DefaultPortal />
        </main>
      ),
    ],
    [
      'named writers inside one another',
      () => (
        <main>
          <footer>
            <Named.render>
              <Named.render>
                <input />
              </Named.render>
            </Named.render>
          </footer>
          <Named />
        </main>
      ),
    ],
    [
      'a writer below the fold in content that waits in turn',
      () => (
        <main>
          <footer>
            <Named.render>
              <footer>
                <Other.render>
                  <Other.render>
                    <input />
                  </Other.render>
                </Other.render>
              </footer>
            </Named.render>
          </footer>
          <Named />
          <Other />
        </main>
      ),
    ],
  ])('should adopt %s', async (_, page) => {
    container.innerHTML = renderToStringSync(page as never);
    await keepsInputs(() => hydrateBelowFold(page));
  });
});

describe('a portal host before the content that writes to it', () => {
  const two = (
    <>
      <Portal key="a">
        <input />
      </Portal>
      <Portal key="b">
        <input />
      </Portal>
    </>
  );

  it.each([
    [
      'two writers in the content of a named portal',
      () => (
        <main>
          <DefaultPortal />
          <Named />
          <Named.render>{two}</Named.render>
        </main>
      ),
    ],
    [
      'two named writers in default content',
      () => (
        <main>
          <Named />
          <Portal>
            <Named.render key="a">
              <input />
            </Named.render>
            <Other.render key="b">
              <input />
            </Other.render>
          </Portal>
          <Other />
          <DefaultPortal />
        </main>
      ),
    ],
    [
      'two named writers in the content of one host before it',
      () => (
        <main>
          <Other />
          <Portal>
            <Two />
          </Portal>
          <DefaultPortal />
        </main>
      ),
    ],
  ])('should adopt %s', async (_, page) => {
    const html = renderToStringSync(page as never);
    expect(visible(html)).toBe(clientMarkup(page));
    container.innerHTML = html;
    await keepsInputs(() => hydrate(page));
  });

  function Writer() {
    Other.render({ children: <input /> });
    return null;
  }

  function Two() {
    return (
      <>
        <Writer />
        <Writer />
      </>
    );
  }
});

/** Portal content `depth` levels deep, through distinct portals. */
function chain(depth: number) {
  const portals = Array.from({ length: depth }, () => definePortal());
  function Level(props: { at: number }): unknown {
    const Here = portals[props.at];
    if (!Here) return <b>end</b>;
    return (
      <>
        <Here.render key="next">
          <Level at={props.at + 1} />
        </Here.render>
        <Here.render key="beside">
          <s />
        </Here.render>
        <Here />
      </>
    );
  }
  return () => (
    <main>
      <Level at={0} />
    </main>
  );
}

describe('deeply nested portal content', () => {
  it('should order it in time that grows with its depth, not doubles', () => {
    const started = performance.now();
    expect(visible(renderToStringSync(chain(30) as never))).toContain('end');
    expect(performance.now() - started).toBeLessThan(20_000);
  });

  it('should render content alternating two portals as deep as the browser', () => {
    function Alternate(props: { depth: number }): unknown {
      if (!props.depth) return <b>end</b>;
      const content = <Alternate depth={props.depth - 1} />;
      return props.depth % 2 ? (
        <Portal>{content}</Portal>
      ) : (
        <Named.render>{content}</Named.render>
      );
    }
    const page = () => (
      <main>
        <Alternate depth={90} />
        <Named />
        <DefaultPortal />
      </main>
    );
    expect(visible(renderToStringSync(page as never))).toBe(clientMarkup(page));
  });
});

describe('streamed portal content that writes to a portal', () => {
  it.each(['before', 'after'])(
    'should leave it for hydration to add, with the host %s the boundary',
    async (side) => {
      let release!: () => void;
      const late = defer(
        new Promise<string>((resolve) => {
          release = () => resolve('b');
        })
      );
      const page = (value: typeof late) => () => (
        <main>
          {side === 'before' ? <DefaultPortal /> : null}
          <Resolve value={value} pending={<p>wait</p>}>
            {() => (
              <Portal>
                <u>outer</u>
                <Portal>
                  <i>inner</i>
                </Portal>
              </Portal>
            )}
          </Resolve>
          {side === 'after' ? <DefaultPortal /> : null}
        </main>
      );
      const registry = createRouteRegistry(() => {
        route('/', page(late));
      });
      const result = await renderRouteRequest({ url: '/', registry });
      if (result.kind !== 'render' || !result.stream) throw new Error('stream');
      release();
      const html = await new Response(result.stream).text();
      const { document: served } = new JSDOM(`<div id="root">${html}</div>`, {
        runScripts: 'dangerously',
      }).window;
      container.innerHTML = served.getElementById('root')!.innerHTML;
      const order = () =>
        [...container.querySelectorAll('u, i')].map((node) => node.textContent);
      expect(order()).toEqual(['outer']);

      await hydrate(page(reviveDeferredValue('fulfilled', 'b', undefined)));

      expect(order()).toEqual(
        side === 'before' ? ['inner', 'outer'] : ['outer', 'inner']
      );
    }
  );
});

describe('an explicit default host that only portal content renders', () => {
  it('should adopt it, two levels into the content of a named portal', async () => {
    const page = () => (
      <main>
        <Named.render>
          <Named.render>
            <DefaultPortal />
          </Named.render>
        </Named.render>
        <Portal>
          <Portal>
            <input />
          </Portal>
        </Portal>
        <Named />
      </main>
    );
    container.innerHTML = renderToStringSync(page as never);
    await keepsInputs(() => hydrate(page));
  });
});

describe('a writer in portal content below the fold, in named markup', () => {
  it('should update after it is shown', async () => {
    let set!: (value: number) => void;
    const value = reviveDeferredValue('fulfilled', 'v', undefined);
    const page = () => {
      const [tick, setTick] = state(0);
      set = setTick;
      return (
        <main>
          <Portal>
            <footer>
              <Named.render>
                <footer>
                  <b>{() => tick()}</b>
                </footer>
              </Named.render>
            </footer>
            <Resolve value={value as never} pending="wait">
              {() => null}
            </Resolve>
          </Portal>
          <Named />
        </main>
      );
    };
    // As the route renderer writes it, where streaming could add more.
    container.innerHTML =
      '<main><!--askr-portal-anchor:0--><!--askr-range-start:s--><!--askr-writer:w1--><footer><b>0</b></footer><!--askr-range-end--></main>' +
      '<!--askr-range-start:s--><!--askr-writer:0--><footer><!--askr-portal-anchor:w1--></footer><!--askr-range-end-->' +
      '<!--askr-nested-portals-->';
    expect(await hydrateBelowFold(page)).toEqual([]);

    set(1);
    flushScheduler();

    expect(container.querySelector('b')!.textContent).toBe('1');
  });
});
describe('two default hosts and a writer in a streamed patch', () => {
  it('should show its content at both', async () => {
    const value = reviveDeferredValue('fulfilled', 'v', undefined);
    const page = () => (
      <main>
        <DefaultPortal />
        <Resolve value={value as never} pending="wait">
          {() => (
            <Portal>
              <Named.render></Named.render>
              <input />
            </Portal>
          )}
        </Resolve>
        <DefaultPortal />
      </main>
    );
    container.innerHTML =
      '<main><!--askr-range-start:s--><!--askr-range-end--><!--askr-portal-anchor:T:0/0-->' +
      '<!--askr-range-start:p--><!--askr-writer:T:0/0--><!--askr-portal-anchor:T:0/w1--><input><!--askr-range-end-->' +
      '<!--askr-range-start:s--><!--askr-range-end--></main>';

    await hydrate(page);

    expect(container.querySelectorAll('input')).toHaveLength(2);
  });
});

describe('portal content that writes more portal content without end', () => {
  function More(props: { count: number; guarded?: boolean }): unknown {
    const write = () => (
      <Portal>
        <More {...props} />
      </Portal>
    );
    return Array.from({ length: props.count }, () =>
      props.guarded ? (
        <ErrorBoundary fallback={<b>failed</b>}>{write()}</ErrorBoundary>
      ) : (
        write()
      )
    );
  }

  it.each([
    ['ten more at each level', { count: 10 }],
    ['two at each level, each in a boundary', { count: 2, guarded: true }],
    ['one at each level, in a boundary', { count: 1, guarded: true }],
  ])(
    'should fail the whole render for %s',
    (_, props) => {
      expect(() =>
        renderToStringSync(() => (
          <main>
            <More {...props} />
          </main>
        ))
      ).toThrow('writes more portal content without end');
    },
    // It takes a second or two, and more on a loaded machine.
    60_000
  );
});

describe('a streamed page with portal content that writes to a portal', () => {
  /**
   * Serve `page` with a pending value, then hydrate it as an application does:
   * with the default options, which compare the markup.
   */
  async function serveAndHydrate(
    page: (value: ReturnType<typeof defer<string>>) => () => unknown
  ): Promise<string> {
    let release!: () => void;
    const late = defer(
      new Promise<string>((resolve) => {
        release = () => resolve('b');
      })
    );
    const registry = createRouteRegistry(() => {
      route('/', page(late) as never);
    });
    const result = await renderRouteRequest({ url: '/', registry });
    if (result.kind !== 'render') throw new Error('render');
    release();
    const html = result.stream
      ? await new Response(result.stream).text()
      : result.html!;
    const { document: served } = new JSDOM(`<div id="root">${html}</div>`, {
      runScripts: 'dangerously',
    }).window;
    container.innerHTML = served.getElementById('root')!.innerHTML;
    container.querySelectorAll('script').forEach((script) => script.remove());
    expect(container.innerHTML).not.toContain('askr-nested-portals');
    const markup = container.innerHTML;
    _resetDefaultPortal();
    resetRouteState();
    const revived = reviveDeferredValue('fulfilled', 'b', undefined);
    await hydrateSPA({
      root: container,
      registry: routeRegistryFromTable([
        { path: '/', handler: page(revived) as never },
      ]),
    });
    flushScheduler();
    return markup;
  }

  const wait = (value: unknown) => (
    <Resolve value={value as never} pending={<p>wait</p>}>
      {(text) => <p>{text as string}</p>}
    </Resolve>
  );

  it('should hydrate', async () => {
    await serveAndHydrate((value) => () => (
      <main>
        <input />
        {wait(value)}
        <Portal>
          <div>
            menu
            <Portal>
              <i>tip</i>
            </Portal>
          </div>
        </Portal>
      </main>
    ));

    expect(container.querySelector('i')!.textContent).toBe('tip');
  });

  it('should hydrate random pages', async () => {
    const failures: string[] = [];
    for (let seed = 0; seed < 60; seed++) {
      let at = seed * 2654435761;
      const random = (below: number) => {
        at = (at + 0x6d2b79f5) | 0;
        const t = Math.imul(at ^ (at >>> 15), 1 | at);
        return ((t ^ (t >>> 14)) >>> 0) % below;
      };
      // Content of the named portal writes only to the default one, so that
      // none renders itself.
      type Spec = [kind: number, children: Spec[]];
      const specs = (depth: number): Spec[] =>
        Array.from({ length: 1 + random(3) }, () => {
          const kind = random(depth > 3 ? 2 : 5);
          return [kind, kind < 2 ? [] : specs(depth + 1)];
        });
      const tree = specs(0);
      const render = (list: Spec[], named: boolean): unknown[] =>
        list.map(([kind, children], key) => {
          if (kind === 0) return <input key={`${key}`} />;
          if (kind === 1) return <b key={`${key}`}>text</b>;
          if (kind === 2) {
            return <div key={`${key}`}>{render(children, named) as never}</div>;
          }
          const inNamed = named || kind === 4;
          const Target = kind === 4 && !named ? Named.render : Portal;
          return (
            <Target key={`${key}`}>{render(children, inNamed) as never}</Target>
          );
        });
      const before = random(2) === 0;
      try {
        await serveAndHydrate((value) => () => (
          <main>
            {before ? wait(value) : null}
            {render(tree, false) as never}
            {before ? null : wait(value)}
            <Named />
          </main>
        ));
      } catch (error) {
        // What hydration adds may fail the later comparison of the client's
        // markup, as on any streamed page. The server's markup must pass.
        const { message } = error as Error;
        if (!message.includes('Server and client markup differ.')) {
          failures.push(`${seed}: ${message.slice(0, 120)}`);
        }
      }
      cleanupApp(container);
      container.innerHTML = '';
    }
    expect(failures).toEqual([]);
  });

  it('should hydrate a buffered page that left content out', async () => {
    // A `Resolve` in nested content that is still pending when the server
    // renders it: the response holds neither a boundary nor the content.
    const served = await serveAndHydrate((value) => () => (
      <main>
        <input />
        <Portal>
          <div>
            menu
            <Portal>{wait(value)}</Portal>
          </div>
        </Portal>
      </main>
    ));

    expect(served).not.toContain('wait');
    expect(container.querySelector('p')!.textContent).toBe('b');
  });
});
