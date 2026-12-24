/**
 * Rows written directly in a `<table>` are served as the parser reads them, in
 * a `tbody` it makes. Hydration keeps each server node and puts the rows where
 * the client renders them, so what was typed and focused stays.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { hydrateSPA } from '../../../src/boot';
import { state } from '../../../src';
import { For } from '../../../src/control';
import { renderToStringSync } from '../../../src/ssr';
import type { HydrationMismatchInfo } from '../../../src/common/dom-path';
import { routeRegistryFromTable } from '../../router-test-utils';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

let container: HTMLDivElement;
let cleanup: () => void;

beforeEach(() => {
  ({ container, cleanup } = createTestContainer());
  window.history.replaceState({}, '', '/');
});

afterEach(() => cleanup());

const Row = ({ id }: { id: string }) => (
  <tr data-id={id}>
    <td>
      <input id={id} />
    </td>
  </tr>
);

async function hydrate(page: () => unknown, verifyMarkup: boolean) {
  const mismatches: HydrationMismatchInfo[] = [];
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for('__ASKR_EXECUTION_MODEL__')
  ];
  await hydrateSPA({
    root: container,
    registry: routeRegistryFromTable([{ path: '/', handler: page as never }]),
    hydrate: {
      verifyMarkup,
      onMismatch: (info) => {
        mismatches.push(info);
      },
    },
  });
  flushScheduler();
  return mismatches;
}

const PAGES: Array<[string, () => unknown]> = [
  [
    'elements',
    () => (
      <table>
        <tr data-id="a">
          <td>
            <input id="a" />
          </td>
        </tr>
        <tr data-id="b">
          <td>
            <input id="b" />
          </td>
        </tr>
      </table>
    ),
  ],
  [
    'components',
    () => (
      <table>
        <Row id="a" />
        <Row id="b" />
      </table>
    ),
  ],
  [
    'a list',
    () => (
      <table>
        <For each={['a', 'b']} by={(id) => id}>
          {(id) => <Row id={id} />}
        </For>
      </table>
    ),
  ],
  [
    'between sections',
    () => (
      <table>
        <thead>
          <tr>
            <th>head</th>
          </tr>
        </thead>
        <Row id="a" />
        <Row id="b" />
        <tfoot>
          <tr>
            <td>foot</td>
          </tr>
        </tfoot>
      </table>
    ),
  ],
  [
    'columns',
    () => (
      <table>
        <col class="first" />
        <Row id="a" />
        <Row id="b" />
      </table>
    ),
  ],
];

describe.each([false, true])('verifyMarkup %s', (verifyMarkup) => {
  it.each(PAGES)('keeps the server rows: %s', async (_name, page) => {
    container.innerHTML = renderToStringSync(page as never);
    const rows = Array.from(container.querySelectorAll('tr'));
    const input = container.querySelector<HTMLInputElement>('#b')!;
    input.value = 'typed';
    input.focus();
    input.setSelectionRange(1, 3);

    const mismatches = await hydrate(page, verifyMarkup);

    expect(mismatches).toEqual([]);
    expect(Array.from(container.querySelectorAll('tr'))).toEqual(rows);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('typed');
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
    // As a client render places them.
    expect(input.closest('tr')!.parentElement!.localName).toBe('table');
  });
});

it('adds, removes and reorders rows after hydration', async () => {
  let set!: (ids: string[]) => void;
  const page = () => {
    const ids = state(['a', 'b']);
    set = (next) => ids.set(next);
    return (
      <table>
        <For each={ids} by={(id) => id}>
          {(id) => <Row id={id} />}
        </For>
        <tfoot>
          <tr>
            <td>foot</td>
          </tr>
        </tfoot>
      </table>
    );
  };
  container.innerHTML = renderToStringSync(page as never);
  const [a, b] = Array.from(container.querySelectorAll('tr'));
  await hydrate(page, false);

  const table = container.querySelector('table')!;
  const names = () =>
    Array.from(table.querySelectorAll('tr'), (tr) => tr.dataset.id ?? 'foot');
  set(['b', 'c', 'a']);
  flushScheduler();
  expect(names()).toEqual(['b', 'c', 'a', 'foot']);
  expect(table.querySelector('[data-id="a"]')).toBe(a);
  expect(table.querySelector('[data-id="b"]')).toBe(b);
  set([]);
  flushScheduler();
  expect(names()).toEqual(['foot']);
});

it('reports and removes a server row the client does not render', async () => {
  const page = () => (
    <table>
      <Row id="a" />
    </table>
  );
  container.innerHTML =
    '<table><tr data-id="a"><td><input id="a"></td></tr><tr id="extra"></tr></table>';
  const row = container.querySelector('tr')!;

  const mismatches = await hydrate(page, false);

  expect(Array.from(container.querySelectorAll('tr'))).toEqual([row]);
  expect(container.querySelector('tbody')).toBeNull();
  expect(mismatches).toHaveLength(1);
});

describe('many tables with rows written in them', () => {
  it('should not focus the page for each, nor read a list that grows', async () => {
    const page = () => (
      <main>
        {Array.from({ length: 20 }, (_, index) => (
          <table key={index}>
            <tr>
              <td>cell</td>
            </tr>
          </table>
        ))}
      </main>
    );
    container.innerHTML = renderToStringSync(page);
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');

    await hydrate(page, false);

    expect(container.querySelector('tbody')).toBeNull();
    expect(focus).not.toHaveBeenCalled();
    focus.mockRestore();
  });
});
