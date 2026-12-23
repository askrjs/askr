import { afterEach, describe, expect, test } from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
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

type Side = 'top' | 'right' | 'bottom' | 'left';
type Align = 'start' | 'center' | 'end';
type Placement = { side?: Side; align?: Align };

const families: Array<
  [string, (placement: Placement, portal: boolean) => unknown]
> = [
  [
    'tooltip',
    (placement, portal) => {
      const content = <TooltipContent {...placement}>tip</TooltipContent>;
      return (
        <Tooltip defaultOpen>
          <TooltipTrigger>t</TooltipTrigger>
          {portal ? <TooltipPortal>{content}</TooltipPortal> : content}
        </Tooltip>
      );
    },
  ],
  [
    'popover',
    (placement, portal) => {
      const content = <PopoverContent {...placement}>Body</PopoverContent>;
      return (
        <Popover defaultOpen>
          <PopoverTrigger>t</PopoverTrigger>
          {portal ? <PopoverPortal>{content}</PopoverPortal> : content}
        </Popover>
      );
    },
  ],
  [
    'hover-card',
    (placement, portal) => {
      const content = <HoverCardContent {...placement}>Body</HoverCardContent>;
      return (
        <HoverCard defaultOpen>
          <HoverCardTrigger>t</HoverCardTrigger>
          {portal ? <HoverCardPortal>{content}</HoverCardPortal> : content}
        </HoverCard>
      );
    },
  ],
  [
    'dropdown',
    (placement, portal) => {
      const content = (
        <DropdownContent {...placement}>
          <DropdownItem>One</DropdownItem>
        </DropdownContent>
      );
      return (
        <Dropdown defaultOpen>
          <DropdownTrigger>t</DropdownTrigger>
          {portal ? <DropdownPortal>{content}</DropdownPortal> : content}
        </Dropdown>
      );
    },
  ],
  [
    'select',
    (placement, portal) => {
      const content = (
        <SelectContent {...placement}>
          <SelectItem value="a">Alpha</SelectItem>
        </SelectContent>
      );
      return (
        <Select defaultOpen defaultValue="a">
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          {portal ? <SelectPortal>{content}</SelectPortal> : content}
        </Select>
      );
    },
  ],
];

const placements: Placement[] = [{}];
for (const side of ['top', 'right', 'bottom', 'left'] as const) {
  for (const align of ['start', 'center', 'end'] as const) {
    placements.push({ side, align });
  }
}

// jsdom measures every box as empty at the viewport's corner, so there is no
// room above or to the left and positioning flips those sides.
const resolved: Record<Side, Side> = {
  top: 'bottom',
  right: 'right',
  bottom: 'bottom',
  left: 'right',
};

async function settle() {
  for (let turn = 0; turn < 6; turn += 1) await flushUpdates();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flushUpdates();
}

let root: HTMLElement | undefined;

afterEach(() => {
  if (!root) return;
  cleanupApp(root);
  root.remove();
  root = undefined;
});

// Menubar menus always start closed, so they never position while hydrating.
describe.each(families)('open %s hydration', (name, render) => {
  test.each([false, true])(
    'should match the server for every side and align (portal=%s)',
    async (portal) => {
      for (const placement of placements) {
        const registry = createRouteRegistry(() =>
          route('/', () => render(placement, portal) as never)
        );
        root = document.createElement('div');
        document.body.append(root);
        root.innerHTML = renderToString({
          url: window.location.href,
          registry,
        });
        const content = () =>
          document.querySelector<HTMLElement>(`[data-slot="${name}-content"]`)!;
        const server = content()?.getAttribute('data-side');

        await hydrateSPA({ root, registry, hydrate: { verifyMarkup: true } });
        await settle();

        const side = placement.side ?? (name === 'tooltip' ? 'top' : 'bottom');
        // Content in a portal is not part of the server markup.
        if (server) expect(server).toBe(side);
        expect(content().getAttribute('data-side')).toBe(resolved[side]);
        if (placement.align) {
          expect(content().getAttribute('data-align')).toBe(placement.align);
        }

        cleanupApp(root);
        root.remove();
        root = undefined;
      }
    }
  );
});
