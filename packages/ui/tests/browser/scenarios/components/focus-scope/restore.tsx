import { state } from '@askrjs/askr';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../../../../src/components/collapsible';
import {
  Dialog,
  DialogContent,
  DialogPortal,
  DialogTrigger,
} from '../../../../../src/components/dialog';
import {
  HoverCard,
  HoverCardContent,
  HoverCardPortal,
  HoverCardTrigger,
} from '../../../../../src/components/hover-card';
import { OverlayHost } from '../../../../../src/components/overlay-host';
import {
  Popover,
  PopoverContent,
  PopoverPortal,
  PopoverTrigger,
} from '../../../../../src/components/popover';
import { mount } from '../../_mount';

export function programmaticClose(root: HTMLElement) {
  let setOpen: (open: boolean) => void = () => {};
  function Fixture() {
    const open = state(false);
    setOpen = open.set;
    return (
      <div>
        <input data-testid="elsewhere" />
        <Popover open={open()} onOpenChange={open.set}>
          <PopoverTrigger>Trigger</PopoverTrigger>
          <PopoverPortal>
            <PopoverContent>
              <button>Inside</button>
            </PopoverContent>
          </PopoverPortal>
        </Popover>
      </div>
    );
  }
  mount(<Fixture />, root);
  return { close: () => setOpen(false) };
}

export function lateCollapsible(root: HTMLElement) {
  let setOpen: (open: boolean) => void = () => {};
  function Fixture() {
    const open = state(false);
    setOpen = open.set;
    return (
      <div>
        <input data-testid="elsewhere" />
        {/* The parent applies the change later, as after a confirmation. */}
        <Collapsible open={open()} onOpenChange={() => {}}>
          <CollapsibleTrigger>Toggle</CollapsibleTrigger>
          <CollapsibleContent>Details</CollapsibleContent>
        </Collapsible>
      </div>
    );
  }
  mount(<Fixture />, root);
  return { open: () => setOpen(true) };
}

export function summaryDialog(root: HTMLElement) {
  mount(
    <Dialog defaultOpen>
      <DialogPortal>
        <DialogContent>
          <button>First</button>
          <details>
            <summary>More</summary>
            <details>
              <summary>Nested</summary>
              Text
            </details>
          </details>
        </DialogContent>
      </DialogPortal>
    </Dialog>,
    root
  );
}

export function emptyDialog(root: HTMLElement) {
  mount(
    <Dialog>
      <DialogTrigger>Open</DialogTrigger>
      <DialogPortal>
        <DialogContent aria-label="Notice">Saved.</DialogContent>
      </DialogPortal>
    </Dialog>,
    root
  );
}

export function hoverCardInDialog(root: HTMLElement) {
  mount(
    <OverlayHost>
      <Dialog defaultOpen>
        <DialogPortal>
          <DialogContent aria-label="Profile">
            <HoverCard>
              <HoverCardTrigger>preview</HoverCardTrigger>
              <HoverCardPortal>
                <HoverCardContent>
                  <a href="#card">card link</a>
                </HoverCardContent>
              </HoverCardPortal>
            </HoverCard>
            <button>After</button>
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </OverlayHost>,
    root
  );
}

export function largeDialog(root: HTMLElement) {
  mount(
    <Dialog defaultOpen>
      <DialogPortal>
        <DialogContent aria-label="Rows">
          <button>First</button>
          {Array.from({ length: 300 }, (_, row) => (
            <div key={row}>
              <span>
                <span>
                  <span>{row}</span>
                </span>
              </span>
            </div>
          ))}
          <button>Last</button>
        </DialogContent>
      </DialogPortal>
    </Dialog>,
    root
  );
  return {
    countStyleReads: () => {
      const original = window.getComputedStyle;
      let reads = 0;
      window.getComputedStyle = (...args) => {
        reads += 1;
        return original(...args);
      };
      const last = [...document.querySelectorAll('button')].find(
        (button) => button.textContent === 'Last'
      )!;
      last.focus();
      last.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          bubbles: true,
          cancelable: true,
        })
      );
      window.getComputedStyle = original;
      return { reads, focused: document.activeElement?.textContent };
    },
  };
}
