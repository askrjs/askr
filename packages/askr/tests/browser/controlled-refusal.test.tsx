import { describe, expect, test } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { state, type State } from '@askrjs/askr';
import { debounceEvent } from '@askrjs/askr/fx';
import { render } from '@askrjs/askr/testing';
import type { JSXElement } from '@askrjs/askr/jsx-runtime';

const valueOf = (event: Event) => (event.target as HTMLInputElement).value;
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

function mount(view: () => JSXElement) {
  const app = render(view);
  return {
    app,
    one: <T extends Element = HTMLInputElement>(selector: string) =>
      app.container.querySelector(selector) as unknown as T,
  };
}

describe('a controlled input whose handler refuses a change', () => {
  test('should show the state again after typing into a masked field', async () => {
    let digits!: State<string>;
    const { app, one } = mount(() => {
      digits = state('');
      return (
        <input
          value={digits()}
          onInput={(event: Event) =>
            digits.set(valueOf(event).replace(/\D/g, ''))
          }
        />
      );
    });
    try {
      await userEvent.type(one('input'), '12xyz');
      expect(one('input').value).toBe('12');
      expect(digits()).toBe('12');
    } finally {
      app.cleanup();
    }
  });

  test('should keep the caret where the refused text was typed', async () => {
    const { app, one } = mount(() => {
      const digits = state('1234');
      return (
        <>
          <input
            value={digits()}
            onInput={(event: Event) =>
              digits.set(valueOf(event).replace(/\D/g, ''))
            }
          />
          <textarea value={digits()} onInput={() => {}} />
        </>
      );
    });
    try {
      for (const control of [one('input'), one('textarea')]) {
        control.focus();
        control.setSelectionRange(2, 2);
        await userEvent.keyboard('x');
        expect(control.value).toBe('1234');
        expect([control.selectionStart, control.selectionEnd]).toEqual([2, 2]);
      }
    } finally {
      app.cleanup();
    }
  });

  test('should restore a checkbox, a radio group and a select', async () => {
    const { app, one } = mount(() => (
      <form>
        <input type="checkbox" checked={false} onChange={() => {}} />
        <input
          type="radio"
          name="r"
          id="a"
          checked={true}
          onChange={() => {}}
        />
        <input
          type="radio"
          name="r"
          id="b"
          checked={false}
          onChange={() => {}}
        />
        <select value="a" onChange={() => {}}>
          <option value="a">a</option>
          <option value="b">b</option>
        </select>
      </form>
    ));
    try {
      await userEvent.click(one('[type=checkbox]'));
      expect(one('[type=checkbox]').checked).toBe(false);
      await userEvent.click(one('#b'));
      expect([one('#a').checked, one('#b').checked]).toEqual([true, false]);
      await userEvent.selectOptions(one<HTMLSelectElement>('select'), 'b');
      expect(one<HTMLSelectElement>('select').value).toBe('a');
    } finally {
      app.cleanup();
    }
  });

  test('should leave typing alone until the composition ends', async () => {
    const { app, one } = mount(() => {
      const name = state('');
      return <input value={name()} onInput={() => {}} />;
    });
    try {
      const input = one('input');
      input.focus();
      input.dispatchEvent(new CompositionEvent('compositionstart'));
      input.value = 'n';
      input.dispatchEvent(
        new InputEvent('input', { bubbles: true, isComposing: true })
      );
      input.value = 'に';
      input.dispatchEvent(
        new InputEvent('input', { bubbles: true, isComposing: true })
      );
      await tick();
      expect(input.value).toBe('に');
      input.dispatchEvent(new CompositionEvent('compositionend'));
      await tick();
      expect(input.value).toBe('');
    } finally {
      app.cleanup();
    }
  });

  test('should wait for change when the input handles it', async () => {
    const seen: string[] = [];
    const { app, one } = mount(() => {
      const name = state('');
      return (
        <form onChange={(event: Event) => seen.push(valueOf(event))}>
          <input
            value={name()}
            onInput={() => {}}
            onChange={(event: Event) => name.set(valueOf(event))}
          />
          <button type="button">away</button>
        </form>
      );
    });
    try {
      await userEvent.type(one('input'), 'ann');
      expect(one('input').value).toBe('ann');
      await userEvent.click(one<HTMLButtonElement>('button'));
      expect(one('input').value).toBe('ann');
      expect(seen).toEqual(['ann']);
    } finally {
      app.cleanup();
    }
  });

  test('should leave a field alone when another element handles its input', async () => {
    const { app, one } = mount(() => {
      const name = state('');
      return (
        <form onInput={() => {}}>
          <input value={name()} onChange={() => {}} />
        </form>
      );
    });
    try {
      await userEvent.type(one('input'), 'ann');
      expect(one('input').value).toBe('ann');
    } finally {
      app.cleanup();
    }
  });

  test('should keep what was typed while a debounced handler waits', async () => {
    const { app, one } = mount(() => {
      const query = state('');
      return (
        <>
          <input
            value={query()}
            onInput={debounceEvent(10, (event) => query.set(valueOf(event)))}
          />
          <output>{query()}</output>
        </>
      );
    });
    try {
      await userEvent.type(one('input'), 'ask');
      await tick();
      expect(one('input').value).toBe('ask');
      expect(one<HTMLOutputElement>('output').textContent).toBe('ask');
    } finally {
      app.cleanup();
    }
  });
});
