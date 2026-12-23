import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { state, type State } from '@askrjs/askr';
import { debounceEvent } from '@askrjs/askr/fx';
import { DebouncedInput } from '../../../../src/components/input';
import { flushUpdates, mount, unmount } from '../../test-utils';

let container: HTMLElement | undefined;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  unmount(container);
  container = undefined;
  vi.useRealTimers();
});

async function type(value: string) {
  const input = container!.querySelector('input')!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await flushUpdates();
}

const valueOf = (event: Event) => (event.target as HTMLInputElement).value;

it('should keep an onInput timer across rerenders beside the settled value', async () => {
  const inputs: string[] = [];
  const settled: string[] = [];
  let text!: State<string>;
  const Search = () => {
    text = state('');
    return (
      <DebouncedInput
        debounceMs={50}
        data-text={text()}
        onDebouncedInput={(value) => settled.push(value)}
        onInput={debounceEvent(200, (event) => inputs.push(valueOf(event)))}
      />
    );
  };
  container = mount(<Search />);

  for (const value of ['a', 'ab', 'abc']) {
    await type(value);
    text.set(value);
    await flushUpdates();
    await vi.advanceTimersByTimeAsync(10);
  }
  await vi.advanceTimersByTimeAsync(300);

  expect(inputs).toEqual(['abc']);
  expect(settled).toEqual(['abc']);
});

it('should follow a changed and a removed onInput and cancel on unmount', async () => {
  const calls: string[] = [];
  let name!: State<string>;
  const Search = () => {
    name = state('A');
    const id = name();
    return (
      <DebouncedInput
        onInput={
          id
            ? debounceEvent(100, (event) =>
                calls.push(`${id}=${valueOf(event)}`)
              )
            : undefined
        }
      />
    );
  };
  container = mount(<Search />);
  const rename = async (next: string) => {
    name.set(next);
    await flushUpdates();
  };

  await type('one');
  await rename('B');
  await vi.advanceTimersByTimeAsync(100);
  expect(calls).toEqual(['A=one']);

  await type('two');
  await rename('');
  await type('two');
  await vi.advanceTimersByTimeAsync(100);
  expect(calls).toEqual(['A=one', 'B=two']);

  await rename('C');
  await type('three');
  unmount(container);
  container = undefined;
  await vi.advanceTimersByTimeAsync(200);
  expect(calls).toEqual(['A=one', 'B=two']);
});
