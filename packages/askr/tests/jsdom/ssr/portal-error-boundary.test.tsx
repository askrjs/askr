/**
 * A failure in portal content belongs to the ErrorBoundary around the writer,
 * on the server as in the browser. The fallback is rendered where the writer
 * is, and nothing of the failed content stays in the response.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ErrorBoundary } from '../../../src/components';
import {
  DefaultPortal,
  Portal,
  definePortal,
  _resetDefaultPortal,
} from '../../../src/foundations/structures/portal';
import { For } from '../../../src/control';
import { registerSSRStyle } from '../../../src';
import { resource } from '../../../src/resources';
import { createStaticGen } from '../../../src/ssg';
import {
  Resolve,
  createRouteRegistry,
  defer,
  route,
} from '../../../src/router';
import { logger } from '../../../src/common/logger';
import {
  renderRouteRequest,
  renderToStream,
  renderToString,
  renderToStringSync,
} from '../../../src/ssr';
import { routeRegistryFromTable } from '../../router-test-utils';

const failure = new Error('boom');

function Fail(): never {
  throw failure;
}

const fallback = <em>failed</em>;

function component(App: () => unknown): string {
  return renderToStringSync(App as never);
}

function routed(App: () => unknown): string {
  const registry = routeRegistryFromTable([
    { path: '/', handler: App as never },
  ]);
  return renderToString({ url: '/', registry });
}

function streamed(App: () => unknown): string {
  const registry = routeRegistryFromTable([
    { path: '/', handler: App as never },
  ]);
  const chunks: string[] = [];
  renderToStream({
    url: '/',
    registry,
    onChunk: (chunk) => chunks.push(chunk),
    onComplete: () => {},
  });
  return chunks.join('');
}

/** The markup without hydration data and transport comments. */
function markup(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  const { content } = template;
  for (const script of content.querySelectorAll('script')) script.remove();
  const comments = document.createTreeWalker(content, NodeFilter.SHOW_COMMENT);
  const found: ChildNode[] = [];
  while (comments.nextNode()) found.push(comments.currentNode as ChildNode);
  for (const comment of found) comment.remove();
  return template.innerHTML;
}

describe('SSR ErrorBoundary around a portal writer', () => {
  beforeEach(() => {
    _resetDefaultPortal();
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  describe.each([
    ['renderToStringSync', component],
    ['renderToString', routed],
    ['renderToStream', streamed],
  ])('%s', (_name, render) => {
    it('should render the fallback where the default portal writer is', () => {
      const html = render(() => (
        <main>
          <header>top</header>
          <ErrorBoundary fallback={fallback}>
            <section>
              <Portal>
                <b>
                  partial
                  <Fail />
                </b>
              </Portal>
            </section>
          </ErrorBoundary>
          <footer>end</footer>
        </main>
      ));
      expect(markup(html)).toBe(
        '<main><header>top</header><em>failed</em><footer>end</footer></main>'
      );
    });

    it.each(['before', 'after'])(
      'should render the fallback with the host %s the writer',
      (order) => {
        const Target = definePortal();
        const writer = (
          <ErrorBoundary fallback={fallback}>
            <Target.render>
              <Fail />
            </Target.render>
            <i>sibling</i>
          </ErrorBoundary>
        );
        const host = (
          <aside>
            <Target />
          </aside>
        );
        const html = render(() => (
          <main>{order === 'before' ? [host, writer] : [writer, host]}</main>
        ));
        expect(markup(html)).toBe(
          order === 'before'
            ? '<main><aside></aside><em>failed</em></main>'
            : '<main><em>failed</em><aside></aside></main>'
        );
      }
    );

    it('should keep the other writer of the same host', () => {
      const html = render(() => (
        <main>
          <ErrorBoundary fallback={fallback}>
            <Portal>
              <Fail />
            </Portal>
          </ErrorBoundary>
          <ErrorBoundary fallback={<em>unused</em>}>
            <Portal>
              <b>kept</b>
            </Portal>
          </ErrorBoundary>
          <DefaultPortal />
        </main>
      ));
      expect(markup(html)).toBe('<main><em>failed</em><b>kept</b></main>');
    });

    it('should give a failure in nested portals to the outer writer boundary', () => {
      const Outer = definePortal();
      const Inner = definePortal();
      const Middle = () => (
        <>
          <Inner.render>
            <Fail />
          </Inner.render>
          <Inner />
        </>
      );
      const html = render(() => (
        <main>
          <ErrorBoundary fallback={fallback}>
            <Outer.render>
              <Middle />
            </Outer.render>
          </ErrorBoundary>
          <Outer />
        </main>
      ));
      expect(markup(html)).toBe('<main><em>failed</em></main>');
    });

    it('should let a boundary inside the content catch first', () => {
      const html = render(() => (
        <main>
          <ErrorBoundary fallback={<em>outer</em>}>
            <Portal>
              <ErrorBoundary fallback={<b>inner</b>}>
                <Fail />
              </ErrorBoundary>
            </Portal>
          </ErrorBoundary>
          <DefaultPortal />
        </main>
      ));
      expect(markup(html)).toBe('<main><b>inner</b></main>');
    });

    it('should fall back to the boundary around the host', () => {
      const html = render(() => (
        <main>
          <Portal>
            <Fail />
          </Portal>
          <ErrorBoundary fallback={fallback}>
            <aside>
              <DefaultPortal />
            </aside>
          </ErrorBoundary>
        </main>
      ));
      expect(markup(html)).toBe('<main><em>failed</em></main>');
    });

    it('should pass a failing fallback content to the next boundary', () => {
      const html = render(() => (
        <main>
          <ErrorBoundary fallback={<em>outer</em>}>
            <ErrorBoundary
              fallback={
                <Portal>
                  <Fail />
                </Portal>
              }
            >
              <Portal>
                <Fail />
              </Portal>
            </ErrorBoundary>
          </ErrorBoundary>
        </main>
      ));
      expect(markup(html)).toBe('<main><em>outer</em></main>');
    });

    it('should report each failed boundary once', () => {
      const first = vi.fn();
      const second = vi.fn();
      const inline = vi.fn();
      const Inner = definePortal();
      render(() => (
        <main>
          <ErrorBoundary fallback={fallback} onError={inline}>
            <Fail />
          </ErrorBoundary>
          <ErrorBoundary fallback={fallback} onError={first}>
            <Portal>
              <Fail />
            </Portal>
          </ErrorBoundary>
          <Portal>
            <ErrorBoundary fallback={fallback} onError={second}>
              <Inner.render>
                <Fail />
              </Inner.render>
              <Inner />
            </ErrorBoundary>
          </Portal>
        </main>
      ));
      expect(inline.mock.calls).toEqual([[failure]]);
      expect(first.mock.calls).toEqual([[failure]]);
      expect(second.mock.calls).toEqual([[failure]]);
    });

    it('should throw the original error without a boundary', () => {
      expect(() =>
        render(() => (
          <main>
            <ErrorBoundary fallback={fallback}>
              <p>fine</p>
            </ErrorBoundary>
            <Portal>
              <Fail />
            </Portal>
          </main>
        ))
      ).toThrow(failure);
    });
  });

  it('should stream each fallback once when boundaries fail in turn', () => {
    const html = streamed(() => (
      <main>
        <header>top</header>
        <ErrorBoundary fallback={<em>first</em>}>
          <Portal>
            <Fail />
          </Portal>
        </ErrorBoundary>
        <hr />
        <ErrorBoundary fallback={<em>second</em>}>
          <Portal>
            <ErrorBoundary
              fallback={
                <Portal>
                  <b>late</b>
                </Portal>
              }
            >
              <Fail />
            </ErrorBoundary>
          </Portal>
          <Portal>
            <Fail />
          </Portal>
        </ErrorBoundary>
        <footer>end</footer>
      </main>
    ));
    expect(markup(html)).toBe(
      '<main><header>top</header><em>first</em><hr><em>second</em><footer>end</footer></main>'
    );
  });

  it('should drop styles registered by the failed content', async () => {
    const Styled = () => {
      registerSSRStyle('failed', '.failed{}');
      return <b />;
    };
    const Kept = () => {
      registerSSRStyle('kept', '.kept{}');
      return <b />;
    };
    const result = await renderRouteRequest({
      url: '/',
      registry: routeRegistryFromTable([
        {
          path: '/',
          handler: () => (
            <main>
              <Kept />
              <ErrorBoundary fallback={fallback}>
                <Styled />
                <Portal>
                  <Styled />
                  <Fail />
                </Portal>
              </ErrorBoundary>
            </main>
          ),
        },
      ]),
    });
    if (result.kind !== 'render') throw new Error('expected a render');
    expect(result.styles.map((style) => style.id)).toEqual(['kept']);
    expect(markup(result.html)).toBe('<main><b></b><em>failed</em></main>');
  });

  it('should not stream a pending part of the failed content', async () => {
    const value = defer(new Promise<string>(() => {}));
    const result = await renderRouteRequest({
      url: '/',
      registry: routeRegistryFromTable([
        {
          path: '/',
          handler: () => (
            <main>
              <ErrorBoundary fallback={fallback}>
                <Portal>
                  <Resolve value={value} pending={<i>pending</i>}>
                    {(text) => <b>{text}</b>}
                  </Resolve>
                  <Fail />
                </Portal>
              </ErrorBoundary>
            </main>
          ),
        },
      ]),
    });
    if (result.kind !== 'render') throw new Error('expected a render');
    expect(result.stream).toBeUndefined();
    expect(markup(result.html)).toBe('<main><em>failed</em></main>');
  });
});

describe('SSR portal failures across render passes', () => {
  beforeEach(() => {
    _resetDefaultPortal();
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  const Throw = ({ name }: { name: string }): never => {
    throw new Error(name);
  };

  it.each([2, 200])(
    'should keep %i boundaries apart when fallbacks hold boundaries',
    (count) => {
      const calls: string[] = [];
      const names = Array.from({ length: count }, (_, index) => `e${index}`);
      let passes = 0;
      const Passes = () => {
        passes++;
        return null;
      };
      const html = component(() => (
        <main>
          <Passes />
          {names.map((name) => (
            <ErrorBoundary
              onError={(error) =>
                calls.push(`${name}:${(error as Error).message}`)
              }
              fallback={
                <ErrorBoundary
                  onError={() => calls.push('inner')}
                  fallback={<b>wrong</b>}
                >
                  <i>{name}</i>
                </ErrorBoundary>
              }
            >
              <Portal>
                <Throw name={name} />
              </Portal>
            </ErrorBoundary>
          ))}
        </main>
      ));
      expect(markup(html)).toBe(
        `<main>${names.map((name) => `<i>${name}</i>`).join('')}</main>`
      );
      expect(calls).toEqual(names.map((name) => `${name}:${name}`));
      expect(passes).toBe(2);
    }
  );

  it('should keep keyed list boundaries and portal content boundaries apart', () => {
    const First = definePortal();
    const Second = definePortal();
    const html = component(() => (
      <main>
        <Second />
        <For each={[1, 2]} by={(item) => item}>
          {(item) => (
            <ErrorBoundary key="same" fallback={<em>{item}</em>}>
              <First.render>
                <Fail />
              </First.render>
            </ErrorBoundary>
          )}
        </For>
        <First />
        <First />
        <Second.render>
          <ErrorBoundary fallback={<b>content</b>}>
            <Fail />
          </ErrorBoundary>
        </Second.render>
        <ErrorBoundary fallback={<em>last</em>}>
          <Portal>
            <Fail />
          </Portal>
        </ErrorBoundary>
      </main>
    ));
    expect(markup(html)).toBe(
      '<main><b>content</b><em>1</em><em>2</em><em>last</em></main>'
    );
  });

  it.each([
    ['renderToString', routed],
    ['renderToStream', streamed],
  ])(
    'should keep %s markup whole when the passes differ before the boundary',
    (_name, render) => {
      let views = 8;
      const html = render(() => (
        <main>
          <p>{`view ${++views}`}</p>
          <ErrorBoundary fallback="f">
            <Portal>
              <Fail />
            </Portal>
          </ErrorBoundary>
        </main>
      ));
      expect(markup(html)).toMatch(/^<main><p>view \d+<\/p>f<\/main>$/);
    }
  );

  it.each([
    ['renderToString', routed],
    ['renderToStream', streamed],
  ])(
    'should lose nothing when %s output is placed differently between passes',
    (_name, render) => {
      const html = render(() => {
        const host = DefaultPortal({});
        return (
          <main>
            <Portal>
              <Fail />
            </Portal>
            <ErrorBoundary fallback={<em>f</em>}>
              <div>before{host}</div>
            </ErrorBoundary>
            <footer>end</footer>
          </main>
        );
      });
      expect(markup(html)).toBe('<main><em>f</em><footer>end</footer></main>');
    }
  );

  it.each([
    ['renderToString', routed],
    ['renderToStream', streamed],
  ])('should write %s output from the final pass alone', (_name, render) => {
    let passes = 0;
    const html = render(() => {
      const first = ++passes === 1;
      return (
        <main>
          <p>a</p>
          <ErrorBoundary fallback={<em>f</em>}>
            {first ? (
              <Portal>
                <Fail />
              </Portal>
            ) : (
              <u>fine</u>
            )}
          </ErrorBoundary>
        </main>
      );
    });
    // The failure of the first pass stands: the boundary shows its fallback.
    expect(markup(html)).toBe('<main><p>a</p><em>f</em></main>');
  });

  it.each([
    [
      'keyed boundaries',
      (name: string, content: () => unknown) => (
        <ErrorBoundary key={name} fallback={<em>{name}</em>}>
          {content() as never}
        </ErrorBoundary>
      ),
    ],
    [
      'boundaries in keyed elements',
      (name: string, content: () => unknown) => (
        <li key={name}>
          <ErrorBoundary fallback={<em>{name}</em>}>
            {content() as never}
          </ErrorBoundary>
        </li>
      ),
    ],
  ])(
    'should keep the result of %s that change order between passes',
    (_name, row) => {
      let passes = 0;
      const html = component(() => {
        const names = ++passes === 1 ? ['bad', 'good'] : ['good', 'bad'];
        return (
          <main>
            {names.map((name) =>
              row(name, () =>
                name === 'bad' ? (
                  <Portal>
                    <Fail />
                  </Portal>
                ) : (
                  <u>good</u>
                )
              )
            )}
          </main>
        );
      });
      expect(markup(html).replace(/<\/?li>/g, '')).toBe(
        '<main><u>good</u><em>bad</em></main>'
      );
    }
  );

  it('should show the route error component without a writer boundary', async () => {
    const registry = createRouteRegistry(() => {
      route(
        '/',
        () => (
          <main>
            <Portal>
              <Fail />
            </Portal>
          </main>
        ),
        { error: () => <p>error page</p> }
      );
    });
    const result = await renderRouteRequest({ url: '/', registry });
    if (result.kind !== 'render') throw new Error('expected a render');
    expect(result.status).toBe(500);
    expect(result.error).toBe(failure);
    expect(markup(result.html)).toBe('<p>error page</p>');
  });

  it('should stop repeating a render that never settles', () => {
    let passes = 0;
    expect(() =>
      component(() => {
        if (++passes > 500) throw new Error('still rendering');
        return (
          <main>
            {Array.from({ length: passes }, () => (
              <ErrorBoundary fallback="x">
                <i />
              </ErrorBoundary>
            ))}
            <ErrorBoundary fallback="f">
              <Portal>
                <Fail />
              </Portal>
            </ErrorBoundary>
          </main>
        );
      })
    ).toThrow(failure);
  });

  it('should report a failure once after an earlier writer failed inside keyed content', () => {
    const calls: string[] = [];
    const html = component(() => (
      <main>
        <ErrorBoundary fallback={<em>one</em>}>
          <Portal>
            <ul>
              <li
                key="x"
                title={
                  (() => {
                    throw failure;
                  }) as never
                }
              />
            </ul>
          </Portal>
        </ErrorBoundary>
        <Portal>
          <ErrorBoundary
            fallback={<em>two</em>}
            onError={() => calls.push('two')}
          >
            <Fail />
          </ErrorBoundary>
        </Portal>
        <DefaultPortal />
      </main>
    ));
    expect(html).toContain('<em>one</em>');
    expect(html).toContain('<em>two</em>');
    expect(calls).toEqual(['two']);
  });

  it('should render many keyed boundaries beside a failing one in linear time', () => {
    // Twenty seconds when every boundary looks through the ones before it.
    const html = component(() => (
      <main>
        {Array.from({ length: 20_000 }, (_, index) => (
          <ErrorBoundary key={index} fallback="f">
            <i />
          </ErrorBoundary>
        ))}
        <ErrorBoundary key="last" fallback={fallback}>
          <Portal>
            <Fail />
          </Portal>
        </ErrorBoundary>
      </main>
    ));
    expect(html).toContain('<i></i><em>failed</em></main>');
  });

  it('should tell siblings with the same key apart', () => {
    const html = component(() => (
      <main>
        {[0, 1, 2].map((index) => (
          <ErrorBoundary key="same" fallback={<em>{index}</em>}>
            <b>{index}</b>
            <Portal>{index === 1 ? <Fail /> : null}</Portal>
          </ErrorBoundary>
        ))}
      </main>
    ));
    expect(html).toContain('<b>0</b>');
    expect(html).toContain('<em>1</em>');
    expect(html).toContain('<b>2</b>');
  });

  it('should not send the resource snapshots of failed content', async () => {
    const Pending = () => {
      const value = resource(() => null, []);
      return <b>{String(value.value)}</b>;
    };
    const page = async (content: () => unknown) => {
      const result = await renderRouteRequest({
        url: '/',
        registry: routeRegistryFromTable([
          {
            path: '/',
            handler: () => (
              <main>
                <Pending />
                {content() as never}
              </main>
            ),
          },
        ]),
      });
      if (result.kind !== 'render') throw new Error('expected a render');
      return result.html;
    };
    const failed = await page(() => (
      <ErrorBoundary fallback="f">
        <Pending />
        <Portal>
          <Pending />
          <Fail />
        </Portal>
      </ErrorBoundary>
    ));
    const expected = await page(() => 'f');
    const payload = (html: string) => html.slice(html.indexOf('<script'));
    expect(payload(failed)).toBe(payload(expected));
  });

  it('should render a request the same after a repeated pass', async () => {
    const request = async (fails: boolean) => {
      const result = await renderRouteRequest({
        url: '/',
        cspNonce: 'bm9uY2UtdmFsdWUtMTIzNDU2Nzg=',
        registry: routeRegistryFromTable([
          {
            path: '/',
            handler: () => (
              <main>
                <Resolve value={defer(Promise.resolve('done'))}>
                  {(text) => <b>{text}</b>}
                </Resolve>
                <ErrorBoundary fallback="f">
                  <Portal>{fails ? <Fail /> : 'f'}</Portal>
                </ErrorBoundary>
              </main>
            ),
          },
        ]),
      });
      if (result.kind !== 'render') throw new Error('expected a render');
      const stream = await new Response(result.stream).text();
      return {
        status: 'status' in result ? result.status : undefined,
        boundaries: stream.match(/data-askr-deferred-patch="[^"]*"/g)?.length,
        nonces: [...new Set(stream.match(/nonce="[^"]*"/g))],
      };
    };
    expect(await request(true)).toEqual(await request(false));
  });

  it('should render static pages with the fallback', async () => {
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'askr-portal-'));
    try {
      const registry = routeRegistryFromTable([
        {
          path: '/',
          handler: () => (
            <main>
              <ErrorBoundary fallback={fallback}>
                <Portal>
                  <Fail />
                </Portal>
              </ErrorBoundary>
            </main>
          ),
        },
      ]);
      const result = await createStaticGen({ registry, outputDir }).generate();
      expect(result.failed).toBe(0);
      expect(
        markup(await fs.readFile(path.join(outputDir, 'index.html'), 'utf8'))
      ).toContain('<main><em>failed</em></main>');
    } finally {
      await fs.rm(outputDir, { recursive: true, force: true });
    }
  });
});
