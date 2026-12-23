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
import { ErrorBoundary } from '../../../src/components';
import {
  DefaultPortal,
  Portal,
  definePortal,
  _resetDefaultPortal,
} from '../../../src/foundations/structures/portal';
import { registerSSRStyle } from '../../../src';
import { Resolve, defer } from '../../../src/router';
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
