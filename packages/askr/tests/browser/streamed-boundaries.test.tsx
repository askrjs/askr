import { afterEach, describe, expect, it } from 'vite-plus/test';
import { FORGED, HOSTILE, VALUES, type Name } from './fixtures/streaming/app';
import type { StreamedPageWindow } from './fixtures/streaming/client';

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
}: { sandbox?: string; prefix?: string } = {}) {
  const session = prefix + crypto.randomUUID();
  const frame = document.createElement('iframe');
  if (sandbox) frame.setAttribute('sandbox', sandbox);
  frame.src = `/__stream/page/${session}`;
  frames.push(frame);
  document.body.append(frame);
  const page = () => frame.contentDocument!;
  const view = () => frame.contentWindow as unknown as StreamedPageWindow;
  // The last element of the shell: the stream stays open behind it.
  const last = prefix.startsWith('table-') ? '#root #word' : '#empty';
  await until(() => page()?.querySelector(last), 'the shell');
  return {
    page,
    view,
    async ready() {
      await until(() => view().askr, 'the client module');
    },
    async settle(...names: Name[]) {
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
