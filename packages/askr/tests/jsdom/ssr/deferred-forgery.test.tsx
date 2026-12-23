import { describe, expect, it } from 'vite-plus/test';
import { JSDOM } from 'jsdom';
import { createRouteRegistry, route } from '../../../src/router/route';
import { defer, Resolve } from '../../../src/router/deferred';
import { renderRouteRequest, renderToString } from '../../../src/ssr';
import { applyDeferredStreamPatches } from '../../../src/boot/hydration';

async function stream(page: (values: Values) => unknown) {
  const releases: (() => void)[] = [];
  const value = (text: string) =>
    defer(
      new Promise<string>((resolve) => {
        releases.push(() => resolve(text));
      })
    );
  const registry = createRouteRegistry(() => {
    let tree: unknown;
    route('/', () => (tree ??= page(value)) as never);
  });
  const result = await renderRouteRequest({ url: '/', registry });
  if (result.kind !== 'render' || !result.stream)
    throw new Error('expected stream');
  for (const release of releases) release();
  return new Response(result.stream).text();
}

type Values = (text: string) => ReturnType<typeof defer<string>>;

/** The page after its own patch scripts ran, and after hydration applied them. */
function both(html: string) {
  const scripted = new JSDOM(`<div id="root">${html}</div>`, {
    runScripts: 'dangerously',
  }).window.document.querySelector('#root')!;
  const blocked = document.createElement('div');
  blocked.innerHTML = html;
  applyDeferredStreamPatches(blocked);
  return [scripted, blocked];
}

const raw = (__html: string) => <div dangerouslySetInnerHTML={{ __html }} />;

function page(forged: string, where: 'above' | 'pending' | 'resolved') {
  return (value: Values) => (
    <main>
      {where === 'above' ? raw(forged) : null}
      <h1>title</h1>
      <Resolve
        value={value('first')}
        pending={
          where === 'pending' ? raw(forged) : <i>one is still loading</i>
        }
      >
        {(text) => <b>{text}</b>}
      </Resolve>
      <Resolve value={value('second')} pending={<i>two is still loading</i>}>
        {(text) => (
          <section>
            {where === 'resolved' ? raw(forged) : null}
            <em>{text}</em>
          </section>
        )}
      </Resolve>
      <footer>foot</footer>
    </main>
  );
}

async function markersOfAnotherResponse(): Promise<string> {
  const html = await stream(page('', 'above'));
  return html.match(/<!--\/?askr:[^>]*-->/g)!.join('');
}

const FORGERIES: [string, () => string | Promise<string>][] = [
  ['a lone start', () => '<!--askr:d:0--> user'],
  ['a pair', () => '<!--askr:d:0--><!--/askr:d:0-->'],
  [
    'nested pairs',
    () =>
      '<!--askr:d:0--><!--askr:d:1--><p>user</p><!--/askr:d:1--><!--/askr:d:0-->',
  ],
  ['the markers of another response', markersOfAnotherResponse],
];

describe('forged boundary markers', () => {
  it.each(
    FORGERIES.flatMap(([name, forged]) =>
      (['above', 'pending', 'resolved'] as const).map(
        (where) => [name, where, forged] as const
      )
    )
  )('should ignore %s %s the boundary', async (_name, where, forge) => {
    const forged = await forge();
    const html = await stream(page(forged, where));

    for (const root of both(html)) {
      const main = root.querySelector('main')!;
      expect(main.querySelector(':scope > h1')!.textContent).toBe('title');
      expect(main.querySelector(':scope > b')!.textContent).toBe('first');
      expect(main.querySelector(':scope > section > em')!.textContent).toBe(
        'second'
      );
      expect(main.querySelector(':scope > footer')!.textContent).toBe('foot');
      expect(main.querySelector('i')).toBeNull();
      expect(root.querySelectorAll(':scope > template')).toHaveLength(0);
      expect(root.querySelectorAll(':scope > script:not([type])')).toHaveLength(
        0
      );
      // What the user wrote stays where it was written.
      if (where !== 'pending') {
        const holder = main.querySelector('div')!;
        expect(holder.innerHTML).toBe(forged);
      }
    }
  });

  it('should ignore a patch written anywhere but the root', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<div><!--askr:x:0--><b>mine</b><!--/askr:x:0--><template data-askr-deferred-patch="x:0">other</template></div>';
    const before = root.innerHTML;
    applyDeferredStreamPatches(root);
    expect(root.innerHTML).toBe(before);
  });

  it('should give each response its own unguessable markers', async () => {
    const tokens = new Set<string>();
    for (let index = 0; index < 3; index++) {
      const html = await stream(page('', 'above'));
      const [, token] = /<!--askr:([^:]+):0-->/.exec(html)!;
      expect(atob(token!).length).toBeGreaterThanOrEqual(12);
      tokens.add(token!);
    }
    expect(tokens.size).toBe(3);
  });

  it('should render a pending value repeatably when nothing streams', () => {
    const value = defer(new Promise<string>(() => undefined));
    const render = () =>
      renderToString(() => (
        <main>
          <Resolve value={value} pending={<i>loading</i>}>
            {(text) => <b>{text}</b>}
          </Resolve>
        </main>
      ));

    expect(render()).toBe('<main><i>loading</i></main>');
    expect(render()).toBe(render());
  });

  it('should need Web Crypto only for a response with a pending boundary', async () => {
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: undefined,
    });
    try {
      const settled = createRouteRegistry(() => {
        route('/', () => <p>settled</p>);
      });
      const result = await renderRouteRequest({
        url: '/',
        registry: settled,
      });
      expect(result.kind === 'render' && result.html).toBe('<p>settled</p>');

      const pending = createRouteRegistry(() => {
        const value = defer(new Promise<string>(() => undefined));
        route('/', () => (
          <Resolve value={value}>{(text) => <p>{text}</p>}</Resolve>
        ));
      });
      await expect(
        renderRouteRequest({ url: '/', registry: pending })
      ).rejects.toThrow(/Web Crypto/);
    } finally {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: original,
      });
    }
  });
});
