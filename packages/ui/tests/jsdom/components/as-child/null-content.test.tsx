import { afterEach, describe, expect, it } from 'vite-plus/test';
import { state, type State } from '@askrjs/askr';
import {
  Accordion,
  AccordionContent,
  AccordionHeader,
  AccordionItem,
  AccordionTrigger,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogContent,
  DialogPortal,
  DialogTrigger,
  Dropdown,
  DropdownContent,
  DropdownTrigger,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  Menubar,
  MenubarContent,
  MenubarMenu,
  MenubarTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectTrigger,
} from '../../../../src/components';
import { flushUpdates, mount, unmount } from '../../test-utils';

let container: HTMLElement | undefined;

afterEach(() => {
  unmount(container);
  container = undefined;
});

async function settle() {
  for (let index = 0; index < 10; index += 1) await flushUpdates();
}

const trigger = () => document.querySelector<HTMLElement>('#trigger')!;

function Nothing() {
  return null;
}

const cases: [string, (child: () => unknown) => unknown][] = [
  [
    'Collapsible',
    (child) => (
      <Collapsible open>
        <CollapsibleTrigger id="trigger">Open</CollapsibleTrigger>
        <CollapsibleContent asChild>{child()}</CollapsibleContent>
      </Collapsible>
    ),
  ],
  [
    'Accordion',
    (child) => (
      <Accordion type="single" defaultValue="a">
        <AccordionItem value="a">
          <AccordionHeader>
            <AccordionTrigger id="trigger">Open</AccordionTrigger>
          </AccordionHeader>
          <AccordionContent asChild>{child()}</AccordionContent>
        </AccordionItem>
      </Accordion>
    ),
  ],
  [
    'Dialog',
    (child) => (
      <Dialog open>
        <DialogTrigger id="trigger">Open</DialogTrigger>
        <DialogPortal>
          <DialogContent asChild>{child()}</DialogContent>
        </DialogPortal>
      </Dialog>
    ),
  ],
  [
    'Popover',
    (child) => (
      <Popover open>
        <PopoverTrigger id="trigger">Open</PopoverTrigger>
        <PopoverContent asChild>{child()}</PopoverContent>
      </Popover>
    ),
  ],
  [
    'HoverCard',
    (child) => (
      <HoverCard open>
        <HoverCardTrigger id="trigger">Open</HoverCardTrigger>
        <HoverCardContent asChild>{child()}</HoverCardContent>
      </HoverCard>
    ),
  ],
  [
    'Dropdown',
    (child) => (
      <Dropdown open>
        <DropdownTrigger id="trigger">Open</DropdownTrigger>
        <DropdownContent asChild>{child()}</DropdownContent>
      </Dropdown>
    ),
  ],
  [
    'Select',
    (child) => (
      <Select open>
        <SelectTrigger id="trigger">Open</SelectTrigger>
        <SelectContent asChild>{child()}</SelectContent>
      </Select>
    ),
  ],
  [
    'Menubar',
    (child) => (
      <Menubar>
        <MenubarMenu value="a">
          <MenubarTrigger id="trigger">Open</MenubarTrigger>
          <MenubarContent asChild>{child()}</MenubarContent>
        </MenubarMenu>
      </Menubar>
    ),
  ],
];

/** The element the trigger names, or `null` when it names none. */
const controlled = () => {
  const id = trigger().getAttribute('aria-controls');
  if (id === null) return null;
  return document.getElementById(id) ?? 'dangling';
};

describe('asChild content that renders nothing', () => {
  for (const [name, render] of cases) {
    it(`should leave no dangling aria-controls on ${name}`, async () => {
      let rerender!: State<number>;
      const App = () => {
        rerender = state(0);
        return (
          <div data-render={rerender()}>
            {render(() => <Nothing />) as never}
          </div>
        );
      };
      container = mount(<App />);
      await settle();
      if (name === 'Menubar') {
        trigger().click();
        await settle();
      }

      expect(controlled()).toBeNull();
      rerender.set(1);
      await settle();
      expect(controlled()).toBeNull();
    });

    it(`should follow content that comes and goes on ${name}`, async () => {
      let shown!: State<boolean>;
      let rerender!: State<number>;
      function Panel(props: Record<string, unknown>) {
        shown = state(false);
        return shown() ? <div {...props}>Panel</div> : null;
      }
      const App = () => {
        rerender = state(0);
        return (
          <div data-render={rerender()}>{render(() => <Panel />) as never}</div>
        );
      };
      container = mount(<App />);
      await settle();
      if (name === 'Menubar') {
        trigger().click();
        await settle();
      }

      for (const next of [true, false, true]) {
        shown.set(next);
        await settle();
        rerender.set(rerender() + 1);
        await settle();
        if (next) expect(controlled()).toBeInstanceOf(HTMLElement);
        else expect(controlled()).toBeNull();
      }
    });
  }
});
