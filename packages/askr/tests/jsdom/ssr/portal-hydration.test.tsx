import { navigate } from '../../../src/router/navigate';
/**
 * Hydration adopts the server's portal content, wherever its host stands, so
 * what the user typed, focused and selected stays.
 */
import { For } from '../../../src/control';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from 'vite-plus/test';
import { JSDOM } from 'jsdom';
import { ErrorBoundary } from '../../../src/components';
import { createIsland, hydrateSPA, cleanupApp } from '../../../src/boot';
import { defineScope, readScope, state } from '../../../src';
import { reviveDeferredValue } from '../../../src/common/deferred-value';
import { logger } from '../../../src/common/logger';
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
import { routeRegistryFromTable } from '../../router-test-utils';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

/** The HTML without the scripts and comments that hydration uses. */
function withoutBookkeeping(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  for (const script of body.querySelectorAll('script')) script.remove();
  const comments = document.createTreeWalker(body, NodeFilter.SHOW_COMMENT);
  const found: Node[] = [];
  while (comments.nextNode()) found.push(comments.currentNode);
  for (const comment of found) comment.parentNode?.removeChild(comment);
  return body.innerHTML;
}

type Page = () => unknown;

let container: HTMLDivElement;
let cleanup: () => void;

beforeEach(() => {
  _resetDefaultPortal();
  ({ container, cleanup } = createTestContainer());
  window.history.replaceState({}, '', '/');
});

afterEach(() => cleanup());

/** Collect the errors that askr reports as uncaught during this test. */
function collectReports(): string[] {
  const reports: string[] = [];
  vi.stubGlobal('reportError', (error: Error) => reports.push(error.message));
  onTestFinished(() => void vi.unstubAllGlobals());
  return reports;
}

function forgetExecutionModel(): void {
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for('__ASKR_EXECUTION_MODEL__')
  ];
}

const field = (id: string) =>
  container.querySelector<HTMLInputElement>(`#${id}`)!;

async function hydrate(
  page: Page,
  options: { verifyMarkup?: boolean } = { verifyMarkup: false }
) {
  const mismatches: HydrationMismatchInfo[] = [];
  await hydrateSPA({
    root: container,
    registry: routeRegistryFromTable([{ path: '/', handler: page as never }]),
    hydrate: {
      verifyMarkup: options.verifyMarkup,
      onMismatch: (info) => {
        mismatches.push(info);
        return 'continue';
      },
    },
  });
  flushScheduler();
  return mismatches;
}

/** Render on the server, use the fields, hydrate, and check they survive. */
async function adopts(page: () => unknown, ids: string[]) {
  container.innerHTML = renderToStringSync(page as never);
  const before = ids.map(field);
  before.forEach((input) => (input.value = `typed ${input.id}`));
  const focused = before[before.length - 1]!;
  focused.focus();
  focused.setSelectionRange(1, 3);

  const mismatches = await hydrate(page);

  ids.forEach((id, index) => {
    expect(field(id)).toBe(before[index]);
    expect(before[index]!.value).toBe(`typed ${id}`);
  });
  expect(document.activeElement).toBe(focused);
  expect([focused.selectionStart, focused.selectionEnd]).toEqual([1, 3]);
  expect(mismatches).toEqual([]);
}

const Named = definePortal();
const Other = definePortal();

const layouts: Array<[string, Page, string[]]> = [
  [
    'a writer in a section before DefaultPortal',
    () => (
      <main>
        <section>
          <Portal>
            <input id="a" />
          </Portal>
        </section>
        <DefaultPortal />
      </main>
    ),
    ['a'],
  ],
  [
    'a writer beside DefaultPortal',
    () => (
      <main>
        <Portal>
          <input id="a" />
        </Portal>
        <DefaultPortal />
        <input id="tail" />
      </main>
    ),
    ['tail', 'a'],
  ],
  [
    'DefaultPortal before its writers',
    () => (
      <main>
        <DefaultPortal />
        <Portal>
          <input id="a" />
        </Portal>
      </main>
    ),
    ['a'],
  ],
  [
    'two writers around the automatic host',
    () => (
      <main>
        <p>x</p>
        <Portal>
          <input id="a" />
        </Portal>
        <Portal>
          <input id="b" />
        </Portal>
      </main>
    ),
    ['b', 'a'],
  ],
  [
    'a named portal with its host after the writer',
    () => (
      <main>
        <Named.render>
          <input id="a" />
        </Named.render>
        <Named />
        <input id="tail" />
      </main>
    ),
    ['tail', 'a'],
  ],
  [
    'a named portal with its host before the writer',
    () => (
      <main>
        <Named />
        <Named.render>
          <input id="a" />
        </Named.render>
      </main>
    ),
    ['a'],
  ],
  [
    'empty hosts before a host with content',
    () => (
      <main>
        <DefaultPortal />
        <Other />
        <Named />
        <input id="tail" />
        <Named.render>
          <input id="a" />
        </Named.render>
      </main>
    ),
    ['tail', 'a'],
  ],
  [
    'a host of a named portal inside default portal content',
    () => (
      <main>
        <Named.render>
          <input id="a" />
        </Named.render>
        <Portal>
          <div>
            <Named />
          </div>
        </Portal>
      </main>
    ),
    ['a'],
  ],
];

describe('hydrating portal content', () => {
  it.each(layouts)('should adopt %s', async (_name, page, ids) => {
    await adopts(page, ids);
  });

  it('should verify the markup of every layout without a report', async () => {
    for (const [, page] of layouts) {
      const made = createTestContainer();
      made.container.innerHTML = renderToStringSync(page as never);
      await expect(
        hydrateSPA({
          root: made.container,
          registry: routeRegistryFromTable([
            { path: '/', handler: page as never },
          ]),
          hydrate: { verifyMarkup: true },
        })
      ).resolves.toBeUndefined();
      made.cleanup();
    }
  });

  it('should report portal content that differs from the server', async () => {
    let tag = 'b';
    const page = () => {
      const Tag = tag as 'b';
      return (
        <main>
          <Portal>
            <Tag>text</Tag>
          </Portal>
        </main>
      );
    };
    container.innerHTML = renderToStringSync(page as never);
    tag = 'i';

    const mismatches = await hydrate(page);

    expect(mismatches.map((info) => info.expected)).toContain('<i>');
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelectorAll('i')).toHaveLength(1);
  });

  it('should leave the following nodes alone when the server had no host', async () => {
    let shown = false;
    const page = () => (
      <main>
        {shown ? <Named /> : null}
        <input id="tail" />
        <Named.render>
          <input id="a" />
        </Named.render>
      </main>
    );
    container.innerHTML = renderToStringSync(page as never);
    const tail = field('tail');
    tail.value = 'typed';
    shown = true;

    await hydrate(page);

    expect(field('tail')).toBe(tail);
    expect(tail.value).toBe('typed');
    expect(field('a').value).toBe('');
  });

  it('should update and remove adopted content with its writer', async () => {
    let set!: (value: number) => void;
    const Writer = () => (
      <Portal>
        <input id="a" />
      </Portal>
    );
    const page = () => {
      const step = state(0);
      set = step.set;
      return <main data-step={step()}>{step() < 2 ? <Writer /> : null}</main>;
    };
    container.innerHTML = renderToStringSync(page as never);
    const input = field('a');
    await hydrate(page);

    set(1);
    flushScheduler();
    expect(field('a')).toBe(input);

    set(2);
    flushScheduler();
    expect(container.querySelector('#a')).toBeNull();
  });

  it('should adopt content next to an ErrorBoundary around another writer', async () => {
    await adopts(
      () => (
        <main>
          <ErrorBoundary fallback={<em>failed</em>}>
            <Portal>
              <input id="a" />
            </Portal>
          </ErrorBoundary>
          <DefaultPortal />
        </main>
      ),
      ['a']
    );
  });

  it('should adopt an island that hydrates portal content', () => {
    const page = () => (
      <main>
        <Portal>
          <input id="a" />
        </Portal>
      </main>
    );
    container.innerHTML = renderToStringSync(page as never);
    const input = field('a');
    input.value = 'typed';
    input.focus();

    // The tests above booted routed apps; a page boots one model.
    forgetExecutionModel();
    createIsland({ root: container, component: page as never, hydrate: true });
    flushScheduler();

    expect(field('a')).toBe(input);
    expect(input.value).toBe('typed');
    expect(document.activeElement).toBe(input);
    forgetExecutionModel();
  });

  it('should adopt a host that hydrates late, below the fold', async () => {
    const page = () => (
      <main>
        <Portal>
          <input id="a" />
        </Portal>
        <div id="below">
          <DefaultPortal />
        </div>
      </main>
    );
    container.innerHTML = renderToStringSync(page as never);
    const input = field('a');
    input.value = 'typed';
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
      top = 0;
      window.dispatchEvent(new Event('scroll'));
      flushScheduler();
    } finally {
      Element.prototype.getBoundingClientRect = rect;
    }

    expect(container.querySelectorAll('#a')).toHaveLength(1);
    expect(field('a')).toBe(input);
    expect(input.value).toBe('typed');
    expect(document.getElementById('below')!.contains(input)).toBe(true);
  });

  it('should not move content to the writer of a streamed boundary', async () => {
    let release!: () => void;
    const data = defer(
      new Promise<string>((resolve) => {
        release = () => resolve('late');
      })
    );
    const writer = (id: string) => (
      <Portal>
        <input id={id} />
      </Portal>
    );
    const registry = createRouteRegistry(() => {
      route('/', () => (
        <main>
          <Resolve value={data} pending={<p>wait</p>}>
            {(id) => writer(id)}
          </Resolve>
          {writer('shell')}
        </main>
      ));
    });
    const result = await renderRouteRequest({ url: '/', registry });
    if (result.kind !== 'render' || !result.stream) throw new Error('stream');
    release();
    const html = await new Response(result.stream).text();
    const { document: served } = new JSDOM(`<div id="root">${html}</div>`, {
      runScripts: 'dangerously',
    }).window;
    container.innerHTML = served.getElementById('root')!.innerHTML;
    field('shell').value = 'typed';

    await hydrate(() => (
      <main>
        {writer('late')}
        {writer('shell')}
      </main>
    ));

    // The server cannot say which writer its one input is from.
    expect(field('late').value).toBe('');
    expect(container.querySelectorAll('input')).toHaveLength(2);
  });
});

describe('hydrating past an ErrorBoundary around a host', () => {
  const Failing = definePortal();
  const Theme = defineScope('none');
  let onClient = false;

  beforeEach(() => {
    onClient = false;
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  function Boom() {
    if (onClient) throw new Error('boom');
    return <i>{readScope(Theme)}</i>;
  }

  const em = () => <em>{readScope(Theme)}</em>;
  const Fallback = () => em();

  async function load(body: () => unknown) {
    const page = () => <Theme value="dark">{body() as never}</Theme>;
    container.innerHTML = renderToStringSync(page as never);
    onClient = true;
    await hydrate(page);
    return withoutBookkeeping(container.innerHTML);
  }

  it.each([
    [
      'a DefaultPortal',
      () => (
        <main>
          <Portal>
            <Boom />
          </Portal>
          <ErrorBoundary fallback={<Fallback />}>
            <DefaultPortal />
          </ErrorBoundary>
          <p>after</p>
        </main>
      ),
    ],
    [
      'a named host',
      () => (
        <main>
          <Failing.render>
            <Boom />
          </Failing.render>
          <ErrorBoundary fallback={<Fallback />}>
            <div>
              <Failing />
            </div>
          </ErrorBoundary>
          <p>after</p>
        </main>
      ),
    ],
    [
      'a host inside a boundary whose fallback holds a host',
      () => (
        <main>
          <Failing.render>
            <Boom />
          </Failing.render>
          <ErrorBoundary fallback={<Fallback />}>
            <ErrorBoundary
              fallback={
                <div>
                  <Failing />
                </div>
              }
            >
              <Failing />
            </ErrorBoundary>
          </ErrorBoundary>
          <p>after</p>
        </main>
      ),
    ],
  ])('should show the fallback around %s', async (_name, body) => {
    expect(await load(body)).toBe('<main><em>dark</em><p>after</p></main>');
  });

  it('should fail hydration once without a boundary', async () => {
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    try {
      await expect(
        load(() => (
          <main>
            <Failing.render>
              <Boom />
            </Failing.render>
            <Failing />
          </main>
        ))
      ).rejects.toThrow('boom');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(reported).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('an empty host on one side only', () => {
  const First = definePortal();
  const Second = definePortal();

  it.each([
    ['only the server renders a named one', First, true],
    ['only the client renders a named one', First, false],
    ['only the server renders DefaultPortal', DefaultPortal, true],
    ['only the client renders DefaultPortal', DefaultPortal, false],
  ])('should not move the others when %s', async (_name, Extra, server) => {
    let extra = server;
    const page = () => (
      <main>
        {extra ? <Extra /> : null}
        <Second />
        <p>after</p>
        <Second.render>
          <button id="a">go</button>
        </Second.render>
      </main>
    );
    container.innerHTML = renderToStringSync(page as never);
    const button = field('a');
    button.focus();
    extra = !server;

    const mismatches = await hydrate(page);

    expect(field('a')).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(mismatches).toEqual([]);
  });
});

describe('an empty host that only the client has, after a closed dialog', () => {
  const Dialog = definePortal();
  const Extra = definePortal();
  const Toast = definePortal();

  it.each([
    ['a named portal', Dialog, () => <Dialog.render>{null}</Dialog.render>],
    ['the default portal', DefaultPortal, () => <Portal>{null}</Portal>],
  ])('should keep the next field, in %s', async (_name, Host, closed) => {
    let client = false;
    const page = () => (
      <main>
        {closed()}
        <Host />
        {client ? <Extra /> : null}
        <Toast />
        <Toast.render>
          <input id="t" />
        </Toast.render>
      </main>
    );
    container.innerHTML = renderToStringSync(page as never);
    client = true;
    const input = field('t');
    input.value = 'typed';
    input.focus();

    const mismatches = await hydrate(page);

    expect(field('t')).toBe(input);
    expect(input.value).toBe('typed');
    expect(document.activeElement).toBe(input);
    expect(mismatches).toEqual([]);
  });
});

describe('hosts that trade places between server and client', () => {
  const Gone = definePortal();
  const Added = definePortal();
  const Used = definePortal();

  it('should keep the field when one host goes and another comes', async () => {
    let client = false;
    const page = () => (
      <main>
        {client ? null : <Gone />}
        <Used />
        {client ? <Added /> : null}
        <Used.render>
          <input id="t" />
        </Used.render>
      </main>
    );
    container.innerHTML = renderToStringSync(page as never);
    client = true;
    const input = field('t');
    input.value = 'typed';
    input.focus();

    const mismatches = await hydrate(page);

    expect(field('t')).toBe(input);
    expect(input.value).toBe('typed');
    expect(document.activeElement).toBe(input);
    expect(mismatches).toEqual([]);
  });
});

describe('writers beside one that a streamed boundary still has to run', () => {
  const Named = definePortal();
  const write = (kind: string, children: unknown) =>
    kind === 'named' ? (
      <Named.render>{children}</Named.render>
    ) : (
      <Portal>{children}</Portal>
    );
  const input = (id: string) => <input id={id} />;

  type Values = Record<'early' | 'late', ReturnType<typeof defer<string>>>;

  /** Stream a page with a settled and a pending value, then load it. */
  async function stream(
    kind: string,
    body: (values: Values, server: boolean) => unknown
  ) {
    let release!: () => void;
    const values: Values = {
      early: defer(Promise.resolve('early')),
      late: defer(
        new Promise<string>((resolve) => {
          release = () => resolve('late');
        })
      ),
    };
    await values.early.promise;
    const page = (v: Values, server: boolean) => () => (
      <main>
        {body(v, server) as never}
        {kind === 'default' ? <DefaultPortal /> : null}
        {kind === 'named' ? <Named /> : null}
      </main>
    );
    const registry = createRouteRegistry(() => {
      route('/', page(values, true));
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
    return page(
      {
        early: reviveDeferredValue('fulfilled', 'early', undefined),
        late: reviveDeferredValue('fulfilled', 'late', undefined),
      },
      false
    );
  }

  const under = (
    kind: string,
    value: Values['early'],
    content: () => unknown
  ) => (
    <Resolve value={value} pending={<p>wait</p>}>
      {() => write(kind, content())}
    </Resolve>
  );

  const typed = (ids: string[]) =>
    ids.map((id) => {
      const element = field(id);
      element.value = `typed ${id}`;
      return element;
    });

  function expectKept(elements: HTMLInputElement[]) {
    for (const element of elements) {
      expect(field(element.id)).toBe(element);
      expect(element.value).toBe(`typed ${element.id}`);
    }
  }

  describe.each(['default', 'auto'])(
    'with one late boundary, %s host',
    (kind) => {
      const fields = (ids: string[]) => (
        <>
          {ids.map((id) => (
            <input key={id} id={id} />
          ))}
        </>
      );
      const late = (values: Values, content: () => unknown) => (
        <Resolve value={values.late} pending={<p>wait</p>}>
          {() => content() as never}
        </Resolve>
      );

      describe.each([
        ['one input', ['a'], ['b']],
        ['several inputs', ['a', 'a2'], ['b', 'b2']],
      ])('and %s', (_name, first, second) => {
        it.each([
          [
            'the writer at the root',
            (values: Values) => late(values, () => write(kind, fields(first))),
            first,
          ],
          [
            'a closed dialog standing before it',
            (values: Values) => (
              <>
                {write(kind, null)}
                {late(values, () => write(kind, fields(first)))}
              </>
            ),
            first,
          ],
          [
            'a closed dialog in the same boundary',
            (values: Values) =>
              late(values, () => (
                <>
                  {write(kind, null)}
                  {write(kind, fields(first))}
                </>
              )),
            first,
          ],
          [
            'two writers in one boundary',
            (values: Values) =>
              late(values, () => (
                <>
                  {write(kind, fields(first))}
                  {write(kind, fields(second))}
                </>
              )),
            [...first, ...second],
          ],
        ])('should keep the text of %s', async (_case, body, ids) => {
          const client = await stream(kind, body);
          const kept = typed(ids);

          const mismatches = await hydrate(client);

          expectKept(kept);
          expect(mismatches).toEqual([]);
        });
      });
    }
  );

  describe('when adopting moves the focused field to another element', () => {
    const late = (values: Values) => (
      <Resolve value={values.late} pending={<p>wait</p>}>
        {() => (
          <Portal>
            <input id="a" />
          </Portal>
        )}
      </Resolve>
    );
    const host = () => (
      <section>
        <DefaultPortal />
        <p />
        <p />
      </section>
    );

    it.each([
      [
        'a host before the writer',
        (v: Values) => (
          <>
            {late(v)}
            {host()}
          </>
        ),
      ],
      [
        'a writer inside an element',
        (v: Values) => (
          <>
            <div>{late(v)}</div>
            {host()}
          </>
        ),
      ],
      [
        'a host after the writer',
        (v: Values) => (
          <>
            {host()}
            {late(v)}
          </>
        ),
      ],
    ])('should keep its focus and text, with %s', async (_name, body) => {
      const client = await stream('auto', body);
      const input = field('a');
      input.value = 'typed';
      input.focus();
      input.setSelectionRange(1, 3);

      await hydrate(client);

      expect(field('a')).toBe(input);
      expect(input.value).toBe('typed');
      expect(document.activeElement).toBe(input);
      expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
    });
  });

  it.each(['default', 'auto'])(
    'should show a late field while a writer below the fold waits, %s host',
    async (kind) => {
      const client = await stream(kind, (values) => (
        <>
          <Resolve value={values.late} pending={<p>wait</p>}>
            {() => (
              <Portal>
                <input id="a" />
              </Portal>
            )}
          </Resolve>
          <footer id="below">
            <Portal>
              <input id="f" />
            </Portal>
          </footer>
        </>
      ));
      const kept = typed(['a', 'f']);
      const rect = Element.prototype.getBoundingClientRect;
      let top = 1000;
      Element.prototype.getBoundingClientRect = function () {
        return { top: this.id === 'below' ? top : 0 } as DOMRect;
      };
      try {
        await hydrateSPA({
          root: container,
          registry: routeRegistryFromTable([
            { path: '/', handler: client as never },
          ]),
          hydrate: {
            deferBelowFold: true,
            foldThreshold: 100,
            verifyMarkup: false,
          },
        });
        flushScheduler();
        expectKept(kept);
        top = 0;
        window.dispatchEvent(new Event('scroll'));
        flushScheduler();
      } finally {
        Element.prototype.getBoundingClientRect = rect;
      }

      expectKept(kept);
      expect(container.querySelectorAll('input')).toHaveLength(2);
    }
  );

  describe.each(['default', 'auto', 'named'])(
    'with a writer below the fold, %s host',
    (kind) => {
      it.each([
        ['with a late boundary', true],
        ['without streaming', false],
      ])(
        'should keep every hydrated writer working %s',
        async (_name, streamed) => {
          const log: string[] = [];
          const form = (name: string) => (
            <form
              onSubmit={(event: Event) => {
                event.preventDefault();
                log.push(`submit ${name}`);
              }}
            >
              <input id={name} onInput={() => log.push(`input ${name}`)} />
              <button
                id={`${name}-go`}
                type="submit"
                onClick={() => log.push(`click ${name}`)}
              >
                go
              </button>
            </form>
          );
          const client = await stream(kind, (values) => (
            <>
              {write(kind, form('eager'))}
              {streamed ? (
                <Resolve value={values.late} pending={<p>wait</p>}>
                  {() => write(kind, form('late'))}
                </Resolve>
              ) : null}
              <footer id="below">{write(kind, form('foot'))}</footer>
            </>
          ));
          const use = (name: string) => {
            log.length = 0;
            field(name).value = 'x';
            field(name).dispatchEvent(new Event('input', { bubbles: true }));
            container.querySelector<HTMLElement>(`#${name}-go`)!.click();
            flushScheduler();
            expect(log).toEqual([
              `input ${name}`,
              `click ${name}`,
              `submit ${name}`,
            ]);
          };
          const shown = streamed ? ['eager', 'late'] : ['eager'];
          const rect = Element.prototype.getBoundingClientRect;
          let top = 1000;
          Element.prototype.getBoundingClientRect = function () {
            return { top: this.id === 'below' ? top : 0 } as DOMRect;
          };
          try {
            await hydrateSPA({
              root: container,
              registry: routeRegistryFromTable([
                { path: '/', handler: client as never },
              ]),
              hydrate: {
                deferBelowFold: true,
                foldThreshold: 100,
                verifyMarkup: false,
              },
            });
            flushScheduler();
            shown.forEach(use);
            top = 0;
            window.dispatchEvent(new Event('scroll'));
            flushScheduler();
          } finally {
            Element.prototype.getBoundingClientRect = rect;
          }

          [...shown, 'foot'].forEach(use);
          expect(container.querySelectorAll('input')).toHaveLength(
            shown.length + 1
          );
        }
      );
    }
  );

  it.each(['default', 'auto'])(
    'should not move typed text between writers that wait below the fold, %s host',
    async (kind) => {
      const client = await stream(kind, (values) => (
        <footer id="below">
          <Resolve value={values.late} pending={<p>wait</p>}>
            {() => (
              <Portal>
                <input id="a" />
              </Portal>
            )}
          </Resolve>
          <Portal>
            <input id="f" />
          </Portal>
        </footer>
      ));
      typed(['a', 'f']);
      const rect = Element.prototype.getBoundingClientRect;
      let top = 1000;
      Element.prototype.getBoundingClientRect = function () {
        return { top: this.id === 'below' ? top : 0 } as DOMRect;
      };
      try {
        await hydrateSPA({
          root: container,
          registry: routeRegistryFromTable([
            { path: '/', handler: client as never },
          ]),
          hydrate: {
            deferBelowFold: true,
            foldThreshold: 100,
            verifyMarkup: false,
          },
        });
        flushScheduler();
        top = 0;
        window.dispatchEvent(new Event('scroll'));
        flushScheduler();
      } finally {
        Element.prototype.getBoundingClientRect = rect;
      }

      for (const id of ['a', 'f']) {
        expect(['', `typed ${id}`]).toContain(field(id).value);
      }
    }
  );

  describe.each(['default', 'auto', 'named'])(
    'in every layout with a %s portal below the fold',
    (kind) => {
      const LAYOUTS = [
        'a waiting writer after',
        'a waiting writer before',
        'an empty waiting writer before',
        'a waiting writer between',
        'only a waiting writer',
        ...(kind === 'auto'
          ? []
          : [
              'the host above',
              'the host above and a waiting writer first',
              'the host below the fold',
            ]),
      ];

      describe.each([
        ['a late boundary', true],
        ['no streaming', false],
      ])('and %s', (_name, streamed) => {
        it.each(LAYOUTS)('should lose nothing with %s', async (layout) => {
          const log: string[] = [];
          const form = (name: string) => (
            <form
              onSubmit={(event: Event) => {
                event.preventDefault();
                log.push('submit');
              }}
            >
              <input id={name} onInput={() => log.push('input')} />
              <button
                id={`${name}-go`}
                type="submit"
                onClick={() => log.push('click')}
              >
                go
              </button>
            </form>
          );
          const host =
            kind === 'default' ? (
              <DefaultPortal />
            ) : kind === 'named' ? (
              <Named />
            ) : null;
          const client = await stream('auto', (values) => {
            const eager = write(kind, form('eager'));
            const late = streamed ? (
              <Resolve value={values.late} pending={<p>wait</p>}>
                {() => write(kind, form('late'))}
              </Resolve>
            ) : null;
            const foot = (
              <footer id="below">{write(kind, form('foot'))}</footer>
            );
            const layouts: Record<string, unknown> = {
              'a waiting writer after': (
                <>
                  {eager}
                  {late}
                  {foot}
                  {host}
                </>
              ),
              'a waiting writer before': (
                <>
                  {foot}
                  {eager}
                  {late}
                  {host}
                </>
              ),
              'an empty waiting writer before': (
                <>
                  <footer id="below">{write(kind, null)}</footer>
                  {eager}
                  {late}
                  {host}
                </>
              ),
              'a waiting writer between': (
                <>
                  {eager}
                  {foot}
                  {late}
                  {host}
                </>
              ),
              'only a waiting writer': (
                <>
                  {foot}
                  {host}
                </>
              ),
              'the host above': (
                <>
                  {host}
                  {eager}
                  {late}
                  {foot}
                </>
              ),
              'the host above and a waiting writer first': (
                <>
                  {host}
                  {foot}
                  {eager}
                  {late}
                </>
              ),
              'the host below the fold': (
                <>
                  {eager}
                  {late}
                  <footer id="below">
                    {write(kind, form('foot'))}
                    {host}
                  </footer>
                </>
              ),
            };
            return layouts[layout] as never;
          });
          const input = (name: string) =>
            container.querySelector<HTMLInputElement>(`#${name}`);
          const served = ['eager', 'late', 'foot'].filter((name) =>
            input(name)
          );
          for (const name of served) input(name)!.value = `typed ${name}`;
          const reacts = (name: string) => {
            const value = input(name)!.value;
            log.length = 0;
            input(name)!.dispatchEvent(new Event('input', { bubbles: true }));
            container.querySelector<HTMLElement>(`#${name}-go`)!.click();
            flushScheduler();
            input(name)!.value = value;
            expect(log).toEqual(['input', 'click', 'submit']);
          };
          // A host below the fold leaves a late boundary's content to be built
          // again.
          const rebuilt =
            kind === 'default' &&
            streamed &&
            layout === 'the host below the fold'
              ? ['late']
              : [];
          // A named portal's only writer is not marked, so while it waits
          // nothing keeps its content.
          const dropped =
            kind === 'named' && layout === 'only a waiting writer';
          const kept = served.filter(
            (name) => !rebuilt.includes(name) && !(dropped && name === 'foot')
          );
          const rect = Element.prototype.getBoundingClientRect;
          let top = 1000;
          Element.prototype.getBoundingClientRect = function () {
            return { top: this.id === 'below' ? top : 0 } as DOMRect;
          };
          try {
            await hydrateSPA({
              root: container,
              registry: routeRegistryFromTable([
                { path: '/', handler: client as never },
              ]),
              hydrate: {
                deferBelowFold: true,
                foldThreshold: 100,
                verifyMarkup: false,
              },
            });
            flushScheduler();
            for (const name of kept) {
              expect(input(name)?.value).toBe(`typed ${name}`);
            }
            // Interacting with waiting content wakes its boundary.
            for (const name of served) {
              if (!(dropped && name === 'foot')) reacts(name);
            }
            top = 0;
            window.dispatchEvent(new Event('scroll'));
            flushScheduler();
          } finally {
            Element.prototype.getBoundingClientRect = rect;
          }

          for (const name of served) reacts(name);
          if (!rebuilt.length) {
            for (const name of kept) {
              expect(input(name)?.value).toBe(`typed ${name}`);
            }
          }
          // The server's page has no late content of a named portal.
          const added =
            kind === 'named' && streamed && layout !== 'only a waiting writer';
          expect(container.querySelectorAll('input')).toHaveLength(
            served.length + (added ? 1 : 0)
          );
          if (added) reacts('late');
        });
      });
    }
  );

  describe('interacting with content of a writer below the fold', () => {
    const Inner = definePortal();
    const rect = Element.prototype.getBoundingClientRect;
    afterEach(() => {
      Element.prototype.getBoundingClientRect = rect;
    });

    async function hydrateFolded(client: () => unknown) {
      Element.prototype.getBoundingClientRect = function () {
        return { top: this.id === 'below' ? 1000 : 0 } as DOMRect;
      };
      await hydrateSPA({
        root: container,
        registry: routeRegistryFromTable([
          { path: '/', handler: client as never },
        ]),
        hydrate: {
          deferBelowFold: true,
          foldThreshold: 100,
          verifyMarkup: false,
        },
      });
      flushScheduler();
    }

    const INTERACTIONS: Array<[string, string, () => void]> = [
      ['a click', 'click', () => element('go').click()],
      [
        'typing',
        'input',
        () => element('f').dispatchEvent(new Event('input', { bubbles: true })),
      ],
      [
        'a key press',
        'keydown',
        () =>
          element('f').dispatchEvent(
            new KeyboardEvent('keydown', { bubbles: true, key: 'a' })
          ),
      ],
      [
        'a submit',
        'submit',
        () =>
          container
            .querySelector('form')!
            .dispatchEvent(
              new SubmitEvent('submit', { bubbles: true, cancelable: true })
            ),
      ],
    ];
    const element = (id: string) =>
      container.querySelector<HTMLElement>(`#${id}`)!;

    describe.each(['default', 'auto', 'named'])('in a %s portal', (kind) => {
      it.each(INTERACTIONS)(
        'should wake the boundary and handle %s once, keeping typed text',
        async (_name, type, interact) => {
          const log: string[] = [];
          const record = (event: Event) => {
            if (event.type === 'submit') event.preventDefault();
            log.push(event.type);
          };
          const client = await stream(kind, () => (
            <footer id="below">
              {kind === 'named' ? write(kind, <p>other</p>) : null}
              {write(
                kind,
                <form onSubmit={record}>
                  <input id="f" onInput={record} onKeyDown={record} />
                  <button id="go" type="button" onClick={record}>
                    go
                  </button>
                </form>
              )}
            </footer>
          ));
          const input = element('f') as HTMLInputElement;
          input.value = 'typed';
          const removed: string[] = [];
          const remove = container.removeEventListener.bind(container);
          await hydrateFolded(client);
          container.removeEventListener = ((name: string, ...rest: [never]) => {
            removed.push(name);
            remove(name, ...rest);
          }) as never;

          interact();
          flushScheduler();

          expect(log).toEqual([type]);
          expect(element('f')).toBe(input);
          expect(input.value).toBe('typed');
          expect(removed).toContain(type);
        }
      );
    });

    it.each(['default', 'auto'])(
      'should wake it from streamed content in the boundary, %s host',
      async (kind) => {
        let clicks = 0;
        const client = await stream(kind, (values) => (
          <footer id="below">
            <Resolve value={values.late} pending={<p>wait</p>}>
              {() => (
                <Portal>
                  <input id="f" />
                  <button id="go" onClick={() => clicks++}>
                    go
                  </button>
                </Portal>
              )}
            </Resolve>
          </footer>
        ));
        const input = element('f') as HTMLInputElement;
        input.value = 'typed';
        input.focus();
        await hydrateFolded(client);

        element('go').click();
        flushScheduler();

        expect(clicks).toBe(1);
        expect(element('f')).toBe(input);
        expect(input.value).toBe('typed');
        expect(document.activeElement).toBe(input);
      }
    );

    it('should wake it from a portal inside the waiting content', async () => {
      let clicks = 0;
      const client = await stream('default', () => (
        <>
          <Inner.render>
            <button id="go" onClick={() => clicks++}>
              go
            </button>
          </Inner.render>
          <footer id="below">
            <Portal>
              <section>
                <Inner />
              </section>
            </Portal>
          </footer>
        </>
      ));
      await hydrateFolded(client);

      element('go').click();
      flushScheduler();

      expect(clicks).toBe(1);
    });

    it('should activate the lone writer of a named portal at once', async () => {
      const kind = 'named';
      let clicks = 0;
      const client = await stream(kind, () => (
        <footer id="below">
          {write(
            kind,
            <button id="go" onClick={() => clicks++}>
              go
            </button>
          )}
        </footer>
      ));
      const button = element('go');

      await hydrateFolded(client);
      button.click();
      flushScheduler();

      expect(element('go')).toBe(button);
      expect(clicks).toBe(1);
    });

    it('should try again when the activation failed', async () => {
      let fails = false;
      let clicks = 0;
      const Fragile = () => {
        if (fails) throw new Error('not yet');
        return <p>ready</p>;
      };
      const client = await stream('default', () => (
        <footer id="below">
          <Fragile />
          <Portal>
            <button id="go" onClick={() => clicks++}>
              go
            </button>
          </Portal>
        </footer>
      ));
      vi.spyOn(console, 'error').mockImplementation(() => {});
      fails = true;
      await hydrateFolded(client);
      const button = element('go');
      button.click();
      flushScheduler();
      expect(element('go')).toBe(button);

      fails = false;
      button.click();
      flushScheduler();

      expect(clicks).toBe(1);
    });
  });

  describe('a named portal whose only writer waits below the fold', () => {
    const Only = definePortal();
    const rect = Element.prototype.getBoundingClientRect;
    let client = false;
    let clicks = 0;
    let mismatches: string[] = [];
    beforeEach(() => {
      client = false;
      clicks = 0;
      mismatches = [];
    });
    afterEach(() => {
      Element.prototype.getBoundingClientRect = rect;
    });

    async function hydrateBelow(
      Page: () => unknown,
      skipSelectors?: string[],
      typed?: () => void
    ) {
      container.innerHTML = renderToStringSync(Page as never);
      typed?.();
      client = true;
      Element.prototype.getBoundingClientRect = function () {
        return {
          top: this.classList.contains('below') ? 1000 : 0,
        } as DOMRect;
      };
      await hydrateSPA({
        root: container,
        registry: routeRegistryFromTable([
          { path: '/', handler: Page as never },
        ]),
        hydrate: {
          deferBelowFold: true,
          foldThreshold: 100,
          skipSelectors,
          verifyMarkup: false,
          onMismatch: (info) => {
            mismatches.push(info.actual);
            return 'continue';
          },
        },
      });
      flushScheduler();
    }

    const reveal = () => {
      Element.prototype.getBoundingClientRect = rect;
      window.dispatchEvent(new Event('scroll'));
      flushScheduler();
    };
    const field = () => (
      <>
        <input id="s" />
        <button id="go" onClick={() => clicks++}>
          go
        </button>
      </>
    );
    const button = () => container.querySelector<HTMLElement>('#go')!;

    it.each([
      ['one boundary', false],
      ['a boundary before its own', true],
    ])(
      'should keep its content and wake it through %s',
      async (_name, other) => {
        const Page = () => (
          <main>
            <Only />
            {other ? <footer class="below">other</footer> : null}
            <footer class="below">
              <Only.render>{field()}</Only.render>
            </footer>
          </main>
        );
        await hydrateBelow(Page);
        const input = container.querySelector<HTMLInputElement>('#s')!;
        expect(input).not.toBeNull();
        input.value = 'typed';

        button().click();
        flushScheduler();

        expect(clicks).toBe(1);
        expect(container.querySelector('#s')).toBe(input);
        expect(input.value).toBe('typed');
        expect(mismatches).toEqual([]);
      }
    );

    it.each([
      ['in one boundary', false],
      ['in boundaries of their own', true],
    ])(
      'should move no text to a writer the server did not have, %s',
      async (_name, apart) => {
        const Form = ({ id }: { id: string }) => (
          <Only.render>
            <input id={id} />
          </Only.render>
        );
        const Page = () => (
          <main>
            <Only />
            {apart ? (
              <>
                {client ? (
                  <footer class="below">
                    <Form id="a" />
                  </footer>
                ) : null}
                <footer class="below">
                  <Form id="b" />
                </footer>
              </>
            ) : (
              <footer class="below">
                {client ? <Form id="a" /> : null}
                <Form id="b" />
              </footer>
            )}
          </main>
        );
        await hydrateBelow(Page, undefined, () => {
          container.querySelector<HTMLInputElement>('#b')!.value = 'typed b';
        });

        reveal();

        for (const input of container.querySelectorAll('input'))
          expect(['', `typed ${input.id}`], input.id).toContain(input.value);
        expect(container.querySelectorAll('input')).toHaveLength(2);
      }
    );

    it.each(['click', 'submit'])(
      'should activate its writer again on a %s after that failed',
      async (type) => {
        let fails = false;
        let submits = 0;
        const Fragile = () => {
          if (client && fails) throw new Error('not yet');
          return <p>ready</p>;
        };
        const Page = () => (
          <main>
            <Only />
            <footer class="below">
              <Fragile />
              <Only.render>
                <form
                  onSubmit={(event: Event) => {
                    event.preventDefault();
                    submits++;
                  }}
                >
                  {field()}
                </form>
              </Only.render>
            </footer>
          </main>
        );
        const reports = collectReports();
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.stubGlobal('reportError', () => {});
        fails = true;
        await hydrateBelow(Page);
        const input = container.querySelector<HTMLInputElement>('#s')!;
        input.value = 'typed';
        fails = false;

        const event = new Event(type, { bubbles: true, cancelable: true });
        (type === 'click' ? button() : input.form!).dispatchEvent(event);
        flushScheduler();

        expect(type === 'click' ? clicks : submits).toBe(1);
        expect(container.querySelector('#s')).toBe(input);
        expect(input.value).toBe('typed');
        expect(reports).toEqual(['not yet']);
        errors.mockRestore();
        vi.unstubAllGlobals();
      }
    );

    it('should reach its writer past a boundary that fails to activate', async () => {
      let fails = false;
      const Fragile = () => {
        if (client && fails) throw new Error('broken');
        return <p>ready</p>;
      };
      const Page = () => (
        <main>
          <Only />
          <footer class="below">
            <Fragile />
          </footer>
          <footer class="below">
            <Only.render>{field()}</Only.render>
          </footer>
        </main>
      );
      const reports = collectReports();
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.stubGlobal('reportError', () => {});
      fails = true;
      await hydrateBelow(Page);

      button().click();
      flushScheduler();

      expect(clicks).toBe(1);
      expect(reports).toEqual(['broken']);
      errors.mockRestore();
      vi.unstubAllGlobals();
    });

    const Broken = () => {
      if (client) throw new Error('broken');
      return <p>ready</p>;
    };

    it('should try the next boundary again after one that fails', async () => {
      let fails = false;
      const Late = () => {
        if (client && fails) throw new Error('not yet');
        return <p>ready</p>;
      };
      const Page = () => (
        <main>
          <Only />
          <footer class="below">
            <Broken />
          </footer>
          <footer class="below">
            <Late />
            <Only.render>{field()}</Only.render>
          </footer>
        </main>
      );
      const reports = collectReports();
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.stubGlobal('reportError', () => {});
      fails = true;
      await hydrateBelow(Page);
      fails = false;

      button().click();
      flushScheduler();

      expect(clicks).toBe(1);
      expect(reports).toEqual(['broken', 'not yet']);
      errors.mockRestore();
      vi.unstubAllGlobals();
    });

    it.each(['a link', 'a submit button'])(
      'should leave %s to the browser when its writer cannot be activated',
      async (kind) => {
        const Page = () => (
          <main>
            <Only />
            <footer class="below">
              <Broken />
              <Only.render>
                <form action="/send">
                  <a id="link" href="#there">
                    there
                  </a>
                  <button id="send">send</button>
                </form>
              </Only.render>
            </footer>
          </main>
        );
        const reports = collectReports();
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.stubGlobal('reportError', () => {});
        await hydrateBelow(Page);
        let sent: SubmitEvent | undefined;
        // Heard before the root hears it. jsdom then sends nothing anywhere.
        const onSubmit = (event: Event) => {
          sent = event as SubmitEvent;
        };
        window.addEventListener('submit', onSubmit, true);
        const target = container.querySelector<HTMLElement>(
          kind === 'a link' ? '#link' : '#send'
        )!;
        const click = new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
        });

        if (kind === 'a link') expect(target.dispatchEvent(click)).toBe(true);
        else {
          target.click();
          expect(sent?.submitter).toBe(target);
          expect(sent?.defaultPrevented).toBe(false);
        }
        window.removeEventListener('submit', onSubmit, true);
        expect(reports).toEqual(['broken']);
        errors.mockRestore();
        vi.unstubAllGlobals();
      }
    );

    const toggles = (
      writers: (shown: () => Record<string, boolean>) => unknown
    ) => {
      return function Page() {
        const [shown, setShown] = state<Record<string, boolean>>({
          host: true,
          own: true,
          other: true,
        });
        const toggle = (name: string) => () =>
          setShown((now) => ({ ...now, [name]: !now[name] }));
        return (
          <main>
            {shown().host ? <Only /> : null}
            {['host', 'own', 'other'].map((name) => (
              <button key={`t-${name}`} id={`t-${name}`} onClick={toggle(name)}>
                {name}
              </button>
            ))}
            {writers(shown)}
          </main>
        );
      };
    };
    const Own = () => <Only.render>{field()}</Only.render>;
    const Still = () => <p>still</p>;
    const toggle = (name: string) => {
      container.querySelector<HTMLElement>(`#t-${name}`)!.click();
      flushScheduler();
    };
    const two = (shown: () => Record<string, boolean>) => [
      shown().own ? (
        <footer key="own" class="below">
          <Own />
        </footer>
      ) : null,
      shown().other ? (
        <aside key="other" class="below">
          <Still />
        </aside>
      ) : null,
    ];
    const count = () => container.querySelectorAll('#s').length;

    it('should remove it when the only waiting boundary is unmounted', async () => {
      await hydrateBelow(
        toggles((shown) =>
          shown().own ? (
            <footer class="below">
              <Own />
            </footer>
          ) : null
        )
      );
      expect(count()).toBe(1);

      toggle('own');

      expect(count()).toBe(0);
      toggle('own');
      expect(count()).toBe(1);
      button().click();
      flushScheduler();
      expect(clicks).toBe(1);
    });

    it('should remove it when a navigation unmounts the boundary', async () => {
      const Shell = ({ own }: { own: boolean }) => (
        <main>
          <Only />
          {own ? (
            <footer class="below">
              <Own />
            </footer>
          ) : (
            <p>next</p>
          )}
        </main>
      );
      const First = () => <Shell own />;
      const table = [
        { path: '/', handler: First },
        { path: '/next', handler: () => <Shell own={false} /> },
      ];
      window.history.replaceState({}, '', '/');
      container.innerHTML = renderToStringSync(First);
      client = true;
      Element.prototype.getBoundingClientRect = function () {
        return {
          top: this.classList.contains('below') ? 1000 : 0,
        } as DOMRect;
      };
      await hydrateSPA({
        root: container,
        registry: routeRegistryFromTable(table),
        hydrate: { deferBelowFold: true, foldThreshold: 100 },
      });
      flushScheduler();
      expect(count()).toBe(1);

      navigate('/next');
      flushScheduler();

      expect(container.textContent).toContain('next');
      expect(count()).toBe(0);
      window.history.replaceState({}, '', '/');
    });

    it('should activate no further than the writer', async () => {
      await hydrateBelow(toggles(two));

      expect(
        container.querySelector('footer')!.hasAttribute('data-skip-hydrate')
      ).toBe(false);
      expect(
        container.querySelector('aside')!.hasAttribute('data-skip-hydrate')
      ).toBe(true);
      toggle('own');
      expect(count()).toBe(0);
    });

    it('should remove it on activation after its boundary is unmounted', async () => {
      await hydrateBelow(toggles(two));

      toggle('own');
      reveal();

      expect(count()).toBe(0);
    });

    it('should not wait for a boundary of static content', async () => {
      await hydrateBelow(
        toggles((shown) => [
          shown().own ? (
            <footer key="own" class="below">
              <Own />
            </footer>
          ) : null,
          <aside key="static" class="below">
            static
          </aside>,
        ])
      );

      toggle('own');

      expect(count()).toBe(0);
    });

    it.each(['host first', 'cleanup'])(
      'should leave nothing after %s',
      async (order) => {
        await hydrateBelow(toggles(two));

        if (order === 'cleanup') cleanupApp(container);
        else {
          toggle('host');
          toggle('own');
          toggle('other');
          reveal();
        }

        expect(count()).toBe(0);
      }
    );

    it('should remove the part of one of several writers with its boundary', async () => {
      await hydrateBelow(
        toggles((shown) => [
          <Only.render key="live">
            <b>live</b>
          </Only.render>,
          ...two(shown),
        ])
      );
      expect(count()).toBe(1);

      toggle('own');

      expect(count()).toBe(0);
      expect(container.querySelector('b')).not.toBeNull();
    });

    it.each(['default', 'named'])(
      'should show the content of a %s writer in a skipped element, inert',
      async (kind) => {
        const Writer = () =>
          kind === 'default' ? (
            <Portal>{field()}</Portal>
          ) : (
            <Only.render>{field()}</Only.render>
          );
        const Page = () => (
          <main>
            {kind === 'default' ? <DefaultPortal /> : <Only />}
            <footer class="skipped">
              <Writer />
            </footer>
          </main>
        );

        await hydrateBelow(Page, ['.skipped']);

        expect(count()).toBe(1);
        button().click();
        flushScheduler();
        expect(clicks).toBe(0);
        expect(mismatches).toEqual([]);
      }
    );

    it('should remove the content of a writer removed inside a dormant element', async () => {
      const Two = definePortal();
      await hydrateBelow(
        toggles((shown) => [
          <Two key="host" />,
          <footer key="own" class="below">
            {shown().own ? <Own /> : null}
          </footer>,
          <aside key="other" class="below">
            <Two.render>
              <b>two</b>
            </Two.render>
          </aside>,
        ])
      );

      toggle('own');

      expect(count()).toBe(0);
      expect(container.querySelector('b')).not.toBeNull();
    });

    it('should remove and report it when no writer comes from any boundary', async () => {
      const Gone = () => (client ? null : <Only.render>{field()}</Only.render>);
      const Page = () => (
        <main>
          <Only />
          <footer class="below">
            <Gone />
          </footer>
        </main>
      );
      await hydrateBelow(Page);
      expect(container.querySelector('#s')).toBeNull();
      expect(mismatches.length).toBeGreaterThan(0);
    });
  });

  describe.each(['the document', 'a shadow root'])(
    'focus that a mount takes while a boundary wakes, in %s',
    (place) => {
      it('should stay where the application put it', async () => {
        const rect = Element.prototype.getBoundingClientRect;
        const holder = document.createElement('div');
        document.body.append(holder);
        const root = document.createElement('div');
        (place === 'a shadow root'
          ? holder.attachShadow({ mode: 'open' })
          : holder
        ).append(root);
        let client = false;
        const Page = () => (
          <main>
            <footer class="below">
              <input id="x" onKeyDown={() => {}} />
              <input
                id="y"
                ref={(element: HTMLInputElement | null) => {
                  if (client) element?.focus();
                }}
              />
            </footer>
          </main>
        );
        root.innerHTML = renderToStringSync(Page);
        client = true;
        Element.prototype.getBoundingClientRect = function () {
          return {
            top: this.classList.contains('below') ? 1000 : 0,
          } as DOMRect;
        };
        try {
          await hydrateSPA({
            root,
            registry: routeRegistryFromTable([{ path: '/', handler: Page }]),
            hydrate: { deferBelowFold: true, foldThreshold: 100 },
          });
          const x = root.querySelector<HTMLInputElement>('#x')!;
          x.focus();

          x.dispatchEvent(
            new KeyboardEvent('keydown', { bubbles: true, key: 'a' })
          );
          flushScheduler();

          expect(
            (root.getRootNode() as Document | ShadowRoot).activeElement
          ).toBe(root.querySelector('#y'));
        } finally {
          Element.prototype.getBoundingClientRect = rect;
          cleanupApp(root);
          holder.remove();
        }
      });
    }
  );

  describe('the work of hydrating many writers', () => {
    const Many = definePortal();
    const rows = (count: number) =>
      Array.from({ length: count }, (_, index) => index);

    it.each([
      [
        '<Portal> writers',
        (count: number) => () => (
          <main>
            {rows(count).map((i) => (
              <Portal key={i}>
                <span>{i}</span>
              </Portal>
            ))}
            <DefaultPortal />
          </main>
        ),
      ],
      [
        'named writers that render null in rows',
        (count: number) => () => (
          <ul>
            <For each={() => rows(count)} by={(i) => i}>
              {(i) => (
                <li key={i}>
                  <Many.render>{i % 2 ? <span>{i}</span> : null}</Many.render>
                </li>
              )}
            </For>
            <Many />
          </ul>
        ),
      ],
      [
        'named writers side by side',
        (count: number) => () => (
          <main>
            {rows(count).map((i) => (
              <Many.render key={i}>
                <span>{i}</span>
              </Many.render>
            ))}
            <Many />
          </main>
        ),
      ],
    ])('should grow in step with the number of %s', async (_name, page) => {
      async function steps(count: number): Promise<number> {
        const Page = page(count);
        const { container: root, cleanup } = createTestContainer();
        root.innerHTML = renderToStringSync(Page);
        const spies = (['nextSibling', 'previousSibling'] as const).map(
          (name) => vi.spyOn(Node.prototype, name, 'get')
        );
        try {
          await hydrateSPA({
            root,
            registry: routeRegistryFromTable([{ path: '/', handler: Page }]),
          });
          flushScheduler();
          return spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
        } finally {
          spies.forEach((spy) => spy.mockRestore());
          cleanup();
        }
      }

      const few = await steps(50);
      const many = await steps(400);

      // Eight times the writers: in step is about 8, quadratic about 64.
      expect(many / few).toBeLessThan(16);
    });
  });

  describe.each(['default', 'named'])('in a %s portal', (kind) => {
    it('should keep the fields of settled writers around the late one', async () => {
      const client = await stream(kind, (values) => (
        <>
          {under(kind, values.early, () => input('early'))}
          {write(kind, input('shell'))}
          {under(kind, values.late, () => input('late'))}
          {write(kind, input('last'))}
        </>
      ));
      const kept = typed(['early', 'shell', 'last']);
      kept[0].focus();

      const mismatches = await hydrate(client);

      expectKept(kept);
      expect(document.activeElement).toBe(kept[0]);
      expect(field('late').value).toBe('');
      expect(mismatches).toEqual([]);
    });

    it('should keep the shell and settled fields before the late one', async () => {
      const client = await stream(kind, (values) => (
        <>
          {write(kind, input('shell'))}
          {under(kind, values.early, () => input('early'))}
          {under(kind, values.late, () => input('late'))}
        </>
      ));
      const kept = typed(['shell', 'early']);

      const mismatches = await hydrate(client);

      expectKept(kept);
      expect(field('late').value).toBe('');
      expect(mismatches).toEqual([]);
    });

    // The server streams default-portal content into the page where its writer
    // stands, not into the host.
    it.runIf(kind === 'default').each([
      ['one late writer', ['late'], null],
      ['two late writers', ['late', 'late'], null],
      ['a late writer before a shell writer', ['late'], 'shell'],
    ])('should adopt the streamed content of %s', async (_n, late, shell) => {
      const ids = late.map((id, i) => (id ? `${id}${i}` : null));
      const client = await stream(kind, (values) => (
        <>
          {under(kind, values.late, () => (ids[0] ? input(ids[0]) : null))}
          {ids.length > 1
            ? under(kind, values.late, () => (ids[1] ? input(ids[1]) : null))
            : null}
          {shell ? write(kind, input(shell)) : null}
        </>
      ));
      const kept = typed(
        [...ids, shell].filter((id): id is string => id !== null)
      );
      kept[0].focus();

      const mismatches = await hydrate(client);

      expectKept(kept);
      if (kind === 'named') expect(field('early').value).toBe('');
      expect(document.activeElement).toBe(kept[0]);
      expect(mismatches).toEqual([]);
    });

    // Where nothing says for certain which nodes are a writer's, typed text
    // must not move: the writer builds its content anew.
    it.runIf(kind === 'default').each([
      [
        'page content separates the streamed content from the host',
        (values: Values) => (
          <>
            {under(kind, values.early, () => (
              <>
                {input('e1')}
                {input('e2')}
              </>
            ))}
            {under(kind, values.late, () => input('a'))}
            <hr />
          </>
        ),
        ['e1', 'e2', 'a'],
      ],
      [
        'a late writer renders nothing',
        (values: Values) => (
          <>
            {under(kind, values.late, () => null)}
            {under(kind, values.late, () => input('a'))}
          </>
        ),
        ['a'],
      ],
      [
        'one streamed content is out of sight of the host',
        (values: Values) => (
          <>
            <div>{under(kind, values.late, () => input('a'))}</div>
            {under(kind, values.late, () => input('b'))}
          </>
        ),
        ['a', 'b'],
      ],
      [
        'a boundary stands inside another',
        (values: Values) => (
          <Resolve value={values.late} pending={<p>wait</p>}>
            {() => (
              <>
                {write(kind, input('a'))}
                {under(kind, values.late, () => input('b'))}
              </>
            )}
          </Resolve>
        ),
        ['a', 'b'],
      ],
    ])('should move no text when %s', async (_n, body, ids) => {
      const client = await stream(kind, body);
      typed(ids);

      await hydrate(client);

      for (const id of ids) {
        expect(['', `typed ${id}`]).toContain(field(id).value);
      }
    });

    it.runIf(kind === 'default')(
      'should move no text when only the server has a late writer',
      async () => {
        const client = await stream(kind, (values, server) => (
          <>
            {server ? under(kind, values.late, () => input('gone')) : null}
            {under(kind, values.late, () => input('a'))}
          </>
        ));
        typed(['gone', 'a']);

        await hydrate(client);

        expect(['', 'typed a']).toContain(field('a').value);
      }
    );

    it.runIf(kind === 'default')(
      'should leave page content before the host its own',
      async () => {
        const client = await stream(kind, (values) => (
          <>
            {under(kind, values.late, () => input('a'))}
            <p>x</p>
          </>
        ));
        const kept = typed(['a']);

        const mismatches = await hydrate(client);

        expectKept(kept);
        if (kind === 'named') expect(field('early').value).toBe('');
        expect(mismatches).toEqual([]);
      }
    );

    it.runIf(kind === 'named')(
      'should leave streamed default content to the default portal',
      async () => {
        const client = await stream(kind, (values) => (
          <>
            <Resolve value={values.late} pending={<p>wait</p>}>
              {() => <Portal>{input('other')}</Portal>}
            </Resolve>
            {under(kind, values.late, () => input('late'))}
          </>
        ));
        typed(['other']);

        await hydrate(client);

        expect(field('late').value).toBe('');
      }
    );

    it('should report a settled writer that differs beside a late one', async () => {
      const client = await stream(kind, (values, server) => (
        <>
          {write(kind, server ? <b>server</b> : <i>client</i>)}
          {under(kind, values.late, () => input('late'))}
        </>
      ));

      const mismatches = await hydrate(client);

      expect(mismatches.map((m) => `${m.expected} ${m.actual}`)).toHaveLength(
        1
      );
      expect(container.querySelector('b')).toBeNull();
      expect(container.querySelectorAll('i')).toHaveLength(1);
    });

    it('should report, and move no text, when only the client has a writer', async () => {
      const client = await stream(kind, (values, server) => (
        <>
          {server ? null : write(kind, input('extra'))}
          {under(kind, values.early, () => input('early'))}
          {under(kind, values.late, () => (
            <p id="done">done</p>
          ))}
        </>
      ));
      typed(['early']);

      const mismatches = await hydrate(client);

      expect(field('extra').value).toBe('');
      expect(field('early').value).toBe('');
      expect(mismatches).not.toEqual([]);
    });
  });
});

describe('content that a streamed boundary writes into a portal', () => {
  const Named = definePortal();

  it.each(['default', 'named'])(
    'should be built without a report, keeping the shell field, in a %s portal',
    async (kind) => {
      let release!: () => void;
      const data = defer(
        new Promise<string>((resolve) => {
          release = () => resolve('late');
        })
      );
      const writer = (id: string) =>
        kind === 'default' ? (
          <Portal>
            <input id={id} />
          </Portal>
        ) : (
          <Named.render>
            <input id={id} />
          </Named.render>
        );
      const page = (value: typeof data) => () => (
        <main>
          <Resolve value={value} pending={<p>wait</p>}>
            {(id) => writer(id)}
          </Resolve>
          {writer('shell')}
          {kind === 'default' ? <DefaultPortal /> : <Named />}
        </main>
      );
      const registry = createRouteRegistry(() => {
        route('/', page(data));
      });
      const result = await renderRouteRequest({ url: '/', registry });
      if (result.kind !== 'render' || !result.stream) throw new Error('stream');
      release();
      const html = await new Response(result.stream).text();
      const { document: served } = new JSDOM(`<div id="root">${html}</div>`, {
        runScripts: 'dangerously',
      }).window;
      container.innerHTML = served.getElementById('root')!.innerHTML;
      const shell = field('shell');
      shell.value = 'typed';
      shell.focus();

      const mismatches = await hydrate(
        page(reviveDeferredValue('fulfilled', 'late', undefined))
      );

      expect(field('shell')).toBe(shell);
      expect(shell.value).toBe('typed');
      expect(document.activeElement).toBe(shell);
      expect(field('late').value).toBe('');
      expect(mismatches).toEqual([]);
    }
  );
});

describe('writers that differ between the server and the browser', () => {
  const Named = definePortal();

  async function served(
    page: (server: boolean, data: unknown) => unknown,
    streamed: boolean
  ) {
    let release!: () => void;
    const data = defer(
      new Promise<string>((resolve) => {
        release = () => resolve('late');
      })
    );
    const registry = createRouteRegistry(() => {
      route('/', () => page(true, data) as never);
    });
    const result = await renderRouteRequest({ url: '/', registry });
    if (result.kind !== 'render') throw new Error('render');
    release();
    const html = streamed
      ? await new Response(result.stream).text()
      : (result as { html: string }).html;
    const { document: parsed } = new JSDOM(`<div id="root">${html}</div>`, {
      runScripts: 'dangerously',
    }).window;
    container.innerHTML = parsed.getElementById('root')!.innerHTML;
    const value = reviveDeferredValue('fulfilled', 'late', undefined);
    return () => page(false, value);
  }

  const form = (kind: string, id: string) =>
    kind === 'named' ? (
      <Named.render>
        <input id={id} />
      </Named.render>
    ) : (
      <Portal>
        <input id={id} />
      </Portal>
    );
  const host = (kind: string) => (kind === 'named' ? <Named /> : null);
  const typeEvery = () => {
    for (const input of container.querySelectorAll('input'))
      input.value = `typed ${input.id}`;
  };
  /** A field may lose its text, but never shows another field's. */
  const expectNothingMoved = () => {
    for (const input of container.querySelectorAll('input'))
      expect(['', `typed ${input.id}`], input.id).toContain(input.value);
  };

  const between: Record<string, (id: string) => unknown> = {
    'a heading': (id) => <h3>{id}</h3>,
    'a rule': () => <hr />,
    text: () => 'and ',
    nothing: () => null,
  };

  async function change(
    kind: string,
    separator: string,
    server: string[],
    browser: string[],
    streamed: boolean
  ) {
    const client = await served(
      (onServer, data) => (
        <main>
          <div>
            {(onServer ? server : browser).map((id) => [
              between[separator]!(id),
              form(kind, id),
            ])}
          </div>
          {streamed ? (
            <Resolve value={data as never} pending={<p>wait</p>}>
              {() => <p>late</p>}
            </Resolve>
          ) : null}
          {host(kind)}
        </main>
      ),
      streamed
    );
    typeEvery();

    await hydrate(client);

    expectNothingMoved();
    expect(
      Array.from(container.querySelectorAll('input'), (input) => input.id)
    ).toEqual(browser);
  }

  describe.each(['default', 'named'])('in a %s portal', (kind) => {
    describe.each([
      ['buffered', false],
      ['streamed', true],
    ])('%s', (_mode, streamed) => {
      it.each(Object.keys(between))(
        'should move no text between writers with %s between them',
        async (separator) => {
          for (const [server, browser] of [
            ['ab', 'b'],
            ['ab', 'a'],
            ['abc', 'ac'],
            ['b', 'ab'],
            ['a', 'ab'],
            ['ac', 'abc'],
            ['ab', 'c'],
          ]) {
            cleanupApp(container);
            _resetDefaultPortal();
            await change(
              kind,
              separator,
              [...server!],
              [...browser!],
              streamed
            );
          }
        }
      );

      it('should move no text for random writers', async () => {
        let seed = 7;
        const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
        const pick = () => [...'abcd'].filter(() => random() < 0.5);
        const separators = Object.keys(between);
        for (let round = 0; round < 60;) {
          const server = pick();
          const browser = pick();
          // Writers have no names of their own: as many others in their
          // places look the same.
          if (server.length === browser.length && `${server}` !== `${browser}`)
            continue;
          round++;
          const separator = separators[Math.floor(random() * 4)]!;
          cleanupApp(container);
          _resetDefaultPortal();
          await change(kind, separator, server, browser, streamed);
        }
      });
    });

    it.each([
      ['only the server has', true],
      ['only the browser has', false],
    ])(
      'should move no text when %s a writer elsewhere',
      async (_name, onServer) => {
        const client = await served(
          (server) => (
            <main>
              <header>{form(kind, 'a')}</header>
              <nav>{server === onServer ? form(kind, 'other') : null}</nav>
              <footer>{form(kind, 'b')}</footer>
              {host(kind)}
            </main>
          ),
          false
        );
        typeEvery();

        await hydrate(client);

        expectNothingMoved();
      }
    );

    it('should move no text between elements of one tag', async () => {
      const client = await served(
        (server) => (
          <main>
            {(server ? ['gone', 'kept'] : ['kept']).map((id) => (
              <section key={id}>{form(kind, id)}</section>
            ))}
            <footer>{form(kind, 'foot')}</footer>
            {host(kind)}
          </main>
        ),
        false
      );
      typeEvery();

      await hydrate(client);

      expectNothingMoved();
    });
  });

  it('should move no text into streamed content', async () => {
    const client = await served(
      (server, data) => (
        <main>
          <header>
            <Resolve value={data as never} pending={<p>wait</p>}>
              {() => form('default', 'late')}
            </Resolve>
          </header>
          <nav>{server ? form('default', 'gone') : null}</nav>
          <footer>{form('default', 'shell')}</footer>
        </main>
      ),
      true
    );
    typeEvery();

    await hydrate(client);

    expectNothingMoved();
    expect(container.querySelector('#gone')).toBeNull();
  });
});
