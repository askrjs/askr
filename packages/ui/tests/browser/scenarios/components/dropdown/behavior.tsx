import type { JSX } from '@askrjs/askr/jsx-runtime';
import { state } from '@askrjs/askr';
import {
  Dropdown,
  DropdownContent,
  DropdownGroup,
  DropdownItem,
  DropdownLabel,
  DropdownPortal,
  DropdownSeparator,
  DropdownTrigger,
} from '../../../../../src/components/dropdown';
import { VirtualList } from '../../../../../src/components/virtual-list';
import { flushUpdates, mount, spy } from '../../_mount';

export function customContentId(
  root: HTMLElement,
  options: { callerAria?: boolean } = {}
) {
  let contentId!: ReturnType<typeof state<string>>;
  function CustomDropdown() {
    contentId = state('caller-dropdown-content');
    return (
      <Dropdown defaultOpen>
        <DropdownTrigger
          aria-controls={
            options.callerAria ? 'caller-owned-controls' : undefined
          }
        >
          Open
        </DropdownTrigger>
        <DropdownPortal>
          <DropdownContent id={() => contentId()}>
            <DropdownItem>One</DropdownItem>
          </DropdownContent>
        </DropdownPortal>
      </Dropdown>
    );
  }
  mount(<CustomDropdown />, root);
  return {
    updateId: async () => {
      contentId.set('updated-dropdown-content');
      await flushUpdates();
    },
  };
}

export function ownKeyboardCaller(
  root: HTMLElement,
  options: { cancel?: boolean; target?: 'trigger' | 'item' } = {}
) {
  let calls = 0;
  const onKeyDown = (event: KeyboardEvent) => {
    calls += 1;
    if (options.cancel) event.preventDefault();
  };
  mount(
    <Dropdown defaultOpen={options.target === 'item'}>
      <DropdownTrigger
        data-caller="preserved"
        onKeyDown={options.target === 'trigger' ? onKeyDown : undefined}
      >
        Open
      </DropdownTrigger>
      <DropdownPortal>
        <DropdownContent>
          <DropdownItem
            data-caller="preserved"
            onKeyDown={options.target === 'item' ? onKeyDown : undefined}
          >
            One
          </DropdownItem>
          <DropdownItem>Two</DropdownItem>
        </DropdownContent>
      </DropdownPortal>
    </Dropdown>,
    root
  );
  return { calls: () => calls };
}

export function callerCancellation(root: HTMLElement) {
  let calls = 0;
  mount(
    <Dropdown defaultOpen>
      <DropdownTrigger>Open</DropdownTrigger>
      <DropdownPortal>
        <DropdownContent
          data-caller="preserved"
          onKeyDown={(event) => {
            calls += 1;
            event.preventDefault();
          }}
        >
          <DropdownItem>One</DropdownItem>
          <DropdownItem>Two</DropdownItem>
        </DropdownContent>
      </DropdownPortal>
    </Dropdown>,
    root
  );
  return { calls: () => calls };
}

export function toggleExpansion(root: HTMLElement): void {
  mount(
    <Dropdown>
      <DropdownTrigger>Open dropdown</DropdownTrigger>
      <DropdownPortal>
        <DropdownContent>
          <DropdownItem>Archive</DropdownItem>
        </DropdownContent>
      </DropdownPortal>
    </Dropdown>,
    root
  );
}

export function asChildPartRefs(root: HTMLElement) {
  const refs = {
    trigger: { current: null as HTMLButtonElement | null },
    content: { current: null as HTMLElement | null },
    group: { current: null as HTMLDivElement | null },
    label: { current: null as HTMLSpanElement | null },
    item: { current: null as HTMLAnchorElement | null },
    separator: { current: null as HTMLDivElement | null },
  };
  mount(
    <Dropdown defaultOpen>
      <DropdownTrigger asChild>
        <button ref={refs.trigger} data-testid="trigger-ref">
          Open dropdown
        </button>
      </DropdownTrigger>
      <DropdownPortal>
        <DropdownContent asChild>
          <section ref={refs.content} data-testid="content-ref">
            <DropdownGroup asChild>
              <div ref={refs.group} data-testid="group-ref">
                <DropdownLabel asChild>
                  <span ref={refs.label} data-testid="label-ref">
                    Actions
                  </span>
                </DropdownLabel>
                <DropdownItem asChild>
                  <a ref={refs.item} data-testid="item-ref" href="#action">
                    Archive
                  </a>
                </DropdownItem>
                <DropdownSeparator asChild>
                  <div ref={refs.separator} data-testid="separator-ref" />
                </DropdownSeparator>
              </div>
            </DropdownGroup>
          </section>
        </DropdownContent>
      </DropdownPortal>
    </Dropdown>,
    root
  );

  const matchesHost = (ref: { current: Element | null }, selector: string) =>
    ref.current === document.querySelector(selector);
  return {
    refs: () => ({
      trigger: matchesHost(refs.trigger, '[data-testid="trigger-ref"]'),
      content: matchesHost(refs.content, '[data-testid="content-ref"]'),
      group: matchesHost(refs.group, '[data-testid="group-ref"]'),
      label: matchesHost(refs.label, '[data-testid="label-ref"]'),
      item: matchesHost(refs.item, '[data-testid="item-ref"]'),
      separator: matchesHost(refs.separator, '[data-testid="separator-ref"]'),
    }),
  };
}

export function callerStateAriaOverrides(root: HTMLElement): void {
  mount(
    <Dropdown defaultOpen>
      <DropdownTrigger
        aria-expanded={false}
        aria-haspopup="listbox"
        disabled
        aria-disabled={false}
      >
        Open dropdown
      </DropdownTrigger>
      <DropdownPortal>
        <DropdownContent>
          <DropdownItem disabled aria-disabled={false}>
            Disabled action
          </DropdownItem>
          <DropdownItem>Enabled action</DropdownItem>
        </DropdownContent>
      </DropdownPortal>
    </Dropdown>,
    root
  );
}

export async function focusedItemDisabled(root: HTMLElement) {
  let disabled!: ReturnType<typeof state<boolean>>;
  function DynamicDropdown() {
    disabled = state(false);
    return (
      <Dropdown defaultOpen>
        <DropdownTrigger>Open dropdown</DropdownTrigger>
        <DropdownPortal>
          <DropdownContent>
            <DropdownItem disabled={disabled()}>Archive</DropdownItem>
            <DropdownItem>Delete</DropdownItem>
          </DropdownContent>
        </DropdownPortal>
      </Dropdown>
    );
  }

  mount(<DynamicDropdown />, root);
  await flushUpdates();
  await flushUpdates();
  return {
    disableArchive: async () => {
      disabled.set(true);
      await flushUpdates();
      await flushUpdates();
    },
  };
}

export async function themedVariants(root: HTMLElement): Promise<void> {
  mount(
    <Dropdown defaultOpen>
      <DropdownTrigger variant="ghost" size="icon" aria-label="Open menu">
        Menu
      </DropdownTrigger>
      <DropdownPortal>
        <DropdownContent>
          <DropdownItem variant="destructive" asChild>
            <a href="/logout">Sign out</a>
          </DropdownItem>
        </DropdownContent>
      </DropdownPortal>
    </Dropdown>,
    root
  );
  await flushUpdates();
}

export async function nestedComposition(root: HTMLElement): Promise<void> {
  mount(
    <Dropdown defaultOpen>
      <DropdownTrigger>Open dropdown</DropdownTrigger>
      <DropdownPortal>
        <DropdownContent>
          <div>
            <DropdownItem>Archive</DropdownItem>
          </div>
          <div>
            <DropdownItem>Delete</DropdownItem>
          </div>
        </DropdownContent>
      </DropdownPortal>
    </Dropdown>,
    root
  );
  await flushUpdates();
  await flushUpdates();
}

export async function allItemsDisabled(root: HTMLElement): Promise<void> {
  mount(
    <Dropdown defaultOpen>
      <DropdownTrigger>Open dropdown</DropdownTrigger>
      <DropdownPortal>
        <DropdownContent>
          <DropdownItem disabled>Archive</DropdownItem>
          <DropdownItem disabled>Delete</DropdownItem>
        </DropdownContent>
      </DropdownPortal>
    </Dropdown>,
    root
  );
  await flushUpdates();
  await flushUpdates();
}

export function menuButton(root: HTMLElement) {
  const onArchiveSelect = spy();
  mount(
    <div>
      <Dropdown>
        <DropdownTrigger>Open database menu</DropdownTrigger>
        <DropdownPortal>
          <DropdownContent>
            <DropdownItem>Alpha</DropdownItem>
            <DropdownItem textValue="Database1" disabled>
              Disabled database
            </DropdownItem>
            <DropdownItem textValue="Database2">Primary database</DropdownItem>
            <DropdownItem
              asChild
              textValue="Database Archive"
              onSelect={onArchiveSelect}
            >
              <span>Archived database</span>
            </DropdownItem>
          </DropdownContent>
        </DropdownPortal>
      </Dropdown>
      <button type="button" data-testid="after-dropdown">
        After dropdown
      </button>
    </div>,
    root
  );
  return { archiveSelectCount: () => onArchiveSelect.count() };
}

export async function asChildSpace(root: HTMLElement) {
  const onSelect = spy();
  mount(
    <Dropdown defaultOpen>
      <DropdownTrigger>Open</DropdownTrigger>
      <DropdownPortal>
        <DropdownContent>
          <DropdownItem asChild onSelect={onSelect}>
            <span>Archive</span>
          </DropdownItem>
        </DropdownContent>
      </DropdownPortal>
    </Dropdown>,
    root
  );
  await flushUpdates();
  await flushUpdates();
  return { selectCount: () => onSelect.count() };
}

function captureMountError(element: JSX.Element, root: HTMLElement): string {
  try {
    mount(element, root);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

export function orphanContent(root: HTMLElement) {
  const message = captureMountError(
    <DropdownPortal>
      <DropdownContent>
        <DropdownItem>Orphan</DropdownItem>
      </DropdownContent>
    </DropdownPortal>,
    root
  );
  return { message: () => message };
}

export function itemWithinDropdown(root: HTMLElement): void {
  mount(
    <Dropdown defaultOpen>
      <DropdownTrigger>Open</DropdownTrigger>
      <DropdownPortal>
        <DropdownItem>Orphan</DropdownItem>
      </DropdownPortal>
    </Dropdown>,
    root
  );
}

export function orphanTrigger(root: HTMLElement) {
  const message = captureMountError(
    <DropdownTrigger>Orphan</DropdownTrigger>,
    root
  );
  return { message: () => message };
}

export async function rtlVertical(root: HTMLElement): Promise<void> {
  mount(
    <div dir="rtl">
      <Dropdown defaultOpen>
        <DropdownTrigger>Open dropdown</DropdownTrigger>
        <DropdownPortal>
          <DropdownContent>
            <DropdownItem>Archive</DropdownItem>
            <DropdownItem>Duplicate</DropdownItem>
          </DropdownContent>
        </DropdownPortal>
      </Dropdown>
    </div>,
    root
  );
  await flushUpdates();
  await flushUpdates();
}

export function ancestorCancellation(root: HTMLElement): void {
  mount(
    <Dropdown>
      <DropdownTrigger asChild>
        <span>Open menu</span>
      </DropdownTrigger>
      <DropdownPortal>
        <DropdownContent>
          <DropdownItem>Action</DropdownItem>
        </DropdownContent>
      </DropdownPortal>
    </Dropdown>,
    root
  );
}

export function closedLongMenu(
  root: HTMLElement,
  options: { virtual?: boolean } = {}
) {
  const items = Array.from({ length: 100 }, (_, index) => `Item ${index}`);
  mount(
    <Dropdown>
      <DropdownTrigger>Open long menu</DropdownTrigger>
      <DropdownPortal>
        <DropdownContent>
          {options.virtual ? (
            <VirtualList
              style={{ height: '60px', overflowY: 'auto' }}
              items={items}
              rowHeight={20}
              getKey={(item) => item}
              rowComponent={({ item }) => (
                <DropdownItem value={item}>{item}</DropdownItem>
              )}
            />
          ) : (
            items
              .slice(0, 3)
              .map((item) => <DropdownItem key={item}>{item}</DropdownItem>)
          )}
        </DropdownContent>
      </DropdownPortal>
    </Dropdown>,
    root
  );
}
