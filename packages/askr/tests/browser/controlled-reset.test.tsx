import { afterEach, expect, test } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';
import { state, type State } from '@askrjs/askr';
import {
  createTestContainer,
  flushScheduler,
} from '../../test-utils/render/test-renderer';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function mount(component: () => unknown): HTMLDivElement {
  const { container, cleanup } = createTestContainer();
  cleanups.push(() => {
    cleanupApp(container);
    cleanup();
  });
  createIsland({ root: container, component: component as never });
  flushScheduler();
  return container;
}

test('should keep a controlled textarea at its state across a form reset', () => {
  let text!: State<string>;
  const container = mount(() => {
    text = state('first');
    return (
      <form>
        <textarea name="plain" value={text()} />
        <textarea name="bound" value={text} />
      </form>
    );
  });
  const shown = () =>
    Array.from(container.querySelectorAll('textarea'), (el) => el.value);

  text.set('second');
  flushScheduler();
  container.querySelector('form')!.reset();

  expect(shown()).toEqual(['second', 'second']);
});

test('should keep half-typed number text when something else rerenders', async () => {
  let other!: State<number>;
  let amount!: State<number>;
  const container = mount(() => {
    amount = state(5);
    other = state(0);
    return (
      <div data-other={other()}>
        <input
          type="number"
          value={amount()}
          onInput={(event: Event) => {
            const typed = (event.target as HTMLInputElement).value;
            if (typed !== '') amount.set(Number(typed));
          }}
        />
      </div>
    );
  });
  const input = container.querySelector('input')!;
  input.focus();
  input.select();
  await userEvent.keyboard('5e');
  flushScheduler();
  expect(input.validity.badInput).toBe(true);

  other.set(1);
  flushScheduler();
  expect(input.validity.badInput).toBe(true);
  await userEvent.keyboard('2');
  flushScheduler();
  expect(input.value).toBe('5e2');

  // A new value from the state still replaces what was typed.
  await userEvent.keyboard('e');
  amount.set(7);
  flushScheduler();
  expect(input.value).toBe('7');
});

test('should show the state an onReset handler sets in a controlled textarea', () => {
  let text!: State<string>;
  const container = mount(() => {
    text = state('first');
    return (
      <form onReset={() => text.set('cleared')}>
        <textarea value={text()} />
      </form>
    );
  });
  const textarea = container.querySelector('textarea')!;
  text.set('second');
  flushScheduler();
  container.querySelector('form')!.reset();
  flushScheduler();

  expect(textarea.value).toBe('cleared');
});

test('should undo typing in a controlled textarea as in a plain one', async () => {
  const container = mount(() => {
    const text = state('');
    return (
      <div>
        <textarea />
        <textarea
          value={text()}
          onInput={(event: Event) =>
            text.set((event.target as HTMLTextAreaElement).value)
          }
        />
      </div>
    );
  });
  const undone: string[] = [];
  for (const textarea of container.querySelectorAll('textarea')) {
    textarea.focus();
    await userEvent.keyboard('abc');
    flushScheduler();
    document.execCommand('undo');
    flushScheduler();
    undone.push(textarea.value);
  }

  expect(undone[1]).toBe(undone[0]);
});

test('should show new children of a textarea whose value is removed', () => {
  let value!: State<string | undefined>;
  let text!: State<string>;
  const container = mount(() => {
    value = state<string | undefined>('one');
    text = state('one');
    return <textarea value={value()}>{text()}</textarea>;
  });
  value.set(undefined);
  flushScheduler();
  text.set('two');
  flushScheduler();

  expect(container.querySelector('textarea')!.textContent).toBe('two');
});
