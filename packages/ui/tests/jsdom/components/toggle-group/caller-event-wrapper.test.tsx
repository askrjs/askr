import { state, type State } from '@askrjs/askr';
import { debounceEvent } from '@askrjs/askr/fx';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import {
  ToggleGroup,
  ToggleGroupItem,
} from '../../../../src/components/toggle-group';
import { flushUpdates, mount, unmount } from '../../test-utils';

let container: HTMLElement | undefined;

afterEach(() => {
  if (container) unmount(container);
  container = undefined;
  vi.useRealTimers();
});

it('should keep a caller’s debounced key handler across renders', async () => {
  vi.useFakeTimers();
  const handled = vi.fn();
  let tick!: State<number>;
  function Toolbar() {
    tick = state(0);
    return (
      <ToggleGroup
        type="single"
        aria-label={`Toolbar ${tick()}`}
        onKeyDown={debounceEvent(100, handled)}
      >
        <ToggleGroupItem value="a">A</ToggleGroupItem>
      </ToggleGroup>
    );
  }
  container = mount(<Toolbar />);
  await flushUpdates();
  const group = () => container!.querySelector('[data-toggle-group]')!;
  for (let index = 1; index <= 5; index++) {
    group().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'x', bubbles: true })
    );
    tick.set(index);
    await flushUpdates();
    vi.advanceTimersByTime(1);
  }
  vi.advanceTimersByTime(200);
  await flushUpdates();

  expect(group().getAttribute('aria-label')).toBe('Toolbar 5');
  expect(handled).toHaveBeenCalledTimes(1);
});
