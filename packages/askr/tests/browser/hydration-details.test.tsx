import { afterEach, expect, test } from 'vite-plus/test';
import { hydrateSPA } from '@askrjs/askr/boot';
import { renderToStringSync } from '@askrjs/askr/ssr';
import type { JSXElement } from '@askrjs/askr/jsx-runtime';
import { routeRegistryFromTable } from '../router-test-utils';
import { createTestContainer } from '../../test-utils/render/test-renderer';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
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
