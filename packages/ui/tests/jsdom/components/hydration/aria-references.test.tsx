import { afterEach, describe, expect, test } from 'vite-plus/test';
import { cleanupApp, createSPA, hydrateSPA } from '@askrjs/askr/boot';
import { For } from '@askrjs/askr/control';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import {
  Accordion,
  AccordionContent,
  AccordionHeader,
  AccordionItem,
  AccordionTrigger,
} from '../../../../src/components/accordion';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../../../src/components/alert-dialog';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../../../src/components/collapsible';
import {
  Dialog,
  DialogContent,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from '../../../../src/components/dialog';
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownPortal,
  DropdownTrigger,
} from '../../../../src/components/dropdown';
import {
  HoverCard,
  HoverCardContent,
  HoverCardPortal,
  HoverCardTrigger,
} from '../../../../src/components/hover-card';
import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarPortal,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from '../../../../src/components/menubar';
import {
  Popover,
  PopoverContent,
  PopoverPortal,
  PopoverTrigger,
} from '../../../../src/components/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectPortal,
  SelectTrigger,
  SelectValue,
} from '../../../../src/components/select';
import {
  Tooltip,
  TooltipContent,
  TooltipPortal,
  TooltipTrigger,
} from '../../../../src/components/tooltip';
import { flushUpdates } from '../../test-utils';

type Options = {
  id: string;
  defaultOpen: boolean;
  forceMount: boolean;
  portal: boolean;
};

type Family = {
  name: string;
  render: (options: Options) => unknown;
  /** Opens and closes the part; disclosure-like parts toggle on press. */
  toggle: (trigger: HTMLElement) => void;
  close?: (trigger: HTMLElement) => void;
};

const press = (node: HTMLElement) => node.click();
const escape = () =>
  (document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
  );

const families: Family[] = [
  {
    name: 'select',
    toggle: press,
    render: ({ id, defaultOpen, forceMount, portal }) => {
      const content = (
        <SelectContent forceMount={forceMount || undefined}>
          <SelectItem value="a">Alpha</SelectItem>
          <SelectItem value="b">Beta</SelectItem>
        </SelectContent>
      );
      return (
        <Select id={id} defaultOpen={defaultOpen} defaultValue="a">
          <SelectTrigger data-part={id}>
            <SelectValue />
          </SelectTrigger>
          {portal ? <SelectPortal>{content}</SelectPortal> : content}
        </Select>
      );
    },
  },
  {
    name: 'dropdown',
    toggle: press,
    render: ({ id, defaultOpen, forceMount, portal }) => {
      const content = (
        <DropdownContent forceMount={forceMount || undefined}>
          <DropdownItem>One</DropdownItem>
        </DropdownContent>
      );
      return (
        <Dropdown id={id} defaultOpen={defaultOpen}>
          <DropdownTrigger data-part={id}>Menu</DropdownTrigger>
          {portal ? <DropdownPortal>{content}</DropdownPortal> : content}
        </Dropdown>
      );
    },
  },
  {
    name: 'popover',
    toggle: press,
    render: ({ id, defaultOpen, forceMount, portal }) => {
      const content = (
        <PopoverContent forceMount={forceMount || undefined}>
          Body
        </PopoverContent>
      );
      return (
        <Popover id={id} defaultOpen={defaultOpen}>
          <PopoverTrigger data-part={id}>Open</PopoverTrigger>
          {portal ? <PopoverPortal>{content}</PopoverPortal> : content}
        </Popover>
      );
    },
  },
  {
    name: 'hover-card',
    toggle: (node) => node.focus(),
    close: escape,
    render: ({ id, defaultOpen, forceMount, portal }) => {
      const content = (
        <HoverCardContent forceMount={forceMount || undefined}>
          Body
        </HoverCardContent>
      );
      return (
        <HoverCard id={id} defaultOpen={defaultOpen}>
          <HoverCardTrigger data-part={id}>Open</HoverCardTrigger>
          {portal ? <HoverCardPortal>{content}</HoverCardPortal> : content}
        </HoverCard>
      );
    },
  },
  {
    name: 'tooltip',
    toggle: (node) => node.focus(),
    close: escape,
    render: ({ id, defaultOpen, forceMount, portal }) => {
      const content = (
        <TooltipContent side="bottom" forceMount={forceMount || undefined}>
          Tip
        </TooltipContent>
      );
      return (
        <Tooltip id={id} defaultOpen={defaultOpen}>
          <TooltipTrigger data-part={id}>Open</TooltipTrigger>
          {portal ? <TooltipPortal>{content}</TooltipPortal> : content}
        </Tooltip>
      );
    },
  },
  {
    name: 'dialog',
    toggle: press,
    close: escape,
    render: ({ id, defaultOpen, forceMount, portal }) => {
      const content = (
        <DialogContent forceMount={forceMount || undefined}>
          <DialogTitle>Title</DialogTitle>
        </DialogContent>
      );
      return (
        <Dialog id={id} defaultOpen={defaultOpen}>
          <DialogTrigger data-part={id}>Open</DialogTrigger>
          {portal ? <DialogPortal>{content}</DialogPortal> : content}
        </Dialog>
      );
    },
  },
  {
    name: 'alert-dialog',
    toggle: press,
    close: escape,
    render: ({ id, defaultOpen, forceMount, portal }) => {
      const content = (
        <AlertDialogContent forceMount={forceMount || undefined}>
          <AlertDialogTitle>Title</AlertDialogTitle>
        </AlertDialogContent>
      );
      return (
        <AlertDialog id={id} defaultOpen={defaultOpen}>
          <AlertDialogTrigger data-part={id}>Open</AlertDialogTrigger>
          {portal ? <AlertDialogPortal>{content}</AlertDialogPortal> : content}
        </AlertDialog>
      );
    },
  },
  {
    name: 'menubar',
    toggle: press,
    render: ({ id, defaultOpen, forceMount, portal }) => {
      const content = (
        <MenubarContent forceMount={forceMount || undefined}>
          <MenubarItem>New</MenubarItem>
        </MenubarContent>
      );
      return (
        <Menubar id={id} defaultValue={defaultOpen ? 'file' : undefined}>
          <MenubarMenu value="file">
            <MenubarTrigger data-part={id}>File</MenubarTrigger>
            {portal ? <MenubarPortal>{content}</MenubarPortal> : content}
          </MenubarMenu>
        </Menubar>
      );
    },
  },
  {
    name: 'collapsible',
    toggle: press,
    render: ({ id, defaultOpen, forceMount }) => (
      <Collapsible id={id} defaultOpen={defaultOpen}>
        <CollapsibleTrigger data-part={id}>Toggle</CollapsibleTrigger>
        <CollapsibleContent forceMount={forceMount || undefined}>
          Body
        </CollapsibleContent>
      </Collapsible>
    ),
  },
  {
    name: 'accordion',
    toggle: press,
    render: ({ id, defaultOpen, forceMount }) => (
      <Accordion
        id={id}
        type="single"
        collapsible
        defaultValue={defaultOpen ? 'one' : ''}
      >
        <AccordionItem value="one">
          <AccordionHeader>
            <AccordionTrigger data-part={id}>One</AccordionTrigger>
          </AccordionHeader>
          <AccordionContent forceMount={forceMount || undefined}>
            Body
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    ),
  },
];

const REFERENCES = ['aria-controls', 'aria-labelledby', 'aria-describedby'];

function dangling(root: ParentNode, lookup: (id: string) => Element | null) {
  const missing: string[] = [];
  for (const name of REFERENCES) {
    for (const node of root.querySelectorAll(`[${name}]`)) {
      for (const id of node.getAttribute(name)!.split(/\s+/)) {
        if (!lookup(id)) missing.push(`${name}=${id}`);
      }
    }
  }
  return missing;
}

const liveDangling = () =>
  dangling(document.body, (id) => document.getElementById(id));

async function settle() {
  for (let turn = 0; turn < 6; turn += 1) await flushUpdates();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flushUpdates();
}

let mounted: HTMLElement[] = [];

afterEach(() => {
  for (const root of mounted) {
    cleanupApp(root);
    root.remove();
  }
  mounted = [];
});

function host() {
  const root = document.createElement('div');
  document.body.append(root);
  mounted.push(root);
  return root;
}

async function hydrate(Screen: () => unknown) {
  const root = host();
  const registry = createRouteRegistry(() => route('/', Screen as never));
  root.innerHTML = renderToString({ url: window.location.href, registry });
  const template = document.createElement('template');
  template.innerHTML = root.innerHTML;
  expect(
    dangling(template.content, (id) => template.content.getElementById(id))
  ).toEqual([]);
  const server = Array.from(root.querySelectorAll('[data-part]'), (node) =>
    node.getAttribute('aria-controls')
  );
  await hydrateSPA({ root, registry, hydrate: { verifyMarkup: true } });
  await settle();
  expect(liveDangling()).toEqual([]);
  expect(
    Array.from(root.querySelectorAll('[data-part]'), (node) =>
      node.getAttribute('aria-controls')
    )
  ).toEqual(server);
  return root;
}

const controls = (trigger: HTMLElement) => {
  const id = trigger.getAttribute('aria-controls');
  return id === null ? null : document.getElementById(id);
};

async function openAndClose(
  family: Family,
  root: HTMLElement,
  id: string,
  missing = liveDangling
) {
  const find = () => root.querySelector<HTMLElement>(`[data-part="${id}"]`)!;
  const isTooltip = family.name === 'tooltip';
  if (find().getAttribute('data-state') === 'open') {
    if (!isTooltip) expect(controls(find())).not.toBeNull();
    (family.close ?? family.toggle)(find());
    await settle();
    expect(missing()).toEqual([]);
    ((find().getRootNode() as Document).activeElement as HTMLElement)?.blur();
    await settle();
  }
  family.toggle(find());
  await settle();
  expect(missing()).toEqual([]);
  if (!isTooltip && family.name !== 'hover-card') {
    expect(controls(find())).not.toBeNull();
  }
  (family.close ?? family.toggle)(find());
  await settle();
  expect(missing()).toEqual([]);
}

const variants = [
  { defaultOpen: false, forceMount: false, portal: false },
  { defaultOpen: true, forceMount: false, portal: false },
  { defaultOpen: false, forceMount: true, portal: false },
  { defaultOpen: false, forceMount: false, portal: true },
  { defaultOpen: true, forceMount: false, portal: true },
  { defaultOpen: false, forceMount: true, portal: true },
];

describe.each(families)('$name ARIA references', (family) => {
  test.each(variants)(
    'should hydrate server output (open=$defaultOpen force=$forceMount portal=$portal)',
    async (variant) => {
      const root = await hydrate(() =>
        family.render({ id: `${family.name}-one`, ...variant })
      );
      await openAndClose(family, root, `${family.name}-one`);
    }
  );

  test('should hydrate several instances in a For', async () => {
    const root = await hydrate(() => (
      <For each={() => ['x', 'y']} by={(key: string) => key}>
        {(key: string) =>
          family.render({
            id: `${family.name}-${key}`,
            defaultOpen: false,
            forceMount: false,
            portal: false,
          }) as never
        }
      </For>
    ));
    await openAndClose(family, root, `${family.name}-y`);
  });

  test.each([false, true])(
    'should mount on the client without a missing reference (open=%s)',
    async (defaultOpen) => {
      const root = host();
      const registry = createRouteRegistry(() =>
        route(
          '/',
          () =>
            family.render({
              id: `${family.name}-client`,
              defaultOpen,
              forceMount: false,
              portal: false,
            }) as never
        )
      );
      await createSPA({ root, registry });
      await settle();
      expect(liveDangling()).toEqual([]);
      await openAndClose(family, root, `${family.name}-client`);
    }
  );

  test('should hydrate nested in an open dialog', async () => {
    const root = await hydrate(() => (
      <Dialog id="outer" defaultOpen>
        <DialogContent>
          <DialogTitle>Outer</DialogTitle>
          {/* Takes the dialog's initial focus, which would open some triggers. */}
          <button>First</button>
          {
            family.render({
              id: `${family.name}-nested`,
              defaultOpen: false,
              forceMount: false,
              portal: false,
            }) as never
          }
        </DialogContent>
      </Dialog>
    ));
    family.toggle(
      root.querySelector<HTMLElement>(`[data-part="${family.name}-nested"]`)!
    );
    await settle();
    expect(liveDangling()).toEqual([]);
  });
});

test('should open a hover card that an open dialog focuses at start-up', async () => {
  const root = host();
  const registry = createRouteRegistry(() =>
    route('/', () => (
      <Dialog id="outer" defaultOpen>
        <DialogContent>
          <DialogTitle>Outer</DialogTitle>
          <HoverCard id="card">
            <HoverCardTrigger data-part="card">Open</HoverCardTrigger>
            <HoverCardContent>Body</HoverCardContent>
          </HoverCard>
        </DialogContent>
      </Dialog>
    ))
  );
  await createSPA({ root, registry });
  await settle();
  const trigger = root.querySelector<HTMLElement>('[data-part="card"]')!;
  expect(document.activeElement).toBe(trigger);
  expect(controls(trigger)?.textContent).toBe('Body');
});

test('should hydrate and control a menubar submenu', async () => {
  const root = await hydrate(() => (
    <Menubar id="bar">
      <MenubarMenu value="file">
        <MenubarTrigger data-part="file">File</MenubarTrigger>
        <MenubarContent>
          <MenubarSub value="share">
            <MenubarSubTrigger data-part="share">Share</MenubarSubTrigger>
            <MenubarSubContent>
              <MenubarItem>Mail</MenubarItem>
            </MenubarSubContent>
          </MenubarSub>
        </MenubarContent>
      </MenubarMenu>
    </Menubar>
  ));
  const find = (part: string) =>
    root.querySelector<HTMLElement>(`[data-part="${part}"]`)!;
  find('file').click();
  await settle();
  expect(liveDangling()).toEqual([]);
  expect(controls(find('file'))).not.toBeNull();
  expect(find('share').hasAttribute('aria-controls')).toBe(false);
  find('share').click();
  await settle();
  expect(liveDangling()).toEqual([]);
  expect(controls(find('share'))).not.toBeNull();
});

test.each(['select', 'dropdown', 'popover'])(
  'should hydrate an open %s whose content names its own id',
  async (name) => {
    const Screen = () => {
      if (name === 'select') {
        return (
          <Select id="own" defaultOpen>
            <SelectTrigger data-part="own">Pick</SelectTrigger>
            <SelectContent asChild>
              <div id="mine">
                <SelectItem value="a">Alpha</SelectItem>
              </div>
            </SelectContent>
          </Select>
        );
      }
      if (name === 'dropdown') {
        return (
          <Dropdown id="own" defaultOpen>
            <DropdownTrigger data-part="own">Menu</DropdownTrigger>
            <DropdownContent asChild>
              <div id="mine">
                <DropdownItem>One</DropdownItem>
              </div>
            </DropdownContent>
          </Dropdown>
        );
      }
      return (
        <Popover id="own" defaultOpen>
          <PopoverTrigger data-part="own">Open</PopoverTrigger>
          <PopoverContent asChild>
            <div id="mine">Body</div>
          </PopoverContent>
        </Popover>
      );
    };
    const root = await hydrate(Screen);
    expect(controls(root.querySelector('[data-part="own"]')!)).not.toBeNull();
  }
);

test('should open, choose and close a hydrated select and dropdown', async () => {
  let chosen = 0;
  const root = await hydrate(() => (
    <>
      <Select id="choose" defaultValue="a">
        <SelectTrigger data-part="choose">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">Alpha</SelectItem>
          <SelectItem value="b">Beta</SelectItem>
        </SelectContent>
      </Select>
      <Dropdown id="act">
        <DropdownTrigger data-part="act">Menu</DropdownTrigger>
        <DropdownContent>
          <DropdownItem onSelect={() => (chosen += 1)}>One</DropdownItem>
        </DropdownContent>
      </Dropdown>
    </>
  ));
  const find = (part: string) =>
    root.querySelector<HTMLElement>(`[data-part="${part}"]`)!;

  find('choose').click();
  await settle();
  controls(find('choose'))!
    .querySelectorAll<HTMLElement>('[role="option"]')[1]!
    .click();
  await settle();
  expect(find('choose').textContent).toBe('Beta');
  expect(find('choose').hasAttribute('aria-controls')).toBe(false);

  find('act').click();
  await settle();
  controls(find('act'))!
    .querySelector<HTMLElement>('[role="menuitem"]')!
    .click();
  await settle();
  expect(chosen).toBe(1);
  expect(find('act').hasAttribute('aria-controls')).toBe(false);
});

// Nothing in a shadow root can be found through `document`.
describe.each(families)('$name in a shadow root', (family) => {
  test.each(variants)(
    'should hydrate (open=$defaultOpen force=$forceMount portal=$portal)',
    async ({ defaultOpen, forceMount, portal }) => {
      const outer = host();
      const root = document.createElement('div');
      const shadow = outer.attachShadow({ mode: 'open' });
      shadow.append(root);
      mounted.push(root);
      const id = `${family.name}-shadow`;
      const registry = createRouteRegistry(() =>
        route(
          '/',
          () => family.render({ id, defaultOpen, forceMount, portal }) as never
        )
      );
      root.innerHTML = renderToString({ url: window.location.href, registry });
      const trigger = () =>
        root.querySelector<HTMLElement>(`[data-part="${id}"]`)!;
      const server = trigger().getAttribute('aria-controls');

      await hydrateSPA({ root, registry, hydrate: { verifyMarkup: true } });
      await settle();

      expect(trigger().getAttribute('aria-controls')).toBe(server);
      expect(dangling(root, (name) => shadow.getElementById(name))).toEqual([]);
    }
  );
});
