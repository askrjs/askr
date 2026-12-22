import { afterEach, describe, expect, it } from 'vite-plus/test';
import { state } from '@askrjs/askr';
import { flush } from '@askrjs/askr/testing';
import { Checkbox } from '../../../../src/components/checkbox';
import { Input } from '../../../../src/components/input';
import { flushUpdates, mount, unmount } from '../../test-utils';

describe('optional form values', () => {
  let container: HTMLElement | undefined;

  afterEach(() => {
    unmount(container);
  });

  it('should submit "on" for a checked Checkbox without a value', async () => {
    container = mount(
      <form>
        <Checkbox name="agree" />
      </form>
    );
    await flushUpdates();
    const box = container.querySelector('input')!;

    // Checking it rerenders the Checkbox.
    box.click();
    flush();
    await flushUpdates();

    expect(box.getAttribute('data-state')).toBe('checked');
    expect(Array.from(new FormData(container.querySelector('form')!))).toEqual([
      ['agree', 'on'],
    ]);
  });

  it('should keep typed text when an Input with an undefined value rerenders', async () => {
    let rerender = () => {};
    const Field = () => {
      const count = state(0);
      rerender = () => count.set(count() + 1);
      return <Input data-count={count()} value={undefined} />;
    };
    container = mount(<Field />);
    await flushUpdates();
    const input = container.querySelector('input')!;
    input.value = 'typed';

    rerender();
    flush();
    await flushUpdates();

    expect(input.getAttribute('data-count')).toBe('1');
    expect(input.value).toBe('typed');
  });
});
