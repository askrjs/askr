import { state } from '@askrjs/askr';
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
} from '../../../../../src/components/accordion';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
} from '../../../../../src/components/dropdown';
import {
  Menu,
  MenuContent,
  MenuItem,
} from '../../../../../src/components/menu';
import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from '../../../../../src/components/menubar';
import {
  RadioGroup,
  RadioGroupItem,
} from '../../../../../src/components/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
} from '../../../../../src/components/select';
import {
  ToggleGroup,
  ToggleGroupItem,
} from '../../../../../src/components/toggle-group';
import { VirtualList } from '../../../../../src/components/virtual-list';
import {
  VirtualTable,
  type VirtualTableColumn,
} from '../../../../../src/components/virtual-table';
import { flushUpdates, mount } from '../../_mount';

const items = Array.from({ length: 100 }, (_, index) => ({
  id: `item-${index}`,
  label: `Item ${index}`,
}));

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

async function flushTimes(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) await flushUpdates();
}

/**
 * Scrolls a virtual viewport the way the vitest original did: set
 * `scrollTop`, then dispatch `scroll` synchronously so the window re-renders
 * without waiting on the browser's own scroll event.
 */
async function scrollViewport(
  viewport: HTMLElement,
  top: number,
  flushes: number
): Promise<number> {
  viewport.scrollTo({ top, behavior: 'instant' });
  const scrolledTo = viewport.scrollTop;
  viewport.dispatchEvent(new Event('scroll'));
  await flushTimes(flushes);
  return scrolledTo;
}

function activeText(): string | null {
  return document.activeElement?.textContent?.trim() ?? null;
}

const fixtures: Record<string, () => JSX.Element> = {
  ToggleGroup: () => (
    <ToggleGroup orientation="vertical">
      <VirtualList
        style={{ height: '60px', overflowY: 'auto' }}
        items={items}
        rowHeight={20}
        getKey={(item) => item.id}
        rowComponent={({ item }) => (
          <ToggleGroupItem value={item.id}>{item.label}</ToggleGroupItem>
        )}
      />
    </ToggleGroup>
  ),
  RadioGroup: () => (
    <RadioGroup orientation="vertical">
      <VirtualList
        style={{ height: '60px', overflowY: 'auto' }}
        items={items}
        rowHeight={20}
        getKey={(item) => item.id}
        rowComponent={({ item }) => (
          <RadioGroupItem value={item.id}>{item.label}</RadioGroupItem>
        )}
      />
    </RadioGroup>
  ),
  Menu: () => (
    <Menu>
      <MenuContent>
        <VirtualList
          style={{ height: '60px', overflowY: 'auto' }}
          items={items}
          rowHeight={20}
          getKey={(item) => item.id}
          rowComponent={({ item }) => (
            <MenuItem textValue={item.label}>{item.label}</MenuItem>
          )}
        />
      </MenuContent>
    </Menu>
  ),
  Select: () => (
    <Select open>
      <SelectContent>
        <VirtualList
          style={{ height: '60px', overflowY: 'auto' }}
          items={items}
          rowHeight={20}
          getKey={(item) => item.id}
          rowComponent={({ item }) => (
            <SelectItem value={item.id}>{item.label}</SelectItem>
          )}
        />
      </SelectContent>
    </Select>
  ),
  Dropdown: () => (
    <Dropdown open>
      <DropdownContent>
        <VirtualList
          style={{ height: '60px', overflowY: 'auto' }}
          items={items}
          rowHeight={20}
          getKey={(item) => item.id}
          rowComponent={({ item }) => (
            <DropdownItem value={item.id}>{item.label}</DropdownItem>
          )}
        />
      </DropdownContent>
    </Dropdown>
  ),
  Menubar: () => (
    <Menubar>
      <VirtualList
        style={{ height: '60px', overflowY: 'auto' }}
        items={items}
        rowHeight={20}
        getKey={(item) => item.id}
        rowComponent={({ item }) => (
          <MenubarMenu value={item.id}>
            <MenubarTrigger>{item.label}</MenubarTrigger>
          </MenubarMenu>
        )}
      />
    </Menubar>
  ),
};

export async function compositeBeyondWindow(
  root: HTMLElement,
  options: { name: string }
) {
  const container = mount(fixtures[options.name]!(), root);
  await flushUpdates();
  await nextAnimationFrame();
  await flushUpdates();

  const viewport = () =>
    container.querySelector('[data-slot="virtual-list"]') as HTMLElement;
  const findItem = (label: string) =>
    Array.from(
      container.querySelectorAll<HTMLElement>('[data-roving-index]')
    ).find((node) => node.textContent?.trim() === label);

  return {
    overflow: () => ({
      scrollHeight: viewport().scrollHeight,
      clientHeight: viewport().clientHeight,
    }),
    scrollTo: (top: number) => scrollViewport(viewport(), top, 3),
    rovingIndex: (label: string) =>
      findItem(label)?.dataset.rovingIndex ?? null,
    click: async (label: string) => {
      findItem(label)?.click();
      await flushUpdates();
    },
    focus: (label: string) => {
      findItem(label)?.focus({ preventScroll: true });
      return activeText();
    },
    navigation: () => ({
      visibleStartIndex: Number(viewport().dataset.virtualVisibleStartIndex),
      activeText: activeText(),
    }),
  };
}

export async function menubarMenuSurface(root: HTMLElement) {
  const container = mount(
    <Menubar>
      <MenubarMenu value="actions">
        <MenubarTrigger>Actions</MenubarTrigger>
        <MenubarContent>
          <VirtualList
            style={{ height: '60px', overflowY: 'auto' }}
            items={items}
            rowHeight={20}
            getKey={(item) => item.id}
            rowComponent={({ item }) => (
              <MenubarItem textValue={item.label}>{item.label}</MenubarItem>
            )}
          />
        </MenubarContent>
      </MenubarMenu>
    </Menubar>,
    root
  );
  await flushUpdates();

  const viewport = () =>
    document.querySelector<HTMLElement>(
      '[data-slot="menubar-content"] [data-slot="virtual-list"]'
    )!;
  const renderedItems = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-slot="menubar-item"][data-roving-index]'
      )
    );

  return {
    openMenu: async () => {
      container
        .querySelector<HTMLElement>('[data-slot="menubar-trigger"]')
        ?.click();
      await flushTimes(2);
    },
    scrollTo: (top: number) => scrollViewport(viewport(), top, 3),
    lastRenderedIndex: () =>
      renderedItems().at(-1)?.dataset.rovingIndex ?? null,
    focusFirstRendered: () => {
      renderedItems()[0]?.focus({ preventScroll: true });
      return activeText();
    },
    navigation: () => ({
      visibleStartIndex: Number(viewport().dataset.virtualVisibleStartIndex),
      activeText: activeText(),
    }),
  };
}

export async function virtualTableRows(root: HTMLElement) {
  const columns: readonly VirtualTableColumn<(typeof items)[number]>[] = [
    {
      id: 'item',
      header: 'Item',
      cellComponent: ({ row }) => (
        <ToggleGroupItem value={row.id}>{row.label}</ToggleGroupItem>
      ),
    },
  ];
  const container = mount(
    <ToggleGroup orientation="vertical">
      <VirtualTable
        aria-label="Virtualized composite items"
        style={{ height: '60px', overflowY: 'auto' }}
        rows={items}
        rowHeight={20}
        headerHeight={20}
        getKey={(item) => item.id}
        columns={columns}
      />
    </ToggleGroup>,
    root
  );
  await flushUpdates();

  const viewport = container.querySelector<HTMLElement>(
    '[data-slot="virtual-table"]'
  )!;
  const renderedItems = () =>
    Array.from(container.querySelectorAll<HTMLElement>('[data-roving-index]'));

  return {
    scrollTo: (top: number) => scrollViewport(viewport, top, 3),
    rendered: () =>
      renderedItems().map((item) => ({
        text: item.textContent?.trim() ?? null,
        index: item.dataset.rovingIndex ?? null,
      })),
    clickIndex: async (index: number) => {
      renderedItems()
        .find((node) => Number(node.dataset.rovingIndex) === index)
        ?.click();
      await flushUpdates();
    },
    focusIndex: (index: number) => {
      renderedItems()
        .find((node) => Number(node.dataset.rovingIndex) === index)
        ?.focus({ preventScroll: true });
      return activeText();
    },
    navigation: () => ({
      scrollTop: viewport.scrollTop,
      activeText: activeText(),
    }),
  };
}

export async function rowOwnedComposite(root: HTMLElement) {
  const container = mount(
    <VirtualList
      style={{ height: '60px', overflowY: 'auto' }}
      items={items}
      rowHeight={20}
      getKey={(item) => item.id}
      rowComponent={({ item }) => (
        <ToggleGroup>
          <ToggleGroupItem value={`${item.id}-a`}>A</ToggleGroupItem>
          <ToggleGroupItem value={`${item.id}-b`}>B</ToggleGroupItem>
        </ToggleGroup>
      )}
    />,
    root
  );
  await flushUpdates();

  const viewport = container.querySelector<HTMLElement>(
    '[data-slot="virtual-list"]'
  )!;

  return {
    scrollTo: (top: number) => scrollViewport(viewport, top, 2),
    rowIndices: () =>
      Array.from(
        container.querySelectorAll<HTMLElement>(
          '[data-slot="virtual-list-row"][data-visible="true"]'
        )
      ).map((row) =>
        Array.from(
          row.querySelectorAll<HTMLElement>('[data-roving-index]')
        ).map((item) => item.dataset.rovingIndex)
      ),
  };
}

const many = Array.from({ length: 10_000 }, (_, index) => index);

/** A virtualized list whose items between `from` and `to` are disabled. */
export async function disabledBoundary(
  root: HTMLElement,
  options: {
    name: string;
    from: number;
    to: number;
    header?: number;
    scrollBehavior?: 'smooth';
    count?: number;
  }
) {
  const { name, from, to, header, scrollBehavior = 'auto', count } = options;
  const items = count === undefined ? many : many.slice(0, count);
  let setRowHeight: (height: number) => void = () => {};
  let setCount: (count: number) => void = () => {};
  const list = (row: (index: number) => JSX.Element) => {
    // One component for every render, or focusing a row would replace it.
    const Row = ({ item }: { item: number }) =>
      item === header ? <div>Section</div> : row(item);
    const List = () => {
      const [rowHeight, set] = state(20);
      setRowHeight = set;
      const [shown, show] = state(items);
      setCount = (next) => show(items.slice(0, next));
      return (
        <VirtualList
          style={{ height: '60px', overflowY: 'auto', scrollBehavior }}
          items={shown()}
          rowHeight={rowHeight()}
          getKey={(index) => String(index)}
          rowComponent={Row}
        />
      );
    };
    return <List />;
  };
  const off = (index: number) => index >= from && index <= to;
  const menubarItems = () =>
    list((index) => (
      <MenubarItem disabled={off(index)}>{`Item ${index}`}</MenubarItem>
    ));
  const trees: Record<string, () => JSX.Element> = {
    Menu: () => (
      <Menu>
        <MenuContent>
          {list((index) => (
            <MenuItem disabled={off(index)}>{`Item ${index}`}</MenuItem>
          ))}
        </MenuContent>
      </Menu>
    ),
    Select: () => (
      <Select open>
        <SelectContent>
          {list((index) => (
            <SelectItem value={String(index)} disabled={off(index)}>
              {`Item ${index}`}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ),
    Dropdown: () => (
      <Dropdown open>
        <DropdownContent>
          {list((index) => (
            <DropdownItem value={String(index)} disabled={off(index)}>
              {`Item ${index}`}
            </DropdownItem>
          ))}
        </DropdownContent>
      </Dropdown>
    ),
    Menubar: () => (
      <Menubar>
        {list((index) => (
          <MenubarMenu value={String(index)}>
            <MenubarTrigger disabled={off(index)}>
              {`Item ${index}`}
            </MenubarTrigger>
          </MenubarMenu>
        ))}
      </Menubar>
    ),
    'Menubar menu': () => (
      <Menubar>
        <MenubarMenu value="file">
          <MenubarTrigger>File</MenubarTrigger>
          <MenubarContent>{menubarItems()}</MenubarContent>
        </MenubarMenu>
      </Menubar>
    ),
    'Menubar submenu': () => (
      <Menubar>
        <MenubarMenu value="file">
          <MenubarTrigger>File</MenubarTrigger>
          <MenubarContent>
            <MenubarSub value="share">
              <MenubarSubTrigger>Share</MenubarSubTrigger>
              <MenubarSubContent>{menubarItems()}</MenubarSubContent>
            </MenubarSub>
          </MenubarContent>
        </MenubarMenu>
      </Menubar>
    ),
  };
  mount(trees[name]!(), root);
  await flushUpdates();
  const press = async (slot: string) => {
    document.querySelector<HTMLElement>(`[data-slot="${slot}"]`)?.click();
    await flushTimes(3);
    await nextAnimationFrame();
  };
  if (name.startsWith('Menubar ')) await press('menubar-trigger');
  if (name === 'Menubar submenu') await press('menubar-sub-trigger');
  await nextAnimationFrame();

  const viewport = () =>
    document.querySelector<HTMLElement>('[data-slot="virtual-list"]')!;
  const find = (label: string) =>
    Array.from(
      viewport().querySelectorAll<HTMLElement>('[data-roving-index]')
    ).find((node) => node.textContent?.trim() === label);
  let frame = 0;
  let lost = 0;
  const watch = () => {
    if (document.activeElement === document.body) lost += 1;
    frame = requestAnimationFrame(watch);
  };

  return {
    start: async (index: number) => {
      await scrollViewport(viewport(), index * 20, 3);
      await nextAnimationFrame();
      await nextAnimationFrame();
      find(`Item ${index}`)!.focus();
      await nextAnimationFrame();
      cancelAnimationFrame(frame);
      lost = 0;
      frame = requestAnimationFrame(watch);
      return activeText();
    },
    focused: () => ({ text: activeText(), lost }),
    setRowHeight: (height: number) => setRowHeight(height),
    filter: (length: number) => setCount(length),
  };
}

const sections = Array.from({ length: 200 }, (_, index) => `s${index}`);

export function variableHeightAccordion(root: HTMLElement) {
  mount(
    <Accordion type="single" collapsible>
      <VirtualList
        style={{ height: '200px', overflowY: 'auto' }}
        items={sections}
        rowHeight={30}
        getRowHeight={(_, index) => (index < 100 ? 30 : 90)}
        getKey={(item) => item}
        rowComponent={({ item }) => (
          <AccordionItem value={item}>
            <AccordionTrigger>{item}</AccordionTrigger>
          </AccordionItem>
        )}
      />
    </Accordion>,
    root
  );
}
