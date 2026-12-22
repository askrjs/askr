import { afterEach, expect, test, vi } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { state } from '@askrjs/askr';
import { hydrateSPA } from '@askrjs/askr/boot';
import { renderToStringSync } from '@askrjs/askr/ssr';
import { render } from '@askrjs/askr/testing';
import { routeRegistryFromTable } from '../router-test-utils';
import { createTestContainer } from '../../test-utils/render/test-renderer';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  vi.unstubAllGlobals();
});

function Field({ value }: { value?: string }) {
  const count = state(0);
  return (
    <form>
      <input name="text" value={value} />
      <textarea name="area" value={value} />
      <input name="box" type="checkbox" value={value} checked={undefined} />
      <input name="radio" type="radio" value={value} />
      <button type="button" onClick={() => count.set(count() + 1)}>
        Rerender {count()}
      </button>
    </form>
  );
}

async function editAndRerender(root: Element) {
  const form = root.querySelector('form')!;
  const [text, area, box, radio, button] = Array.from(
    form.elements
  ) as HTMLElement[];
  await userEvent.type(text!, 'typed');
  await userEvent.type(area!, 'written');
  await userEvent.click(box!);
  await userEvent.click(radio!);
  await userEvent.click(button!);
  await vi.waitFor(() => expect(button!.textContent).toBe('Rerender 1'));
  return Array.from(new FormData(form));
}

const edited = [
  ['text', 'typed'],
  ['area', 'written'],
  ['box', 'on'],
  ['radio', 'on'],
];

test('should keep typed input across a rerender when values are undefined', async () => {
  const app = render(() => <Field />);
  cleanups.push(app.cleanup);

  expect(await editAndRerender(app.container)).toEqual(edited);
});

test('should keep typed input after hydrating undefined values', async () => {
  const Page = () => <Field />;
  const { container: root, cleanup } = createTestContainer();
  cleanups.push(cleanup);
  window.history.replaceState({}, '', '/');
  root.innerHTML = renderToStringSync(Page);
  const text = root.querySelector('input')!;
  text.value = 'early ';

  await hydrateSPA({
    root,
    registry: routeRegistryFromTable([{ path: '/', handler: Page }]),
  });

  expect(text.value).toBe('early ');
  text.value = '';
  expect(await editAndRerender(root)).toEqual(edited);
});
