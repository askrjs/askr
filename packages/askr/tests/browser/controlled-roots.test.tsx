import { afterEach, describe, expect, test } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';

const tick = () => new Promise((resolve) => setTimeout(resolve, 30));
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function island(
  root: Element,
  component: Parameters<typeof createIsland>[0]['component']
) {
  createIsland({ root, component });
  cleanups.push(() => cleanupApp(root));
}

function attach<T extends Element>(
  element: T,
  parent: Node = document.body
): T {
  parent.appendChild(element);
  cleanups.push(() => element.remove());
  return element;
}

const Masked = () => <input value="12" onInput={() => {}} />;

async function refused(root: Element) {
  await tick();
  const input = root.querySelector('input')!;
  input.value = '12x';
  const Input = input.ownerDocument.defaultView!.Event;
  input.dispatchEvent(new Input('input', { bubbles: true, composed: true }));
  await tick();
  expect(input.value).toBe('12');
}

describe('a controlled field under a root of its own', () => {
  test('should be written back in an iframe', async () => {
    const frame = attach(document.createElement('iframe'));
    const inside = frame.contentDocument!;
    const root = inside.body.appendChild(inside.createElement('div'));
    island(root, Masked);
    await refused(root);
  });

  test('should be written back after its iframe is navigated in place', async () => {
    const frame = attach(document.createElement('iframe'));
    const load = (html: string) =>
      new Promise((resolve) => {
        frame.addEventListener('load', resolve, { once: true });
        frame.srcdoc = html;
      });
    for (const page of ['first', 'second']) {
      await load(`<p>${page}</p><div></div>`);
      const root = frame.contentDocument!.querySelector('div')!;
      island(root, Masked);
      await refused(root);
    }
  });

  test.each(['open', 'closed'] as const)(
    'should be written back in a %s shadow root',
    async (mode) => {
      const host = attach(document.createElement('div'));
      const root = host
        .attachShadow({ mode })
        .appendChild(document.createElement('div'));
      island(root, Masked);
      await refused(root);
    }
  );

  test('should follow handlers across nested roots and islands', async () => {
    const outer = attach(document.createElement('div'));
    const changed: string[] = [];
    island(outer, () => (
      <form
        onChange={(event: Event) =>
          changed.push((event.target as HTMLInputElement).value)
        }
      >
        <div class="inner" />
      </form>
    ));
    await tick();
    const inner = outer.querySelector('.inner')!;
    island(inner, () => (
      <>
        <input class="digits" value="12" onInput={() => {}} />
        <input class="name" value="" onInput={() => {}} />
      </>
    ));
    await tick();
    const one = (selector: string) =>
      outer.querySelector<HTMLInputElement>(selector)!;
    await userEvent.type(one('.name'), 'ann');
    // The outer form has a say on `change`, so the letters stay until then.
    expect(one('.name').value).toBe('ann');
    await userEvent.type(one('.digits'), 'x');
    await userEvent.tab();
    await tick();
    expect(one('.digits').value).toBe('12');
    // Both were still as typed when the outer form heard of them.
    expect(changed).toEqual(['ann', '12x']);
  });
});
