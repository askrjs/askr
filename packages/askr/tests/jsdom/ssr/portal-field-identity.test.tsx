/**
 * In portal content, only an element that holds what a user typed or chose has
 * to render the server's `id`, `name` and `type` to keep its node.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { hydrateSPA } from '../../../src/boot';
import type { HydrationMismatchInfo } from '../../../src/common/dom-path';
import {
  DefaultPortal,
  Portal,
  _resetDefaultPortal,
} from '../../../src/foundations/structures/portal';
import { renderToStringSync } from '../../../src/ssr';
import { routeRegistryFromTable } from '../../router-test-utils';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

let container: HTMLDivElement;
let cleanup: () => void;
const rect = Element.prototype.getBoundingClientRect;

beforeEach(() => {
  _resetDefaultPortal();
  ({ container, cleanup } = createTestContainer());
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = rect;
  cleanup();
});

/** Serve `content(false)`, type into its fields, hydrate `content(true)`. */
async function hydrate(
  content: (browser: boolean) => unknown,
  options: { deferBelowFold?: boolean } = {}
) {
  let browser = false;
  const Page = () => (
    <main>
      <DefaultPortal />
      <Portal>{content(browser) as never}</Portal>
    </main>
  );
  container.innerHTML = renderToStringSync(Page);
  const fields = Array.from(
    container.querySelectorAll<HTMLInputElement>('input, textarea, [data-edit]')
  );
  for (const field of fields) {
    if (field.matches('[data-edit]')) field.textContent = 'typed';
    // The value of these is their attribute, which tells them apart.
    else if (field.type === 'radio' || field.type === 'checkbox')
      field.checked = true;
    else field.value = 'typed';
  }
  browser = true;
  Element.prototype.getBoundingClientRect = function () {
    return { top: this.classList.contains('below') ? 1000 : 0 } as DOMRect;
  };
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for('__ASKR_EXECUTION_MODEL__')
  ];
  const mismatches: HydrationMismatchInfo[] = [];
  await hydrateSPA({
    root: container,
    registry: routeRegistryFromTable([{ path: '/', handler: Page }]),
    hydrate: {
      ...options,
      foldThreshold: 100,
      verifyMarkup: false,
      onMismatch: (info) => {
        mismatches.push(info);
        return 'continue';
      },
    },
  });
  flushScheduler();
  return { fields, mismatches };
}

const first = <T extends Element>(selector: string) =>
  container.querySelector<T & HTMLInputElement>(selector)!;

it('should check a field in a dormant element of portal content', async () => {
  await hydrate(
    (browser) => (
      <footer class="below">
        <input id={browser ? 'b' : 'a'} />
      </footer>
    ),
    { deferBelowFold: true }
  );
  Element.prototype.getBoundingClientRect = rect;
  first('footer').click();
  flushScheduler();

  expect(first('#b').value).toBe('');
});

it('should adopt and patch an element around fields whose id differs', async () => {
  const { fields } = await hydrate((browser) => (
    <form id={browser ? 'two' : 'one'}>
      <input name="q" />
    </form>
  ));

  expect(first('form').id).toBe('two');
  expect(first('input')).toBe(fields[0]);
  expect(first('input').value).toBe('typed');
});

it.each(['textarea', 'select', 'editable'])(
  'should not give a %s to one with another id',
  async (kind) => {
    const { fields } = await hydrate((browser) => {
      const id = browser ? 'b' : 'a';
      if (kind === 'textarea') return <textarea id={id} />;
      if (kind === 'select') {
        return (
          <select id={id}>
            <option>one</option>
          </select>
        );
      }
      return <div id={id} data-edit contenteditable="true" />;
    });

    expect(first('#b')).not.toBeNull();
    expect(first('#b')).not.toBe(fields[0]);
    expect(first('#b').textContent).not.toContain('typed');
  }
);

const awkward = 'a\r\nb\rc\0d';

it.each([
  ['attr:id', { 'attr:id': 'q' }],
  ['attr:name', { 'attr:name': 'q' }],
  ['attr:type', { 'attr:type': 'search' }],
  ['attr:value', { 'attr:type': 'radio', 'attr:value': 'q' }],
  ['upper case', { ID: 'q', Name: 'q', TYPE: 'search' }],
  ['line breaks and NUL', { id: awkward, name: awkward }],
  ['a radio value', { type: 'radio', value: awkward }],
  ['defaultValue', { id: 'q', defaultValue: 'x' }],
  ['defaultChecked', { type: 'checkbox', defaultChecked: true }],
  ['booleans', { id: true, name: false }],
  ['prop:id', { 'prop:id': 'q' }],
])('should keep a matching field written with %s', async (_name, props) => {
  const { fields, mismatches } = await hydrate(() => (
    <input {...(props as object)} />
  ));

  expect(mismatches).toEqual([]);
  expect(first('input')).toBe(fields[0]);
});

it('should report the attributes that differ', async () => {
  const { mismatches } = await hydrate((browser) => (
    <input name="q" {...{ 'attr:id': browser ? 'b' : 'a' }} />
  ));

  expect(mismatches).toEqual([
    expect.objectContaining({
      expected: '<input id="b">',
      actual: '<input id="a">',
    }),
  ]);
});

describe('dormant', () => {
  it('should keep matching fields', async () => {
    const { fields } = await hydrate(
      () => (
        <footer class="below">
          <input id="a" />
        </footer>
      ),
      { deferBelowFold: true }
    );
    Element.prototype.getBoundingClientRect = rect;
    first('footer').click();
    flushScheduler();

    expect(first('#a')).toBe(fields[0]);
    expect(first('#a').value).toBe('typed');
  });
});
