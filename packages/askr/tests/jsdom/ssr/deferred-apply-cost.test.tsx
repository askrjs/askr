/**
 * The patch script's work must grow with the number of patches, not with
 * patches times page size. Counted in DOM calls, so machine speed is no factor.
 */
import { describe, expect, it } from 'vite-plus/test';
import { JSDOM } from 'jsdom';
import { createRouteRegistry, route } from '../../../src/router/route';
import { defer, Resolve } from '../../../src/router/deferred';
import { renderRouteRequest } from '../../../src/ssr';

async function cost(boundaries: number) {
  const releases: (() => void)[] = [];
  const values = Array.from({ length: boundaries }, () =>
    defer(
      new Promise<string>((resolve) => {
        releases.push(() => resolve('done'));
      })
    )
  );
  const registry = createRouteRegistry(() => {
    route('/', () => (
      <ul>
        {values.map((value) => (
          <Resolve value={value} pending={<li>wait</li>}>
            {(text) => <li>{text}</li>}
          </Resolve>
        ))}
      </ul>
    ));
  });
  const result = await renderRouteRequest({ url: '/', registry });
  if (result.kind !== 'render' || !result.stream)
    throw new Error('expected stream');
  for (const release of releases.reverse()) release();
  const html = await new Response(result.stream).text();

  const calls = { searches: 0, steps: 0, ranges: 0 };
  const dom = new JSDOM(`<!--c--><div id="root">${html}</div>`, {
    runScripts: 'dangerously',
    beforeParse(window: Window & typeof globalThis) {
      const count = (
        target: object,
        name: string,
        counter: keyof typeof calls
      ) => {
        const record = target as Record<
          string,
          (...args: unknown[]) => unknown
        >;
        const original = record[name]!;
        record[name] = function (this: unknown, ...args: unknown[]) {
          calls[counter]++;
          return original.apply(this, args);
        };
      };
      for (const name of [
        'createTreeWalker',
        'createNodeIterator',
        'querySelector',
        'querySelectorAll',
        'evaluate',
      ]) {
        count(window.Document.prototype, name, 'searches');
      }
      count(window.TreeWalker.prototype, 'nextNode', 'steps');
      for (const name of ['setStartAfter', 'setStartBefore', 'selectNode']) {
        count(window.Range.prototype, name, 'ranges');
      }
    },
  });
  const items = dom.window.document.querySelectorAll('li');
  expect(Array.from(items, (item) => item.textContent)).toEqual(
    Array.from({ length: boundaries }, () => 'done')
  );
  return calls;
}

describe('patch script cost', () => {
  it('should do a constant amount of searching per patch', async () => {
    const small = await cost(20);
    const large = await cost(200);

    // Each patch walks its own content and never the document again.
    expect(large.searches - small.searches).toBeLessThanOrEqual(180);
    expect(large.steps).toBeLessThanOrEqual(small.steps * 12);
    // Siblings are removed directly: range offsets cost a scan of them.
    expect(large.ranges).toBe(0);
  });
});
