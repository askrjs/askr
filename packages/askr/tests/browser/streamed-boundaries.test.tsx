import { afterEach, describe, expect, it } from 'vite-plus/test';
import { FORGED, HOSTILE, VALUES, type Name } from './fixtures/streaming/app';
import type { StreamedPageWindow } from './fixtures/streaming/client';
import { SHAPES, SLOTS } from './fixtures/streaming/shapes';

const ALL = Object.keys(VALUES) as Name[];
/** Boundaries that only exist once their parent has been patched. */
const NESTED: Name[] = ['deep', 'inner'];
const SVG = 'http://www.w3.org/2000/svg';
const MATHML = 'http://www.w3.org/1998/Math/MathML';

const frames: HTMLIFrameElement[] = [];

afterEach(() => {
  for (const frame of frames.splice(0)) frame.remove();
});

async function until(condition: () => unknown, what: string): Promise<void> {
  const deadline = Date.now() + 45_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function open({
  sandbox,
  prefix = '',
  query = '',
}: { sandbox?: string; prefix?: string; query?: string } = {}) {
  const session = prefix + crypto.randomUUID();
  const frame = document.createElement('iframe');
  if (sandbox) frame.setAttribute('sandbox', sandbox);
  frame.src = `/__stream/page/${session}${query}`;
  frames.push(frame);
  document.body.append(frame);
  const page = () => frame.contentDocument!;
  const view = () => frame.contentWindow as unknown as StreamedPageWindow;
  // The last element of the shell: the stream stays open behind it.
  const last = prefix.startsWith('table-')
    ? '#root #word'
    : /(shapes|focus)-/.test(prefix)
      ? '#root main > :last-child'
      : '#empty';
  await until(() => page()?.querySelector(last), 'the shell');
  return {
    page,
    view,
    async ready() {
      await until(() => view().askr, 'the client module');
    },
    async settle(...names: (Name | number)[]) {
      await fetch(`/__stream/settle/${session}?names=${names.join(',')}`);
    },
    async finished() {
      await until(() => page().readyState === 'complete', 'the response end');
    },
  };
}

type Page = Awaited<ReturnType<typeof open>>;

/** Settle one boundary per response chunk, last first, nested ones after. */
async function settleAll(page: Page, names: readonly Name[] = ALL) {
  for (const name of [...names].reverse()) {
    if (!NESTED.includes(name)) await page.settle(name);
  }
  for (const name of names) {
    if (NESTED.includes(name)) await page.settle(name);
  }
}

function markers(root: Node): string[] {
  const walker = root.ownerDocument!.createTreeWalker(
    root,
    NodeFilter.SHOW_COMMENT
  );
  const found: string[] = [];
  while (walker.nextNode()) {
    const { data } = walker.currentNode as Comment;
    // The forged ones are the user's own content.
    const forged = walker.currentNode.parentElement?.id === 'forged';
    const other = walker.currentNode.parentElement?.closest('#other');
    if (!forged && !other && /^\/?askr:/.test(data)) found.push(data);
  }
  return found;
}

function expectResolved(page: Page) {
  const $ = (selector: string) => page.page().querySelector(selector)!;
  const texts = (selector: string) =>
    Array.from(page.page().querySelectorAll(selector), (node) =>
      node.textContent!.trim()
    );

  expect(page.page().querySelector('.pending')).toBeNull();
  expect($('#forged').innerHTML).toBe(FORGED);
  expect(texts('#whole > tbody > tr > td')).toEqual(['body']);
  expect(
    Array.from($('#grid > colgroup').children, (col) => col.className)
  ).toEqual(VALUES.cols);
  expect(texts('#grid > thead > tr > th')).toEqual(['Name']);
  expect(texts('#rows > tr > td:first-child')).toEqual(VALUES.rows);
  expect(texts('#cells > tr > td')).toEqual(VALUES.cells);
  expect(texts('#nested > tr > td')).toEqual(['outer', 'deep']);
  expect(texts('#failed > tr > td')).toEqual(['failed']);
  expect(texts('#hostile > tr > td')).toEqual([HOSTILE]);
  expect($('#hostile > tr').getAttribute('title')).toBe(HOSTILE);
  expect(texts('#grid > tfoot > tr > td')).toEqual(['total']);
  expect(texts('#chosen > option')).toEqual(VALUES.options);
  expect(($('#chosen') as HTMLSelectElement).value).toBe('b');
  expect(texts('#groups > optgroup > option')).toEqual(VALUES.grouped);

  const circles = page.page().querySelectorAll('#drawing > circle');
  expect(circles).toHaveLength(2);
  for (const circle of circles) expect(circle.namespaceURI).toBe(SVG);
  expect((circles[0] as SVGCircleElement).getBBox().width).toBe(10);
  const rect = $('#drawing > g > g.group > rect') as SVGRectElement;
  expect(rect.namespaceURI).toBe(SVG);
  expect(rect.getBBox().width).toBe(7);
  expect($('#drawing style').children).toHaveLength(0);
  expect(texts('#drawing > foreignObject > div.note')).toEqual([VALUES.note]);
  expect($('#drawing div.note').namespaceURI).toBe(
    'http://www.w3.org/1999/xhtml'
  );
  for (const node of page.page().querySelectorAll('#formula > *')) {
    expect(node.namespaceURI).toBe(MATHML);
  }
  expect(texts('#formula > *')).toEqual(['x', '=']);
  expect($('#sentence').textContent).toBe('a b c');
  expect($('#empty').children).toHaveLength(0);
  expect(page.view().pwned).toBeUndefined();
  expect(page.page().querySelector('img')).toBeNull();
  expect(markers(page.page().body)).toEqual([]);
  expect(
    page
      .page()
      .querySelector(
        'template, [data-askr-deferred-apply], #root > script:not([type])'
      )
  ).toBeNull();
}

async function expectInteractive(page: Page) {
  const doc = page.page();
  const click = (selector: string) =>
    (doc.querySelector(selector) as HTMLButtonElement).click();
  const rows = () =>
    Array.from(
      doc.querySelectorAll('#rows > tr > td:first-child'),
      (cell) => cell.textContent
    );
  const second = doc.querySelector('#rows > [data-row="two"]')!;
  expect(page.view().askr.probe.refs).toContain(second);

  click('[data-rename="one"]');
  await until(() => rows()[0] === 'ONE', 'the row update');
  click('[data-up="three"]');
  await until(() => rows()[0] === 'three', 'the row move');
  click('[data-remove="two"]');
  await until(() => rows().length === 2, 'the row removal');
  expect(rows()).toEqual(['three', 'ONE']);
  expect(second.isConnected).toBe(false);
  expect(page.view().askr.probe.clicks).toEqual(['two']);
}

describe('streamed boundaries', { timeout: 120_000 }, () => {
  it('should put each patch where its boundary is', async () => {
    const page = await open();
    expect(page.page().querySelector('#rows > tr.pending')?.textContent).toBe(
      'rows'
    );

    await settleAll(page);
    await page.finished();

    expectResolved(page);
  });

  it('should hydrate with verification after the patches arrive', async () => {
    const page = await open();
    await settleAll(page);
    await page.finished();
    await page.ready();

    await page.view().askr.hydrate();

    expectResolved(page);
    await expectInteractive(page);
  });

  it.each([
    ['before any patch arrives', [] as Name[]],
    [
      'while patches are arriving',
      ['rows', 'dots', 'options', 'outer', 'math'] as Name[],
    ],
  ])('should hydrate with verification %s', async (_label, early) => {
    const page = await open();
    await page.ready();
    await settleAll(page, early);
    if (early.length) {
      await until(
        () =>
          page.page().querySelector('#rows > [data-row]') &&
          page.page().querySelector('#drawing > circle') &&
          page.page().querySelector('#formula > mo'),
        'the early patches'
      );
    }

    const resolve = await page.view().askr.hydrate(early);

    // Patches that arrive now find their boundaries taken over by the client.
    await settleAll(
      page,
      ALL.filter((name) => !early.includes(name))
    );
    await page.finished();
    expect(markers(page.page().body)).toEqual([]);
    expect(page.page().querySelectorAll('#drawing > circle')).toHaveLength(
      early.length ? 2 : 0
    );
    expect(page.page().querySelector('#grid col')).toBeNull();
    for (const name of ALL) resolve(name);
    for (const name of ALL) {
      await new Promise((done) => setTimeout(done, 0));
      resolve(name);
    }
    await until(
      () => !page.page().querySelector('.pending'),
      'the client render'
    );
    expectResolved(page);
    await expectInteractive(page);
  });

  it('should apply patches during hydration when their scripts are blocked', async () => {
    const page = await open({ prefix: 'blocked-' });
    await settleAll(page);
    await page.finished();
    await page.ready();
    expect(page.page().querySelector('#rows > tr.pending')).not.toBeNull();

    await page.view().askr.hydrate();

    expectResolved(page);
    await expectInteractive(page);
  });

  it('should show each placeholder in place without scripts', async () => {
    const page = await open({ sandbox: 'allow-same-origin' });
    await settleAll(page);
    await page.finished();

    const $ = (selector: string) => page.page().querySelector(selector);
    expect($('#whole > tbody.pending')?.textContent).toBe('whole');
    for (const selector of ['thead', '#rows', '#nested', '#failed', 'tfoot']) {
      expect($(`${selector} > tr.pending`)).not.toBeNull();
    }
    expect($('#cells > tr > td.pending')).not.toBeNull();
    expect($('#formula > mi.pending')?.namespaceURI).toBe(MATHML);
    expect($('#chosen > option')?.textContent).toBe('…');
  });

  describe.each([
    ['', 'table-'],
    [' beside a second application', 'table-two-'],
  ])('tables the client has hydrated%s', (_label, prefix) => {
    it.each([
      ['before the last patch', false],
      ['after the last patch', true],
    ])('should keep updating, hydrated %s', async (_order, late) => {
      const page = await open({ prefix });
      await page.ready();
      const errors: string[] = [];
      (page.view() as unknown as Window).addEventListener('error', (event) =>
        errors.push(event.message)
      );
      const $ = (selector: string) =>
        page.page().querySelector(`#root ${selector}`);
      const rest = ALL.filter((name) => !['rows', 'cells'].includes(name));
      await page.settle('rows', 'cells');
      await until(
        () => $('#rows [data-row]') && $('#cells td'),
        'the rows patches'
      );

      if (late) {
        await page.settle(...rest);
        await page.finished();
        await page.view().askr.hydrate();
      } else {
        const resolve = await page.view().askr.hydrate(['rows', 'cells']);
        await page.settle(...rest);
        await page.finished();
        resolve('word');
      }
      await until(() => $('#word')?.textContent === 'b', 'the last value');

      const rows = () =>
        Array.from(
          page.page().querySelectorAll('#root #rows td:first-child'),
          (cell) => cell.textContent
        );
      const click = (selector: string) =>
        (page.page().querySelector(selector) as HTMLButtonElement).click();
      click('#root [data-rename="one"]');
      await until(() => rows()[0] === 'ONE', 'the row update');
      click('#root [data-up="three"]');
      await until(() => rows()[0] === 'three', 'the row move');
      click('#root [data-remove="two"]');
      await until(() => rows().length === 2, 'the row removal');
      expect(rows()).toEqual(['three', 'ONE']);
      expect(errors).toEqual([]);
      expect($('#cells')!.textContent).toBe('leftrightstatic');
      expect(markers(page.page().body)).toEqual([]);

      if (prefix === 'table-two-') {
        // The other application's tables are grouped by its own last patch.
        const other = (selector: string) =>
          page.page().querySelectorAll(`#other ${selector}`);
        expect(other('#rows > tbody > tr')).toHaveLength(3);
        expect(other('#cells > tbody > tr')).toHaveLength(3);
        expect(other('table > tr')).toHaveLength(0);
      }
    });
  });
});

/** Every boundary of a shapes page, in an order the seed decides. */
function shuffled(seed: number): number[] {
  const order = Array.from({ length: SLOTS }, (_, index) => index);
  let state = seed;
  for (let index = order.length - 1; index > 0; index--) {
    state = (state * 48_271) % 2_147_483_647;
    const other = state % (index + 1);
    [order[index], order[other]] = [order[other]!, order[index]!];
  }
  return order;
}

/** Each shape's markup, without the comments only the transport needs. */
function shapes(doc: Document): Record<string, string> {
  return Object.fromEntries(
    Object.keys(SHAPES).map((name) => {
      const copy = doc.getElementById(name)!.cloneNode(true) as Element;
      const trees: Node[] = [
        copy,
        ...Array.from(copy.querySelectorAll('template'), (t) => t.content),
      ];
      for (const tree of trees) {
        const walker = tree.ownerDocument!.createTreeWalker(
          tree,
          NodeFilter.SHOW_COMMENT
        );
        const comments: Comment[] = [];
        while (walker.nextNode()) comments.push(walker.currentNode as Comment);
        for (const comment of comments) comment.remove();
      }
      return [name, copy.innerHTML];
    })
  );
}

/** The cells, columns and templates of each shape, which hydration keeps. */
function contents(html: Record<string, string>): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(html).map(([name, markup]) => [
      name,
      markup.match(/<(td|th)>[^<]*|<(col|template) [^>]*>/g) ?? [],
    ])
  );
}

async function settledShapes() {
  const html = await (await fetch('/__stream/settled/shapes')).text();
  return shapes(new DOMParser().parseFromString(html, 'text/html'));
}

describe('streamed tables', { timeout: 120_000 }, () => {
  const seeds = [1 + Math.floor(Math.random() * 1e6), 7];

  async function stream(prefix: string, seed: number) {
    const page = await open({ prefix, query: `?seed=${seed}` });
    for (const index of shuffled(seed)) await page.settle(index);
    await page.finished();
    await page.ready();
    return page;
  }

  it.each(seeds)('should equal the settled page, seed %i', async (seed) => {
    const page = await stream('shapes-', seed);
    const settled = await settledShapes();

    expect(shapes(page.page())).toEqual(settled);
    await page.view().askr.hydrateShapes(shuffled(seed));
    expect(contents(shapes(page.page()))).toEqual(contents(settled));
  });

  it('should not move a section or caption once it is in', async () => {
    const page = await open({ prefix: 'shapes-' });
    const Observer = (page.view() as unknown as typeof globalThis)
      .MutationObserver;
    const observer = new Observer(() => {});
    observer.observe(page.page(), { childList: true, subtree: true });

    // In document order, so that later boundaries are still pending.
    for (let index = 0; index < SLOTS; index++) {
      await page.settle(index);
      await until(
        () =>
          !markers(page.page().querySelector('#root')!).some((data) =>
            data.endsWith(`:${index}`)
          ),
        `patch ${index}`
      );
    }
    await page.finished();

    const removed = observer
      .takeRecords()
      .flatMap((record) => Array.from(record.removedNodes))
      .filter((node) => (node as Element).hasAttribute?.('data-probe'));
    expect(page.page().querySelectorAll('[data-probe]')).toHaveLength(3);
    expect(removed).toEqual([]);
  });

  it('should equal the settled page when patch scripts are blocked', async () => {
    const page = await stream('blocked-shapes-', seeds[0]!);

    await page.view().askr.hydrateShapes(shuffled(seeds[0]!));

    expect(contents(shapes(page.page()))).toEqual(
      contents(await settledShapes())
    );
  });

  it.each(seeds)(
    'should hydrate with verification while arriving, seed %i',
    async (seed) => {
      const page = await open({ prefix: 'shapes-', query: `?seed=${seed}` });
      await page.ready();
      const order = shuffled(seed);
      const early = order.slice(0, SLOTS >> 1);
      for (const index of early) await page.settle(index);
      await until(() => {
        const open = markers(page.page().querySelector('#root')!);
        return early.every(
          (index) => !open.some((data) => data.endsWith(`:${index}`))
        );
      }, 'the early patches');

      const resolve = await page.view().askr.hydrateShapes(early);
      for (const index of order.slice(early.length)) await page.settle(index);
      await page.finished();
      resolve();

      const settled = contents(await settledShapes());
      await until(
        () =>
          JSON.stringify(contents(shapes(page.page()))) ===
          JSON.stringify(settled),
        'the client render'
      );
    }
  );

  type Field = HTMLInputElement;

  async function focusPage() {
    const page = await open({ prefix: 'focus-' });
    const $ = (id: string) => page.page().getElementById(id)!;
    return { page, $ };
  }

  function typeIn(field: Field) {
    field.focus();
    field.value = 'typed';
    field.setSelectionRange(1, 3);
  }

  function expectField(page: Page, field: Field) {
    expect(page.page().activeElement).toBe(field);
    expect(field.value).toBe('typed');
    expect([field.selectionStart, field.selectionEnd]).toEqual([1, 3]);
  }

  it('should keep the focus in a row written after a boundary', async () => {
    const { page, $ } = await focusPage();
    const field = $('static') as Field;
    typeIn(field);

    await page.settle(0, 1, 2, 3);
    await page.finished();

    expect(field.closest('tbody')!.children).toHaveLength(2);
    expectField(page, field);
  });

  it('should keep the focus in a row a patch has added', async () => {
    const { page, $ } = await focusPage();
    await page.settle(1);
    await until(() => $('streamed'), 'the field');
    const field = $('streamed') as Field;
    typeIn(field);

    await page.settle(0, 2, 3);
    await page.finished();

    expect(field.closest('tbody')).not.toBeNull();
    expectField(page, field);
  });

  it('should keep the selection in editable content that moves', async () => {
    const { page, $ } = await focusPage();
    const editable = $('editable');
    const view = () => page.view() as unknown as Window;
    await until(() => $('editable').textContent, 'the editable text');
    editable.focus();
    view()
      .getSelection()!
      .setBaseAndExtent(editable.firstChild!, 2, editable.firstChild!, 6);

    await page.settle(0, 1, 2, 3);
    await page.finished();

    expect(page.page().activeElement).toBe(editable);
    expect(view().getSelection()!.toString()).toBe('itab');
  });
});
