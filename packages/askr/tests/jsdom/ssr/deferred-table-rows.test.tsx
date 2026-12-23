/**
 * Rows written directly in a `<table>` are invalid, and the parser puts them in
 * a `tbody` it makes. A streamed page has to end as the settled page parses,
 * without moving rows into a `tbody` the application wrote.
 */
import { describe, expect, it } from 'vite-plus/test';
import { JSDOM } from 'jsdom';
import { createRouteRegistry, route } from '../../../src/router/route';
import { defer, Resolve } from '../../../src/router/deferred';
import { renderRouteRequest, renderToString } from '../../../src/ssr';
import { applyDeferredStreamPatches } from '../../../src/boot/hydration';

const row = (text: string) => (
  <tr>
    <td>{text}</td>
  </tr>
);

/** Stands for one boundary of a shape: streamed, or already settled. */
type Slot = (
  content: () => unknown,
  pending?: unknown
) => ReturnType<typeof row>;

const SHAPES: Record<string, (slot: Slot) => unknown> = {
  alone: (slot) => <table>{slot(() => row('a'))}</table>,
  'before a plain tbody of the application': (slot) => (
    <table>
      {slot(() => row('a'))}
      <tbody>{row('mine')}</tbody>
    </table>
  ),
  'before an attributed tbody of the application': (slot) => (
    <table>
      {slot(() => row('a'), row('wait'))}
      <tbody class="mine">{row('mine')}</tbody>
    </table>
  ),
  'after a tbody of the application': (slot) => (
    <table>
      <tbody>{row('mine')}</tbody>
      {slot(() => row('a'))}
    </table>
  ),
  'before a row': (slot) => (
    <table>
      {slot(() => row('a'))}
      {row('after')}
    </table>
  ),
  'before rows, pending rows': (slot) => (
    <table>
      {slot(() => row('a'), row('wait'))}
      {row('after')}
      {row('last')}
    </table>
  ),
  'after a row': (slot) => (
    <table>
      {row('before')}
      {slot(() => row('a'), row('wait'))}
    </table>
  ),
  'between rows': (slot) => (
    <table>
      {row('before')}
      {slot(() => row('a'))}
      {row('after')}
    </table>
  ),
  'two side by side': (slot) => (
    <table>
      {slot(() => row('a'))}
      {slot(() => row('b'))}
    </table>
  ),
  'one before another with a pending row': (slot) => (
    <table>
      {slot(() => row('a'))}
      {slot(() => row('b'), row('wait'))}
    </table>
  ),
  'two pending rows side by side, then a row': (slot) => (
    <table>
      {slot(() => row('a'), row('wait'))}
      {slot(() => row('b'), row('wait'))}
      {row('after')}
    </table>
  ),
  'after a thead': (slot) => (
    <table>
      <thead>{row('head')}</thead>
      {slot(() => row('a'), row('wait'))}
      {row('after')}
    </table>
  ),
  'before a thead': (slot) => (
    <table>
      {slot(() => row('a'))}
      <thead>{row('head')}</thead>
    </table>
  ),
  'a thead after a row': (slot) => (
    <table>
      {row('static')}
      {slot(() => (
        <thead>{row('head')}</thead>
      ))}
    </table>
  ),
  'a tfoot between rows': (slot) => (
    <table>
      {row('before')}
      {slot(
        () => (
          <tfoot>{row('foot')}</tfoot>
        ),
        row('wait')
      )}
      {row('after')}
    </table>
  ),
  'a col alone': (slot) => (
    <table>
      {slot(() => (
        <col class="a" />
      ))}
    </table>
  ),
  'a col before a col': (slot) => (
    <table>
      {slot(() => (
        <col class="a" />
      ))}
      <col class="b" />
    </table>
  ),
  'rows after a col': (slot) => (
    <table>
      <col />
      {slot(() => row('a'))}
      {row('after')}
    </table>
  ),
  'a template between boundaries': (slot) => (
    <table>
      {slot(() => row('a'))}
      <template />
      {slot(() => row('b'))}
    </table>
  ),
  'empty rows in place of a pending row': (slot) => (
    <table>{slot(() => [], row('wait'))}</table>
  ),
  'a tbody in place of a pending row': (slot) => (
    <table>
      {slot(
        () => (
          <tbody>{row('a')}</tbody>
        ),
        row('wait')
      )}
    </table>
  ),
};

async function streamed(shape: (slot: Slot) => unknown, lastFirst: boolean) {
  const releases: (() => void)[] = [];
  const values: ReturnType<typeof defer<string>>[] = [];
  const registry = createRouteRegistry(() => {
    const page = () => {
      let index = 0;
      return shape((content, pending) => {
        const at = index++;
        values[at] ??= defer(
          new Promise<string>((resolve) => {
            releases.push(() => resolve(''));
          })
        );
        return (
          <Resolve value={values[at]!} pending={pending as never}>
            {() => content() as never}
          </Resolve>
        );
      });
    };
    route('/', page as never);
  });
  const result = await renderRouteRequest({ url: '/', registry });
  if (result.kind !== 'render' || !result.stream)
    throw new Error('expected stream');
  if (lastFirst) releases.reverse();
  for (const release of releases) release();
  return new Response(result.stream).text();
}

/** The table without the comments that only the transport needs. */
function table(root: ParentNode): string {
  const copy = root.querySelector('table')!.cloneNode(true) as Element;
  const walker = copy.ownerDocument.createTreeWalker(
    copy,
    NodeFilter.SHOW_COMMENT
  );
  const comments: Comment[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode as Comment);
  for (const comment of comments) comment.remove();
  return copy.outerHTML;
}

describe('streamed rows written directly in a table', () => {
  it.each(
    Object.keys(SHAPES).flatMap((name) => [
      [name, 'in order', false] as const,
      [name, 'last first', true] as const,
    ])
  )('should match the settled page: %s, %s', async (name, _order, reverse) => {
    const shape = SHAPES[name]!;
    const settled = new JSDOM(
      renderToString(() => shape((content) => content() as never) as never)
    ).window.document;
    const html = await streamed(shape, reverse);
    const scripted = new JSDOM(`<div id="root">${html}</div>`, {
      runScripts: 'dangerously',
    }).window.document;
    const blocked = document.createElement('div');
    blocked.innerHTML = html;
    applyDeferredStreamPatches(blocked);

    expect(table(scripted)).toBe(table(settled));
    expect(table(blocked)).toBe(table(settled));
  });
});

describe('a table grouped early for hydration', () => {
  it('should still group rows that arrive before hydration takes it over', async () => {
    const releases: (() => void)[] = [];
    const later = () =>
      defer(
        new Promise<string>((resolve) => {
          releases.push(() => resolve(''));
        })
      );
    let values: ReturnType<typeof later>[] | undefined;
    const registry = createRouteRegistry(() => {
      route('/', () => {
        values ??= [later(), later()];
        return (
          <table>
            {values.map((value) => (
              <Resolve value={value}>{() => row('a')}</Resolve>
            ))}
          </table>
        );
      });
    });
    const result = await renderRouteRequest({ url: '/', registry });
    if (result.kind !== 'render' || !result.stream)
      throw new Error('expected stream');
    const reader = result.stream.getReader();
    const decoder = new TextDecoder();
    const next = async () => decoder.decode((await reader.read()).value);

    const dom = new JSDOM('', { runScripts: 'dangerously' });
    const page = dom.window.document;
    page.open();
    page.write(`<div id="root">${await next()}`);
    releases[1]!();
    page.write(await next());
    // What `hydrateSPA` calls, here before a mount that waits.
    const name = Object.keys(dom.window).find((key) =>
      key.startsWith('askr:')
    )!;
    const response = (dom.window as unknown as Record<string, unknown>)[
      name
    ] as { group(root: Element): void };
    response.group(page.querySelector('#root')!);
    releases[0]!();
    page.write(await next());
    page.close();

    expect(page.querySelectorAll('table > tbody > tr')).toHaveLength(2);
    expect(page.querySelectorAll('table > tr')).toHaveLength(0);
  });
});

/** A section, caption or column group whose removal would reload its content. */
const probe = (tag: string) => {
  const Tag = tag as 'tbody';
  if (tag === 'colgroup') {
    return (
      <Tag data-probe="">
        <col />
      </Tag>
    );
  }
  if (tag === 'caption') return <Tag data-probe="">title</Tag>;
  return <Tag data-probe="">{row('a')}</Tag>;
};

const PLACEMENTS: Record<string, (slot: Slot, tag: string) => unknown> = {
  'for a pending row': (slot, tag) => (
    <table>{slot(() => probe(tag), row('wait'))}</table>
  ),
  'before a pending boundary': (slot, tag) => (
    <table>
      {slot(() => probe(tag), row('wait'))}
      {slot(() => row('b'), row('wait'))}
    </table>
  ),
  'in a nested table': (slot, tag) => (
    <table>
      <tbody>
        <tr>
          <td>
            <table>
              {slot(() => probe(tag), row('wait'))}
              {slot(() => row('b'), row('wait'))}
            </table>
          </td>
        </tr>
      </tbody>
    </table>
  ),
  'after text': (slot, tag) => (
    <table>{slot(() => ['text', probe(tag)], row('wait'))}</table>
  ),
  'after a script': (slot, tag) => (
    <table>
      {slot(() => [<script type="text/plain" />, probe(tag)], row('wait'))}
    </table>
  ),
  'after a boundary without pending content': (slot, tag) => (
    <table>
      {slot(
        () => [
          <Resolve value={defer(Promise.resolve(''))}>{() => []}</Resolve>,
          probe(tag),
        ],
        row('wait')
      )}
      {slot(() => row('b'), row('wait'))}
    </table>
  ),
  'at the end of static rows': (slot, tag) => (
    <table>
      {row('static')}
      {slot(() => probe(tag))}
    </table>
  ),
};

/** How often a probed element is taken out of the tree it was put in. */
function moves(root: Node, run: () => void): number {
  const view = (root.ownerDocument ?? (root as Document)).defaultView!;
  const observer = new view.MutationObserver(() => {});
  observer.observe(root, { childList: true, subtree: true });
  run();
  return observer
    .takeRecords()
    .flatMap((record) => Array.from(record.removedNodes))
    .filter((node) => (node as Element).hasAttribute?.('data-probe')).length;
}

describe('a streamed section, caption or column group', () => {
  it.each(
    Object.keys(PLACEMENTS).flatMap((name) =>
      ['tbody', 'thead', 'tfoot', 'caption', 'colgroup'].map(
        (tag) => [tag, name] as const
      )
    )
  )('should be put where it stays: %s %s', async (tag, name) => {
    const html = await streamed((slot) => PLACEMENTS[name]!(slot, tag), false);

    const dom = new JSDOM('<div id="root"></div>', {
      runScripts: 'dangerously',
    });
    const page = dom.window.document;
    page.open();
    const scripted = moves(page, () =>
      page.write(`<div id="root">${html}</div>`)
    );
    page.close();
    const blocked = document.createElement('div');
    blocked.innerHTML = html;

    expect(page.querySelector('[data-probe]')).not.toBeNull();
    expect(scripted).toBe(0);
    expect(moves(blocked, () => applyDeferredStreamPatches(blocked))).toBe(0);
  });
});
