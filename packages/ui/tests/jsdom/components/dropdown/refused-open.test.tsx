import { afterEach, describe, expect, it } from 'vite-plus/test';
import { state } from '@askrjs/askr';
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownTrigger,
} from '../../../../src/components/dropdown';
import { flushUpdates, mount, unmount } from '../../test-utils';

let container: HTMLElement | undefined;

afterEach(() => {
  unmount(container);
  container = undefined;
});

async function settle() {
  for (let index = 0; index < 10; index += 1) await flushUpdates();
}

const element = (selector: string) =>
  document.querySelector<HTMLElement>(selector)!;

async function arrowUp() {
  element('#trigger').focus();
  element('#trigger').dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'ArrowUp',
      bubbles: true,
      cancelable: true,
    })
  );
  await settle();
}

function Menu(props: { accept: boolean }) {
  const open = state(false);
  return (
    <>
      <button id="code" onClick={() => open.set(true)}>
        Open from code
      </button>
      <Dropdown
        open={open()}
        onOpenChange={(next) => {
          if (props.accept || !next) open.set(next);
        }}
      >
        <DropdownTrigger id="trigger">Menu</DropdownTrigger>
        <DropdownContent>
          <DropdownItem>First</DropdownItem>
          <DropdownItem>Last</DropdownItem>
        </DropdownContent>
      </Dropdown>
    </>
  );
}

describe('controlled Dropdown and ArrowUp', () => {
  it('should focus the last item when the owner opens', async () => {
    container = mount(<Menu accept />);
    await settle();

    await arrowUp();

    expect(document.activeElement?.textContent).toBe('Last');
  });

  it('should focus the first item when opened from code after a refusal', async () => {
    container = mount(<Menu accept={false} />);
    await settle();
    await arrowUp();
    expect(element('#trigger').getAttribute('aria-expanded')).toBe('false');

    element('#code').click();
    await settle();

    expect(document.activeElement?.textContent).toBe('First');
  });
});
