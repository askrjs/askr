import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { state } from '@askrjs/askr';
import { DebouncedInput } from '../../../../src/components/input';
import { flushUpdates, mount, unmount } from '../../test-utils';

describe('DebouncedInput with a value', () => {
  let container: HTMLElement | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    unmount(container);
    container = undefined;
    vi.useRealTimers();
  });

  it('should keep what was typed until the value changes', async () => {
    let setQuery: (next: string) => void = () => {};
    const Search = () => {
      const [query, set] = state('');
      setQuery = set;
      return (
        <DebouncedInput
          value={query()}
          debounceMs={50}
          onDebouncedInput={set}
        />
      );
    };
    container = mount(<Search />);
    const input = container.querySelector('input')!;
    const type = async (text: string) => {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await flushUpdates();
    };

    await type('a');
    await type('as');
    expect(input.value).toBe('as');

    await vi.advanceTimersByTimeAsync(50);
    await flushUpdates();
    expect(input.value).toBe('as');

    setQuery('');
    await flushUpdates();
    expect(input.value).toBe('');

    await type('b');
    expect(input.value).toBe('b');
  });

  it('should show the value again after its form is reset', async () => {
    const settled = vi.fn();
    const Search = () => {
      const [query] = state('init');
      return (
        <form>
          <DebouncedInput
            value={query()}
            debounceMs={50}
            onDebouncedInput={settled}
          />
        </form>
      );
    };
    container = mount(<Search />);
    const input = container.querySelector('input')!;
    input.value = 'initx';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUpdates();
    expect(input.value).toBe('initx');
    expect(input.defaultValue).toBe('init');

    container.querySelector('form')!.reset();
    await vi.advanceTimersByTimeAsync(100);
    await flushUpdates();

    expect(input.value).toBe('init');
    expect(settled).not.toHaveBeenCalled();
  });
});
