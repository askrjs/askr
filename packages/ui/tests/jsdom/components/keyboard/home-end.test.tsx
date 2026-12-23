import { afterEach, describe, expect, test } from 'vite-plus/test';
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownPortal,
  DropdownTrigger,
} from '../../../../src/components/dropdown';
import { Menu, MenuContent, MenuItem } from '../../../../src/components/menu';
import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from '../../../../src/components/menubar';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectPortal,
  SelectTrigger,
  SelectValue,
} from '../../../../src/components/select';
import { flushUpdates, mount, unmount } from '../../test-utils';

let container: HTMLElement | undefined;

afterEach(() => {
  unmount(container);
  container = undefined;
});

async function settle() {
  for (let turn = 0; turn < 6; turn += 1) await flushUpdates();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flushUpdates();
}

const byText = (text: string) =>
  Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="option"]')
  ).find((node) => node.textContent?.trim() === text)!;

const active = () => document.activeElement?.textContent?.trim();

async function press(
  key: string,
  init: KeyboardEventInit = {},
  target: Element = document.activeElement!
) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  await settle();
  return event;
}

/** Disabled first and last items, a wrapper element, and a text field. */
function items(Item: (props: never) => unknown) {
  const Part = Item as (props: Record<string, unknown>) => never;
  return (
    <>
      <Part value="none" disabled>
        Off first
      </Part>
      <div>
        <Part value="one">One</Part>
      </div>
      <Part value="two">Two</Part>
      <input aria-label="filter" />
      <div>
        <Part value="three">Three</Part>
        <Part value="last" disabled>
          Off last
        </Part>
      </div>
    </>
  );
}

const families: Array<[string, (portal: boolean) => unknown, string?]> = [
  [
    'menu',
    () => (
      <Menu>
        <MenuContent>{items(MenuItem)}</MenuContent>
      </Menu>
    ),
  ],
  [
    'select',
    (portal) => {
      const content = <SelectContent>{items(SelectItem)}</SelectContent>;
      return (
        <Select>
          <SelectTrigger data-open>
            <SelectValue placeholder="Pick" />
          </SelectTrigger>
          {portal ? <SelectPortal>{content}</SelectPortal> : content}
        </Select>
      );
    },
  ],
  [
    'dropdown',
    (portal) => {
      const content = <DropdownContent>{items(DropdownItem)}</DropdownContent>;
      return (
        <Dropdown>
          <DropdownTrigger data-open>Actions</DropdownTrigger>
          {portal ? <DropdownPortal>{content}</DropdownPortal> : content}
        </Dropdown>
      );
    },
  ],
  [
    'menubar menu',
    () => (
      <Menubar>
        <MenubarMenu value="file">
          <MenubarTrigger data-open>File</MenubarTrigger>
          <MenubarContent>{items(MenubarItem)}</MenubarContent>
        </MenubarMenu>
      </Menubar>
    ),
  ],
  [
    'menubar submenu',
    () => (
      <Menubar>
        <MenubarMenu value="file">
          <MenubarTrigger data-open>File</MenubarTrigger>
          <MenubarContent>
            <MenubarItem>Parent first</MenubarItem>
            <MenubarSub value="share">
              <MenubarSubTrigger data-sub>Share</MenubarSubTrigger>
              <MenubarSubContent>{items(MenubarItem)}</MenubarSubContent>
            </MenubarSub>
            <MenubarItem>Parent last</MenubarItem>
          </MenubarContent>
        </MenubarMenu>
      </Menubar>
    ),
  ],
];

describe.each(families)('%s Home and End', (name, render) => {
  async function open(portal = false) {
    container = mount(render(portal) as never);
    await settle();
    document.querySelector<HTMLElement>('[data-open]')?.click();
    await settle();
    document.querySelector<HTMLElement>('[data-sub]')?.click();
    await settle();
    byText('Two').focus();
    await settle();
  }

  const portals = name === 'select' || name === 'dropdown';

  test.each(portals ? [false, true] : [false])(
    'should move to the first and last enabled item (portal=%s)',
    async (portal) => {
      await open(portal);

      expect((await press('End')).defaultPrevented).toBe(true);
      expect(active()).toBe('Three');
      expect((await press('Home')).defaultPrevented).toBe(true);
      expect(active()).toBe('One');
      expect(byText('One').tabIndex).toBe(0);
    }
  );

  test.each(['ctrlKey', 'altKey', 'metaKey'])(
    'should leave a modified key to the browser (%s)',
    async (modifier) => {
      await open();

      for (const key of ['Home', 'End']) {
        const event = await press(key, { [modifier]: true });
        expect(event.defaultPrevented).toBe(false);
        expect(active()).toBe('Two');
      }
    }
  );

  function content() {
    return byText('Two').closest<HTMLElement>(
      '[role="menu"], [role="listbox"]'
    )!;
  }

  test('should leave the keys to a text field inside a shadow root', async () => {
    await open();
    const host = content().appendChild(document.createElement('div'));
    const field = document.createElement('input');
    host.attachShadow({ mode: 'open' }).append(field);
    field.focus();

    for (const key of ['Home', 'End']) {
      const event = await press(key, { composed: true }, field);
      expect(event.defaultPrevented).toBe(false);
      expect(host.shadowRoot!.activeElement).toBe(field);
    }
  });

  test.each(['checkbox', 'radio', 'button', 'submit', 'color', 'file'])(
    'should move on from a %s input in the content',
    async (type) => {
      await open();
      const field = content().appendChild(document.createElement('input'));
      field.type = type;
      field.focus();

      expect((await press('End')).defaultPrevented).toBe(true);
      expect(active()).toBe('Three');
    }
  );

  test.each(['text', 'search', 'email', 'number', 'range', 'date', 'time'])(
    'should leave the keys to a %s input in the content',
    async (type) => {
      await open();
      const field = content().appendChild(document.createElement('input'));
      field.type = type;
      field.focus();

      expect((await press('Home')).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(field);
    }
  );

  test.each(['textarea', 'select', 'div'])(
    'should leave the keys to a %s that uses them',
    async (tag) => {
      await open();
      const field = content().appendChild(document.createElement(tag));
      // jsdom does not implement contenteditable itself.
      if (tag === 'div') {
        field.tabIndex = 0;
        Object.defineProperty(field, 'isContentEditable', { value: true });
      }
      field.focus();

      expect((await press('End')).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(field);
    }
  );

  test('should leave the keys to a text field in the content', async () => {
    await open();
    const field =
      document.querySelector<HTMLInputElement>('input[aria-label]')!;
    field.focus();

    for (const key of ['Home', 'End']) {
      const event = await press(key);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(field);
    }
  });
});

describe.each([true, false])(
  'menubar triggers Home and End (loop=%s)',
  (loop) => {
    test('should move to the first and last enabled trigger', async () => {
      container = mount(
        <Menubar loop={loop}>
          <MenubarMenu value="a">
            <MenubarTrigger disabled>Off</MenubarTrigger>
          </MenubarMenu>
          <div>
            <MenubarMenu value="b">
              <MenubarTrigger>File</MenubarTrigger>
            </MenubarMenu>
          </div>
          <MenubarMenu value="c">
            <MenubarTrigger>Edit</MenubarTrigger>
          </MenubarMenu>
          <MenubarMenu value="d">
            <MenubarTrigger>View</MenubarTrigger>
          </MenubarMenu>
          <MenubarMenu value="e">
            <MenubarTrigger disabled>Gone</MenubarTrigger>
          </MenubarMenu>
        </Menubar>
      );
      await settle();
      byText('Edit').focus();
      await settle();

      expect((await press('End', { ctrlKey: true })).defaultPrevented).toBe(
        false
      );
      expect(active()).toBe('Edit');
      expect((await press('End')).defaultPrevented).toBe(true);
      expect(active()).toBe('View');
      expect((await press('Home')).defaultPrevented).toBe(true);
      expect(active()).toBe('File');
    });
  }
);
