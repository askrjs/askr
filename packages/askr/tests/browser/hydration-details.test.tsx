import { afterEach, expect, test, vi } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { state } from '@askrjs/askr';
import { hydrateSPA } from '@askrjs/askr/boot';
import { renderToStringSync } from '@askrjs/askr/ssr';
import type { JSXElement } from '@askrjs/askr/jsx-runtime';
import { routeRegistryFromTable } from '../router-test-utils';
import { createTestContainer } from '../../test-utils/render/test-renderer';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  vi.unstubAllGlobals();
});

/** Server markup, as the browser parses it. */
function serve(page: () => JSXElement): HTMLDivElement {
  window.history.replaceState({}, '', '/');
  const { container, cleanup } = createTestContainer();
  cleanups.push(cleanup);
  container.innerHTML = renderToStringSync(page);
  return container;
}

async function hydrate(root: Element, page: () => JSXElement): Promise<void> {
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for('__ASKR_EXECUTION_MODEL__')
  ];
  await hydrateSPA({
    root,
    registry: routeRegistryFromTable([{ path: '/', handler: page }]),
    hydrate: { verifyMarkup: false },
  });
}

test('hydration keeps a field in a row written directly in a table', async () => {
  const page = () => (
    <table>
      <tr>
        <td>
          <input id="field" />
        </td>
        <td>
          <div id="editor" contentEditable="true">
            editable
          </div>
        </td>
      </tr>
    </table>
  );
  const container = serve(page);
  const field = container.querySelector('input')!;
  field.value = 'typed';
  field.focus();
  field.setSelectionRange(1, 3);

  await hydrate(container, page);

  expect(container.querySelector('input')).toBe(field);
  expect(container.querySelector('tbody')).toBeNull();
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe('typed');
  expect([field.selectionStart, field.selectionEnd]).toEqual([1, 3]);
});

test('hydration keeps the selection of an editor in such a row', async () => {
  const page = () => (
    <table>
      <tr>
        <td>
          <div id="editor" contentEditable="true">
            editable
          </div>
        </td>
      </tr>
    </table>
  );
  const container = serve(page);
  const editor = container.querySelector<HTMLElement>('#editor')!;
  editor.focus();
  const text = editor.firstChild!;
  getSelection()!.setBaseAndExtent(text, 2, text, 4);

  await hydrate(container, page);

  expect(document.activeElement).toBe(editor);
  expect([getSelection()!.anchorOffset, getSelection()!.focusOffset]).toEqual([
    2, 4,
  ]);
  expect(getSelection()!.anchorNode).toBe(text);
});

/** Run `edit` while `hydrateSPA` waits for an idle period. */
async function beforeHydration(
  page: () => JSXElement,
  edit: (root: Element) => Promise<void>
): Promise<Element> {
  const root = serve(page);
  let release!: () => void;
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    release = () => callback({ didTimeout: false, timeRemaining: () => 50 });
    return 1;
  });
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for('__ASKR_EXECUTION_MODEL__')
  ];
  const hydration = hydrateSPA({
    root,
    registry: routeRegistryFromTable([{ path: '/', handler: page }]),
    hydrate: { deferUntilIdle: true, verifyMarkup: false },
  });
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  await edit(root);
  release();
  await hydration;
  return root;
}

for (const Tag of ['input', 'textarea'] as const) {
  const controlled = () => {
    const value = state('seed');
    return (
      <Tag
        value={value()}
        onInput={(event: Event) =>
          value.set((event.target as HTMLInputElement).value)
        }
      />
    );
  };
  const constant = () => <Tag value="seed" />;

  for (const [name, page] of [
    ['controlled', controlled],
    ['constant', constant],
  ] as const) {
    test(`hydration keeps the caret in a ${name} ${Tag}`, async () => {
      const root = await beforeHydration(page, async (container) => {
        const field = container.querySelector<HTMLInputElement>(Tag)!;
        field.focus();
        field.setSelectionRange(0, 0);
        await userEvent.keyboard('abc{ArrowLeft}');
      });

      const field = root.querySelector<HTMLInputElement>(Tag)!;
      expect(field.value).toBe('abcseed');
      expect([field.selectionStart, field.selectionEnd]).toEqual([2, 2]);
    });
  }
}

test('activating a boundary keeps the caret of the edit that asked for it', async () => {
  const page = () => (
    <main>
      <div style="height:3000px" />
      <section>
        <input value="seed" />
      </section>
    </main>
  );
  const root = serve(page);
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for('__ASKR_EXECUTION_MODEL__')
  ];
  await hydrateSPA({
    root,
    registry: routeRegistryFromTable([{ path: '/', handler: page }]),
    hydrate: { deferBelowFold: true, verifyMarkup: false },
  });
  const field = root.querySelector('input')!;
  field.focus({ preventScroll: true });
  field.setSelectionRange(1, 1);
  // Text that no key press announces, as a drop or a suggestion.
  document.execCommand('insertText', false, 'X');
  await new Promise((resolve) => setTimeout(resolve));

  expect(field.value).toBe('sXeed');
  expect([field.selectionStart, field.selectionEnd]).toEqual([2, 2]);
});
