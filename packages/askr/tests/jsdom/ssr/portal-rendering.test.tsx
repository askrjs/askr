import { allowFrameworkWarnings } from '../../setup-env';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { ErrorBoundary } from '@askrjs/askr/components';
import { state } from '../../../src';
import { For } from '../../../src/control';
import {
  DefaultPortal,
  Portal,
  _resetDefaultPortal,
  definePortal,
} from '../../../src/foundations/structures/portal';
import { hydrateSPA } from '../../../src/boot';
import { renderRouteRequest, renderToStringSync } from '../../../src/ssr';
import { createRouteRegistry, route } from '../../../src/router/route';
import { cleanupApp, createIsland, createSPA } from '../../../src/boot';
import { logger } from '../../../src/common/logger';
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

describe('SSR portal rendering', () => {
  beforeEach(() => {
    _resetDefaultPortal();
  });

  afterEach(() => {
    _resetDefaultPortal();
  });

  it('should render default portal content at an explicit host after its writer', () => {
    const html = renderToStringSync(() => (
      <main>
        <Portal>
          <div class="overlay">{'Portalled'}</div>
        </Portal>
        <DefaultPortal />
      </main>
    ));

    expect(html).toBe(
      '<main><!--askr-portal-anchor:0--><!--askr-range-start--><div class="overlay">Portalled</div><!--askr-range-end--></main>'
    );
  });

  it('should render default portal content at an explicit host before its writer', () => {
    const html = renderToStringSync(() => (
      <main>
        <DefaultPortal />
        <span>{'middle'}</span>
        <Portal>
          <div class="overlay">{'Portalled'}</div>
        </Portal>
      </main>
    ));

    expect(html).toBe(
      '<main><!--askr-range-start--><div class="overlay">Portalled</div><!--askr-range-end--><span>middle</span><!--askr-portal-anchor:1--></main>'
    );
  });

  it('should render all default portal writers in source order', () => {
    const html = renderToStringSync(() => (
      <main>
        <DefaultPortal />
        <Portal>
          <i>{'first'}</i>
        </Portal>
        <Portal>
          <b>{'second'}</b>
        </Portal>
      </main>
    ));

    expect(html).toBe(
      '<main><!--askr-range-start:s--><!--askr-writer:1--><i>first</i><!--askr-writer:2--><b>second</b><!--askr-range-end--><!--askr-portal-anchor:1--><!--askr-portal-anchor:2--></main>'
    );
  });

  it('should render default portal content at the automatic host', () => {
    const html = renderToStringSync(() => (
      <main>
        <Portal>
          <div class="overlay">{'Portalled'}</div>
        </Portal>
      </main>
    ));

    expect(html).toBe(
      '<main><!--askr-portal-anchor:0--></main><!--askr-range-start--><div class="overlay">Portalled</div><!--askr-range-end-->'
    );
  });

  it('should insert portal HTML containing replacement tokens verbatim', () => {
    const html = renderToStringSync(() => (
      <main>
        <Portal>
          <div>{"cash $& $1 $$ $` $'"}</div>
        </Portal>
        <DefaultPortal />
      </main>
    ));

    expect(html).toBe(
      "<main><!--askr-portal-anchor:0--><!--askr-range-start--><div>cash $&amp; $1 $$ $` $'</div><!--askr-range-end--></main>"
    );
  });

  describe('inside an ErrorBoundary that renders its fallback', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    function Failure(): never {
      throw new Error('ssr failure');
    }

    it('should not emit default portal content written by the failed subtree', () => {
      const html = renderToStringSync(() => (
        <main>
          <DefaultPortal />
          <ErrorBoundary fallback={<p>{'fallback'}</p>}>
            <Portal>
              <aside>{'leaked'}</aside>
            </Portal>
            <Failure />
          </ErrorBoundary>
        </main>
      ));

      expect(html).not.toContain('leaked');
      expect(html).toContain('<p>fallback</p>');
    });

    it('should keep an earlier write from outside the boundary', () => {
      const html = renderToStringSync(() => (
        <main>
          <DefaultPortal />
          <Portal>
            <aside>{'outer'}</aside>
          </Portal>
          <ErrorBoundary fallback={<p>{'fallback'}</p>}>
            <Portal>
              <aside>{'leaked'}</aside>
            </Portal>
            <Failure />
          </ErrorBoundary>
        </main>
      ));

      expect(html).not.toContain('leaked');
      expect(html).toContain('<aside>outer</aside>');
    });

    it('should not emit named portal content written by the failed subtree', () => {
      const Overlay = definePortal();
      const Writer = () =>
        Overlay.render({ children: <aside>{'leaked'}</aside> });
      const html = renderToStringSync(() => (
        <main>
          <Overlay />
          <ErrorBoundary fallback={<p>{'fallback'}</p>}>
            <Writer />
            <Failure />
          </ErrorBoundary>
        </main>
      ));

      expect(html).not.toContain('leaked');
    });

    it('should keep the portal claimed when the failed subtree held the only explicit host', () => {
      // Matches the client: a host replaced by a fallback keeps the portal
      // claimed, so content does not move to the automatic host.
      const html = renderToStringSync(() => (
        <main>
          <Portal>
            <aside>{'content'}</aside>
          </Portal>
          <ErrorBoundary fallback={<p>{'fallback'}</p>}>
            <DefaultPortal />
            <Failure />
          </ErrorBoundary>
        </main>
      ));

      expect(html).toContain('<p>fallback</p>');
      expect(html).not.toContain('content');
    });
  });

  it('should render a defined portal independent of host evaluation order', () => {
    const EarlyHost = definePortal();
    const LateHost = definePortal();
    const EarlyWriter = () =>
      EarlyHost.render({ children: <strong>{'early-host'}</strong> });
    const LateWriter = () =>
      LateHost.render({ children: <strong>{'late-host'}</strong> });

    const hostBeforeWriter = renderToStringSync(() => (
      <main>
        <EarlyHost />
        <EarlyWriter />
      </main>
    ));
    const writerBeforeHost = renderToStringSync(() => (
      <main>
        <LateWriter />
        <LateHost />
      </main>
    ));

    expect(hostBeforeWriter).toBe(
      '<main><!--askr-range-start--><strong>early-host</strong><!--askr-range-end--></main>'
    );
    expect(writerBeforeHost).toBe(
      '<main><!--askr-range-start--><strong>late-host</strong><!--askr-range-end--></main>'
    );
  });

  it('should render every defined-portal writer in source order', () => {
    const Overlay = definePortal();
    const FirstWriter = () => Overlay.render({ children: <i>{'first'}</i> });
    const SecondWriter = () => Overlay.render({ children: <b>{'second'}</b> });

    const html = renderToStringSync(() => (
      <main>
        <Overlay />
        <FirstWriter />
        <SecondWriter />
      </main>
    ));

    expect(html).toBe(
      '<main><!--askr-range-start:s--><!--askr-writer:w0--><i>first</i><!--askr-writer:w1--><b>second</b><!--askr-range-end--><!--askr-portal-anchor:w0--><!--askr-portal-anchor:w1--></main>'
    );
  });

  it('should collect nested writers while resolving portal content', () => {
    const Outer = definePortal();
    const Inner = definePortal();
    const InnerWriter = () => Inner.render({ children: <em>{'nested'}</em> });
    const OuterWriter = () =>
      Outer.render({
        children: (
          <section>
            <InnerWriter />
            <Inner />
          </section>
        ),
      });

    const html = renderToStringSync(() => (
      <main>
        <Outer />
        <OuterWriter />
      </main>
    ));

    expect(html).toBe(
      '<main><!--askr-range-start--><section><!--askr-range-start--><em>nested</em><!--askr-range-end--></section><!--askr-range-end--></main><!--askr-nested-portals-->'
    );
  });

  it('should isolate defined portal state between server render roots', () => {
    const OverlayPortal = definePortal();
    const Writer = () =>
      OverlayPortal.render({ children: <strong>{'first'}</strong> });

    const first = renderToStringSync(() => (
      <main>
        <Writer />
        <OverlayPortal />
      </main>
    ));
    const second = renderToStringSync(() => (
      <main>
        <OverlayPortal />
      </main>
    ));

    expect(first).toBe(
      '<main><!--askr-range-start--><strong>first</strong><!--askr-range-end--></main>'
    );
    expect(second).toBe(
      '<main><!--askr-range-start--><!--askr-range-end--></main>'
    );
  });

  it('should hydrate server-rendered default portal content', async () => {
    const { container, cleanup } = createTestContainer();
    let clicks = 0;
    const Page = () => (
      <main>
        <Portal>
          <button id="portal-action" onClick={() => (clicks += 1)}>
            {'act'}
          </button>
        </Portal>
        <DefaultPortal />
      </main>
    );
    const registry = routeRegistryFromTable([{ path: '/', handler: Page }]);

    try {
      container.innerHTML = renderToStringSync(Page);
      await hydrateSPA({ root: container, registry });
      flushScheduler();

      const button = container.querySelector(
        '#portal-action'
      ) as HTMLButtonElement;
      expect(button).not.toBeNull();
      button.click();
      expect(clicks).toBe(1);
    } finally {
      cleanup();
    }
  });

  it('should hydrate every writer when the host appears between writers', async () => {
    const Overlay = definePortal();
    let setSecond!: (value: string) => void;
    const FirstWriter = () =>
      Overlay.render({ children: <i data-layer="first">{'first'}</i> });
    const SecondWriter = () => {
      const label = state('second');
      setSecond = label.set;
      return Overlay.render({
        children: <b data-layer="second">{label()}</b>,
      });
    };
    const Page = () => (
      <main>
        <FirstWriter />
        <Overlay />
        <SecondWriter />
      </main>
    );
    const { container, cleanup } = createTestContainer();
    const registry = routeRegistryFromTable([{ path: '/', handler: Page }]);

    try {
      container.innerHTML = renderToStringSync(Page);
      const first = container.querySelector('[data-layer="first"]');
      const second = container.querySelector('[data-layer="second"]');
      await hydrateSPA({
        root: container,
        registry,
        hydrate: { verifyMarkup: true },
      });
      flushScheduler();

      expect(container.querySelector('[data-layer="first"]')).toBe(first);
      expect(container.querySelector('[data-layer="second"]')).toBe(second);
      setSecond('updated');
      flushScheduler();
      expect(container.querySelector('[data-layer="first"]')).toBe(first);
      expect(second?.textContent).toBe('updated');
    } finally {
      cleanup();
    }
  });

  it('should adopt keyed portal host content across SSR and hydration', async () => {
    const Overlay = definePortal();
    let clicks = 0;
    const Writer = () =>
      Overlay.render({
        children: (
          <button data-portal-action={'true'} onClick={() => (clicks += 1)}>
            {'act'}
          </button>
        ),
      });
    const Page = () => (
      <main>
        <Writer />
        <Overlay key={'overlay'} />
      </main>
    );
    const { container, cleanup } = createTestContainer();
    const registry = routeRegistryFromTable([{ path: '/', handler: Page }]);
    try {
      container.innerHTML = renderToStringSync(Page);
      const serverButton = container.querySelector('[data-portal-action]');
      expect(serverButton).not.toBeNull();

      await hydrateSPA({
        root: container,
        registry,
        hydrate: { verifyMarkup: true },
      });
      flushScheduler();

      const clientButton = container.querySelector('[data-portal-action]');
      expect(clientButton).toBe(serverButton);
      (clientButton as HTMLButtonElement).click();
      expect(clicks).toBe(1);
    } finally {
      cleanup();
    }
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])(
    'should retain named portal content when keyed=%s and writerFirst=%s',
    async (keyed, writerFirst) => {
      if (!keyed) {
        allowFrameworkWarnings(/Missing keys on dynamic lists in Page/);
      }
      const Overlay = definePortal();
      let setLabel!: (value: string) => void;
      let clicks = 0;
      const Writer = (props: { label: string }) =>
        Overlay.render({
          children: (
            <button data-named-action onClick={() => (clicks += 1)}>
              {props.label}
            </button>
          ),
        });
      const Page = () => {
        const label = state('first');
        setLabel = label.set;
        const host = <Overlay key={keyed ? 'overlay' : undefined} />;
        const writer = <Writer label={label()} />;
        return <main>{writerFirst ? [writer, host] : [host, writer]}</main>;
      };
      const { container, cleanup } = createTestContainer();

      try {
        container.innerHTML = renderToStringSync(Page);
        const serverButton = container.querySelector('[data-named-action]');
        await hydrateSPA({
          root: container,
          registry: routeRegistryFromTable([{ path: '/', handler: Page }]),
          hydrate: { verifyMarkup: true },
        });
        expect(container.querySelector('[data-named-action]')).toBe(
          serverButton
        );
        (serverButton as HTMLButtonElement).click();
        expect(clicks).toBe(1);

        setLabel('second');
        flushScheduler();
        expect(container.querySelector('[data-named-action]')).toBe(
          serverButton
        );
        expect(serverButton?.textContent).toBe('second');
      } finally {
        cleanup();
      }
    }
  );
});

describe('SSR portal content that renders its own host', () => {
  beforeEach(() => _resetDefaultPortal());

  it.each([
    [
      'once',
      () => {
        const Named = definePortal();
        return () => (
          <main>
            <Named.render>
              <Named />
            </Named.render>
            <Named />
          </main>
        );
      },
    ],
    [
      'twice',
      () => {
        const Named = definePortal();
        return () => (
          <main>
            <Named.render>
              <Named />
              <Named />
            </Named.render>
            <Named />
          </main>
        );
      },
    ],
    [
      'through another portal',
      () => {
        const First = definePortal();
        const Second = definePortal();
        return () => (
          <main>
            <First.render>
              <Second />
            </First.render>
            <Second.render>
              <First />
            </Second.render>
            <First />
          </main>
        );
      },
    ],
  ])('should throw when the host is rendered %s', (_name, make) => {
    expect(() => renderToStringSync(make())).toThrow(
      /Portal content renders its own host/
    );
  });

  it('should render a chain of hosts inside portal content', () => {
    const portals = Array.from({ length: 20 }, () => definePortal());
    const [First] = portals;
    const html = renderToStringSync(() => (
      <main>
        {portals.map((Portal, index) => {
          const Next = portals[index + 1];
          return <Portal.render>{Next ? <Next /> : <b>end</b>}</Portal.render>;
        })}
        <First />
      </main>
    ));
    expect(html).toContain('<b>end</b>');
  });
});

describe('portal content that renders its own host inside an ErrorBoundary', () => {
  beforeEach(() => _resetDefaultPortal());

  function page() {
    const First = definePortal();
    const Second = definePortal();
    return () => (
      <main>
        <ErrorBoundary fallback={<em>failed</em>}>
          <First.render>
            <Second />
          </First.render>
        </ErrorBoundary>
        <Second.render>
          <First />
        </Second.render>
        <First />
      </main>
    );
  }

  it('should render the fallback of the boundary around the writer', () => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});

    expect(withoutBookkeeping(renderToStringSync(page()))).toBe(
      '<main><em>failed</em></main>'
    );
  });

  it('should render that fallback when streaming', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    const App = page();
    const registry = createRouteRegistry(() => route('/', App));
    const result = await renderRouteRequest({ url: '/', registry });
    if (result.kind !== 'render') throw new Error('expected a page');
    const html = result.stream
      ? await new Response(result.stream).text()
      : result.html;

    expect(withoutBookkeeping(html)).toContain('<main><em>failed</em></main>');
  });

  async function boot(App: () => unknown, root: HTMLElement) {
    await createSPA({
      root,
      registry: routeRegistryFromTable([{ path: '/', handler: App as never }]),
    });
    flushScheduler();
  }

  it('should show the fallback and say why in the browser', async () => {
    const errors = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const Named = definePortal();
    const { container, cleanup } = createTestContainer();

    try {
      await boot(
        () => (
          <main>
            <ErrorBoundary fallback={<em>failed</em>}>
              <Named.render>
                <Named />
              </Named.render>
            </ErrorBoundary>
            <Named />
          </main>
        ),
        container
      );
      expect(withoutBookkeeping(container.innerHTML)).toBe(
        '<main><em>failed</em></main>'
      );
      expect(errors.mock.calls.flat().map(String).join()).toContain(
        'Portal content renders its own host'
      );
    } finally {
      cleanup();
    }
  });

  it('should throw the same message in the browser without a boundary', async () => {
    const Named = definePortal();
    const { container, cleanup } = createTestContainer();

    const reported: unknown[] = [];
    vi.stubGlobal('reportError', (error: unknown) => reported.push(error));
    try {
      await boot(
        () => (
          <main>
            <Named.render>
              <Named />
            </Named.render>
            <Named />
          </main>
        ),
        container
      ).catch((error: unknown) => reported.push(error));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(reported.map(String).join()).toContain(
        'Portal content renders its own host'
      );
    } finally {
      vi.unstubAllGlobals();
      cleanup();
    }
  });
});

function resetExecutionModel(): void {
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for('__ASKR_EXECUTION_MODEL__')
  ];
}

describe('portal writers in roots that are nested', () => {
  beforeEach(() => _resetDefaultPortal());

  it.each([
    ['before', 'xy'],
    ['after', 'yx'],
  ])(
    'should keep document order for a root %s the outer writer',
    (side, expected) => {
      const Named = definePortal();
      const writer = (name: string) => (
        <Named.render>
          <b>{name}</b>
        </Named.render>
      );
      const host = createTestContainer();
      const outer = createTestContainer();
      resetExecutionModel();

      try {
        createIsland({ root: host.container, component: () => <Named /> });
        createIsland({
          root: outer.container,
          component: () => (
            <main>
              {side === 'before' ? <div id="slot" /> : null}
              <section>{writer('y')}</section>
              {side === 'after' ? <div id="slot" /> : null}
            </main>
          ),
        });
        flushScheduler();
        const slot = outer.container.querySelector<HTMLElement>('#slot')!;
        createIsland({
          root: slot,
          component: () => <div>{writer('x')}</div>,
        });
        flushScheduler();

        expect(host.container.textContent).toBe(expected);
        cleanupApp(slot);
      } finally {
        outer.cleanup();
        host.cleanup();
        resetExecutionModel();
      }
    }
  );
});

describe('portal writers in rows that change order', () => {
  beforeEach(() => {
    _resetDefaultPortal();
    resetExecutionModel();
  });

  it.each(['direct', 'nested'])(
    'should follow the rows of a sorted For with %s writers',
    (depth) => {
      let set!: (rows: string[]) => void;
      const Row = ({ name }: { name: string }) => (
        <li>
          <Portal>
            <b>{name}</b>
          </Portal>
        </li>
      );
      const Wrapped = ({ name }: { name: string }) => <Row name={name} />;
      const { container, cleanup } = createTestContainer();

      try {
        createIsland({
          root: container,
          component: () => {
            const rows = state(['a', 'b', 'c']);
            set = rows.set;
            return (
              <main>
                <ul>
                  <For each={rows()} by={(name) => name}>
                    {(name) =>
                      depth === 'direct' ? (
                        <Row name={name} />
                      ) : (
                        <Wrapped name={name} />
                      )
                    }
                  </For>
                </ul>
                <footer>
                  <DefaultPortal />
                </footer>
              </main>
            );
          },
        });
        flushScheduler();
        const footer = container.querySelector('footer')!;
        const first = footer.querySelector('b');

        set(['c', 'b', 'a']);
        flushScheduler();

        expect(footer.textContent).toBe('cba');
        expect(footer.lastElementChild).toBe(first);
      } finally {
        cleanup();
        resetExecutionModel();
      }
    }
  );
});
