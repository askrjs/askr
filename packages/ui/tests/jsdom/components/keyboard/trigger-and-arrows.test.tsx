import { afterEach, describe, expect, test } from 'vite-plus/test';
import { state } from '@askrjs/askr';
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownPortal,
  DropdownTrigger,
} from '../../../../src/components/dropdown';
import {
  HoverCard,
  HoverCardTrigger,
} from '../../../../src/components/hover-card';
import {
  RadioGroup,
  RadioGroupItem,
} from '../../../../src/components/radio-group';
import { flushUpdates, mount, unmount } from '../../test-utils';

let container: HTMLElement | undefined;

afterEach(() => {
  unmount(container);
  container = undefined;
});

async function settle() {
  for (let turn = 0; turn < 6; turn += 1) await flushUpdates();
}

describe('HoverCard trigger focus', () => {
  for (const asChild of [false, true]) {
    test(`should request open once per focus${asChild ? ' with asChild' : ''}`, async () => {
      const calls: boolean[] = [];
      container = mount(
        <HoverCard open={false} onOpenChange={(open) => calls.push(open)}>
          {asChild ? (
            <HoverCardTrigger asChild>
              <a href="#profile">Profile</a>
            </HoverCardTrigger>
          ) : (
            <HoverCardTrigger>Profile</HoverCardTrigger>
          )}
        </HoverCard>
      );
      await settle();

      container.querySelector<HTMLElement>('button, a')!.focus();
      await settle();

      expect(calls).toEqual([true]);
    });
  }
});

describe('RadioGroup arrows', () => {
  for (const orientation of ['vertical', 'horizontal'] as const) {
    test(`should move with all four arrows when ${orientation}`, async () => {
      container = mount(
        <RadioGroup orientation={orientation} defaultValue="a">
          <RadioGroupItem value="a">A</RadioGroupItem>
          <RadioGroupItem value="b">B</RadioGroupItem>
          <RadioGroupItem value="c">C</RadioGroupItem>
        </RadioGroup>
      );
      await settle();
      container.querySelector<HTMLElement>('[role="radio"]')!.focus();

      for (const [key, expected] of [
        ['ArrowRight', 'B'],
        ['ArrowDown', 'C'],
        ['ArrowLeft', 'B'],
        ['ArrowUp', 'A'],
      ]) {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        );
        await settle();
        expect(document.activeElement?.textContent).toBe(expected);
        expect(document.activeElement?.getAttribute('aria-checked')).toBe(
          'true'
        );
      }
    });
  }
});

describe('RadioGroup with another control inside', () => {
  for (const orientation of ['vertical', 'horizontal'] as const) {
    test(`should leave the arrows to a text input when ${orientation}`, async () => {
      container = mount(
        <RadioGroup orientation={orientation} defaultValue="a">
          <RadioGroupItem value="a">A</RadioGroupItem>
          <RadioGroupItem value="other">Other</RadioGroupItem>
          <input aria-label="Other value" />
        </RadioGroup>
      );
      await settle();
      const input = container.querySelector<HTMLElement>(
        'input[aria-label="Other value"]'
      )!;
      input.focus();

      for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
        const event = new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
        });
        input.dispatchEvent(event);
        await settle();
        expect(event.defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(input);
        expect(
          container.querySelector('[aria-checked="true"]')?.textContent
        ).toBe('A');
      }
    });
  }
});

describe('Dropdown trigger arrows', () => {
  const trigger = () =>
    container!.querySelector<HTMLElement>('[data-slot="dropdown-trigger"]')!;
  const press = async (key: string) => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    );
    await settle();
  };

  function Actions() {
    const open = state(false);
    return (
      <Dropdown open={open()} onOpenChange={(next) => open.set(next)}>
        <DropdownTrigger>Actions</DropdownTrigger>
        <DropdownPortal>
          <DropdownContent>
            <DropdownItem>One</DropdownItem>
            <DropdownItem>Two</DropdownItem>
            <DropdownItem>Three</DropdownItem>
            <DropdownItem disabled>Four</DropdownItem>
          </DropdownContent>
        </DropdownPortal>
      </Dropdown>
    );
  }

  test('should open on the last enabled item with ArrowUp, then the first with ArrowDown', async () => {
    container = mount(<Actions />);
    await settle();

    for (const [key, expected] of [
      ['ArrowUp', 'Three'],
      ['ArrowDown', 'One'],
      ['ArrowUp', 'Three'],
    ]) {
      trigger().focus();
      await press(key);
      expect(document.activeElement?.textContent).toBe(expected);
      expect(document.activeElement?.getAttribute('tabindex')).toBe('0');
      await press('Escape');
      expect(trigger().getAttribute('aria-expanded')).toBe('false');
    }
  });
});
