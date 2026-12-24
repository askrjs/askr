/**
 * The development markup check of a streamed page with portals: it passes for
 * a page that is the same on both sides, and reports one that is not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { JSDOM } from 'jsdom';
import { cleanupApp, hydrateSPA } from '../../../src/boot';
import { reviveDeferredValue } from '../../../src/common/deferred-value';
import type { JSXElement } from '../../../src/common/jsx';
import {
  _resetDefaultPortal,
  DefaultPortal,
  definePortal,
  Portal,
} from '../../../src/foundations/structures/portal';
import { defer, Resolve, type Deferred } from '../../../src/router/deferred';
import { createRouteRegistry, route } from '../../../src/router/route';
import { renderRouteRequest } from '../../../src/ssr';
import { createTestContainer } from '../../../test-utils/render/test-renderer';

let container: HTMLDivElement;
let cleanup: () => void;

beforeEach(() => {
  _resetDefaultPortal();
  ({ container, cleanup } = createTestContainer());
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanupApp(container);
  cleanup();
});

const Modal = definePortal();

/** A `Resolve` of one of the page's two values. */
type Late = (which: 0 | 1, children: () => unknown) => JSXElement;
type Page = (late: Late) => JSXElement;

/** Stream `page` into the container, releasing its values in the given way. */
async function serve(
  page: Page,
  release: 'before' | 'after' | 'mixed' = 'after',
  client: Page = page
): Promise<() => Promise<void>> {
  const releases: Array<() => void> = [];
  const values: Array<Deferred<number>> = [0, 1].map(() =>
    defer(new Promise<number>((resolve) => releases.push(() => resolve(1))))
  );
  const render =
    (shown: Page, of: () => Array<Deferred<number>>): (() => JSXElement) =>
    () =>
      shown((which, children) => (
        <Resolve value={of()[which]!} pending={<p>wait</p>}>
          {children as never}
        </Resolve>
      ));
  if (release === 'mixed') {
    releases[0]!();
    await values[0]!.promise;
  }
  const result = await renderRouteRequest({
    url: '/',
    registry: createRouteRegistry(() => {
      route(
        '/',
        render(page, () => values)
      );
    }),
  });
  if (result.kind !== 'render') throw new Error('not rendered');
  if (release === 'before') releases.forEach((done) => done());
  const text = result.stream
    ? new Response(result.stream).text()
    : Promise.resolve(result.html!);
  releases.forEach((done) => done());
  const served = new JSDOM(`<div id="root">${await text}</div>`, {
    runScripts: 'dangerously',
  }).window.document;
  container.innerHTML = served.getElementById('root')!.innerHTML;

  return async () => {
    const settled = [0, 1].map(
      () => reviveDeferredValue('fulfilled', 1, undefined) as Deferred<number>
    );
    await hydrateSPA({
      root: container,
      registry: createRouteRegistry(() => {
        route(
          '/',
          render(client, () => settled)
        );
      }),
      hydrate: { verifyMarkup: true },
    });
  };
}

const b = <b class="x">x</b>;
const toPortal = () => <Portal>{b}</Portal>;

const SAME: Record<string, Page> = {
  'the automatic host': (late) => <main>{late(0, toPortal)}</main>,
  'a host before': (late) => (
    <main>
      <DefaultPortal />
      {late(0, toPortal)}
    </main>
  ),
  'content beside the writer': (late) => (
    <main>
      <DefaultPortal />
      {late(0, () => (
        <div>
          <i>t</i>
          <Portal>{b}</Portal>
        </div>
      ))}
    </main>
  ),
  'writers inside and outside, two Resolves': (late) => (
    <main>
      <Portal>
        <i>shell</i>
      </Portal>
      {late(0, toPortal)}
      {late(1, () => (
        <Portal>
          <i>second</i>
        </Portal>
      ))}
      <DefaultPortal />
    </main>
  ),
  'a definePortal() host before': (late) => (
    <main>
      <Modal />
      {late(0, () => (
        <Modal.render>{b}</Modal.render>
      ))}
    </main>
  ),
  'a definePortal() host after': (late) => (
    <main>
      {late(0, () => (
        <section>
          <Modal.render>{b}</Modal.render>
          <Modal.render>
            <i>two</i>
          </Modal.render>
        </section>
      ))}
      <Modal />
    </main>
  ),
  'a host inside streamed content': (late) => (
    <main>
      <Portal>
        <i>shell</i>
      </Portal>
      {late(0, () => (
        <section>
          <DefaultPortal />
          <Portal>{b}</Portal>
        </section>
      ))}
    </main>
  ),
  'nested Resolves': (late) => (
    <main>
      <DefaultPortal />
      {late(0, () => (
        <section>
          {late(1, () => (
            <div>
              <Modal />
              <Portal>{b}</Portal>
              <Modal.render>
                <i>m</i>
              </Modal.render>
            </div>
          ))}
        </section>
      ))}
    </main>
  ),
  'two hosts of a portal': (late) => (
    <main>
      <DefaultPortal />
      <DefaultPortal />
      {late(0, toPortal)}
    </main>
  ),
  'two definePortal() hosts': (late) => (
    <main>
      <Modal />
      {late(0, () => (
        <Modal.render>{b}</Modal.render>
      ))}
      <Modal />
    </main>
  ),
  'content that writes to a portal': (late) => (
    <main>
      {late(0, () => (
        <i>t</i>
      ))}
      <Portal>
        <div>
          menu
          <Portal>{b}</Portal>
        </div>
      </Portal>
    </main>
  ),
  'streamed content that writes to a portal': (late) => (
    <main>
      <DefaultPortal />
      {late(0, () => (
        <Portal>
          <div>
            menu
            <Portal>{b}</Portal>
          </div>
        </Portal>
      ))}
    </main>
  ),
  'a Resolve inside portal content': (late) => (
    <main>
      <Modal />
      <Modal.render>
        <section>{late(0, toPortal)}</section>
      </Modal.render>
      <DefaultPortal />
    </main>
  ),
};

describe('the markup check of a streamed page with portals', () => {
  describe.each(['before', 'after', 'mixed'] as const)(
    'released %s',
    (release) => {
      it.each(Object.keys(SAME))('passes with %s', async (name) => {
        const start = await serve(SAME[name]!, release);
        await expect(start()).resolves.toBeUndefined();
      });
    }
  );

  const page: Page = (late) => (
    <main>
      <h1>title</h1>
      <div>
        <DefaultPortal />
      </div>
      {late(0, () => (
        <section>
          <Portal>
            <b class="x">x</b>
          </Portal>
        </section>
      ))}
      <aside />
    </main>
  );
  const changed: Array<[string, (root: Element) => void, RegExp]> = [
    [
      'other text in portal content',
      (root) => (root.querySelector('b')!.textContent = 'y'),
      /b/,
    ],
    [
      'another attribute in portal content',
      (root) => root.querySelector('b')!.setAttribute('class', 'y'),
      /b/,
    ],
    [
      'portal content the client does not have',
      (root) => root.querySelector('b')!.after(document.createElement('u')),
      /u/,
    ],
    [
      'portal content the server did not have',
      (root) => root.querySelector('b')!.remove(),
      /b/,
    ],
    [
      'other content outside the portal',
      (root) => (root.querySelector('h1')!.textContent = 'other'),
      /h1/,
    ],
    [
      'portal content at the wrong host',
      (root) => root.querySelector('div')!.append(root.querySelector('b')!),
      /div/,
    ],
  ];

  const written =
    (writers: number): Page =>
    (late) => (
      <main>
        <DefaultPortal />
        {late(0, () =>
          Array.from({ length: writers }, (_, index) => (
            <Portal key={index}>
              <b>{index}</b>
            </Portal>
          ))
        )}
      </main>
    );

  it.each([
    ['a writer the client does not have', 2, 1],
    ['a writer the server did not have', 1, 2],
  ])('reports %s', async (_, served, rendered) => {
    const start = await serve(written(served), 'after', written(rendered));
    await expect(start()).rejects.toThrow(/> b/);
  });

  it.each(changed)('reports %s', async (_, change, path) => {
    const start = await serve(page);
    change(container);
    await expect(start()).rejects.toThrow(path);
  });
});
