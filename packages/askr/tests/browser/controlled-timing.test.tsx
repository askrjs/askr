import { describe, expect, test } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { state, type State } from '@askrjs/askr';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';
import { render } from '@askrjs/askr/testing';
import type { JSXElement } from '@askrjs/askr/jsx-runtime';

const field = (event: Event) => event.target as HTMLInputElement;
const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

async function mounted(
  view: () => JSXElement,
  run: (
    one: <T extends Element = HTMLInputElement>(selector: string) => T,
    container: Element
  ) => Promise<void>
) {
  const app = render(view);
  try {
    await run(
      <T extends Element = HTMLInputElement>(selector: string) =>
        app.container.querySelector(selector) as unknown as T,
      app.container
    );
  } finally {
    app.cleanup();
  }
}

/** A form whose `change` stores what a control holds. */
function Stored(props: { seen: State<string>[] }) {
  const text = state('');
  const on = state(false);
  const choice = state('a');
  const count = state(0);
  props.seen.push(text);
  const observe = () => count.set(count() + 1);
  return (
    <form
      onChange={(event: Event) => {
        const target = field(event);
        if (target.type === 'text') text.set(target.value);
        else if (target.type === 'checkbox') on.set(target.checked);
        else choice.set(target.value);
      }}
    >
      <input type="text" value={text()} onInput={observe} />
      <input type="checkbox" checked={on()} onInput={observe} />
      <select value={choice()} onInput={observe}>
        <option value="a">a</option>
        <option value="b">b</option>
      </select>
      <button type="button">away</button>
    </form>
  );
}

describe('a controlled field whose state is set by something else', () => {
  test('should keep what a change handler on an element around it stores', async () => {
    const seen: State<string>[] = [];
    await mounted(
      () => <Stored seen={seen} />,
      async (one) => {
        await userEvent.type(one('[type=text]'), 'abc');
        await userEvent.click(one<HTMLButtonElement>('button'));
        await userEvent.click(one('[type=checkbox]'));
        await userEvent.selectOptions(one<HTMLSelectElement>('select'), 'b');
        await tick();
        expect(one('[type=text]').value).toBe('abc');
        expect(seen.at(-1)!()).toBe('abc');
        expect(one('[type=checkbox]').checked).toBe(true);
        expect(one<HTMLSelectElement>('select').value).toBe('b');
      }
    );
  });

  test.each(['document', 'window'])(
    'should keep what an input listener on the %s stores',
    async (where) => {
      const target = where === 'document' ? document : window;
      let name!: State<string>;
      const store = (event: Event) => name.set(field(event).value);
      target.addEventListener('input', store);
      try {
        await mounted(
          () => {
            name = state('');
            return <input value={name()} onInput={() => {}} />;
          },
          async (one) => {
            await userEvent.type(one('input'), 'abc');
            await tick();
            expect(one('input').value).toBe('abc');
            expect(name()).toBe('abc');
          }
        );
      } finally {
        target.removeEventListener('input', store);
      }
    }
  );
});

describe('a controlled field that refuses changes', () => {
  test('should not overwrite a composition that starts before the write', async () => {
    await mounted(
      () => <input value="" onInput={() => {}} />,
      async (one) => {
        const input = one('input');
        const compose = (type: string) =>
          input.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
        const typed = (value: string, isComposing: boolean) => {
          input.value = value;
          input.dispatchEvent(
            new InputEvent('input', { bubbles: true, isComposing })
          );
        };
        input.focus();
        compose('compositionstart');
        typed('ㄱ', true);
        // One keystroke ends a syllable and starts the next, in one task.
        compose('compositionend');
        compose('compositionstart');
        typed('ㄱㄴ', true);
        await tick();
        expect(input.value).toBe('ㄱㄴ');
        compose('compositionend');
        await tick();
        expect(input.value).toBe('');
      }
    );
  });

  test('should refuse a drop, and a change stopped on its way up', async () => {
    await mounted(
      () => (
        <div onInputCapture={() => {}}>
          <input value="12" onInput={(e: Event) => e.stopPropagation()} />
        </div>
      ),
      async (one) => {
        const input = one('input');
        input.value = '12dropped';
        input.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            inputType: 'insertFromDrop',
          })
        );
        await tick();
        expect(input.value).toBe('12');
      }
    );
  });

  test('should restore after a handler that throws', async () => {
    const report = window.reportError;
    window.reportError = () => {};
    try {
      await mounted(
        () => (
          <input
            value="12"
            onInput={() => {
              throw new Error('refused');
            }}
          />
        ),
        async (one) => {
          await userEvent.type(one('input'), '3');
          await tick();
          expect(one('input').value).toBe('12');
        }
      );
    } finally {
      window.reportError = report;
    }
  });

  test('should undo and redo a masked field without diverging', async () => {
    let digits!: State<string>;
    await mounted(
      () => {
        digits = state('');
        return (
          <input
            value={digits()}
            onInput={(e: Event) =>
              digits.set(field(e).value.replace(/\D/g, ''))
            }
          />
        );
      },
      async (one) => {
        await userEvent.type(one('input'), '1x2');
        for (const command of ['undo', 'undo', 'redo']) {
          document.execCommand(command);
          await tick();
          expect(one('input').value).toBe(digits());
        }
      }
    );
  });

  test('should restore radios in a shadow root and an indeterminate checkbox', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host
      .attachShadow({ mode: 'open' })
      .appendChild(document.createElement('div'));
    createIsland({
      root,
      component: () => (
        <div>
          <input type="radio" name="r" id="a" checked onChange={() => {}} />
          <input
            type="radio"
            name="r"
            id="b"
            checked={false}
            onChange={() => {}}
          />
          <input type="checkbox" checked={false} onChange={() => {}} />
        </div>
      ),
    });
    try {
      await tick();
      const one = (s: string) => root.querySelector<HTMLInputElement>(s)!;
      await userEvent.click(one('#b'));
      one('[type=checkbox]').indeterminate = true;
      await userEvent.click(one('[type=checkbox]'));
      await tick();
      expect([one('#a').checked, one('#b').checked]).toEqual([true, false]);
      expect(one('[type=checkbox]').checked).toBe(false);
    } finally {
      cleanupApp(root);
      host.remove();
    }
  });
});
