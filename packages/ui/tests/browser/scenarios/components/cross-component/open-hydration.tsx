import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownPortal,
  DropdownTrigger,
} from '../../../../../src/components/dropdown';
import {
  HoverCard,
  HoverCardContent,
  HoverCardPortal,
  HoverCardTrigger,
} from '../../../../../src/components/hover-card';
import {
  Popover,
  PopoverContent,
  PopoverPortal,
  PopoverTrigger,
} from '../../../../../src/components/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectPortal,
  SelectTrigger,
  SelectValue,
} from '../../../../../src/components/select';
import {
  Tooltip,
  TooltipContent,
  TooltipPortal,
  TooltipTrigger,
} from '../../../../../src/components/tooltip';
import { settle } from '../../_mount';

type Side = 'top' | 'right' | 'bottom' | 'left';
type Align = 'start' | 'center' | 'end';
type Options = {
  family: 'tooltip' | 'popover' | 'hover-card' | 'dropdown' | 'select';
  side: Side;
  align: Align;
  portal: boolean;
  corner: boolean;
};

function open({ family, side, align, portal }: Options) {
  const placement = { side, align };
  const size = { style: { width: '80px', height: '40px' } };
  switch (family) {
    case 'tooltip': {
      const content = (
        <TooltipContent {...placement} {...size}>
          Tip
        </TooltipContent>
      );
      return (
        <Tooltip defaultOpen>
          <TooltipTrigger>Open</TooltipTrigger>
          {portal ? <TooltipPortal>{content}</TooltipPortal> : content}
        </Tooltip>
      );
    }
    case 'popover': {
      const content = (
        <PopoverContent {...placement} {...size}>
          Body
        </PopoverContent>
      );
      return (
        <Popover defaultOpen>
          <PopoverTrigger>Open</PopoverTrigger>
          {portal ? <PopoverPortal>{content}</PopoverPortal> : content}
        </Popover>
      );
    }
    case 'hover-card': {
      const content = (
        <HoverCardContent {...placement} {...size}>
          Body
        </HoverCardContent>
      );
      return (
        <HoverCard defaultOpen>
          <HoverCardTrigger>Open</HoverCardTrigger>
          {portal ? <HoverCardPortal>{content}</HoverCardPortal> : content}
        </HoverCard>
      );
    }
    case 'dropdown': {
      const content = (
        <DropdownContent {...placement} {...size}>
          <DropdownItem>One</DropdownItem>
        </DropdownContent>
      );
      return (
        <Dropdown defaultOpen>
          <DropdownTrigger>Open</DropdownTrigger>
          {portal ? <DropdownPortal>{content}</DropdownPortal> : content}
        </Dropdown>
      );
    }
    case 'select': {
      const content = (
        <SelectContent {...placement} {...size}>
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
    }
  }
}

/** Hydrates real server markup and records what each animation frame showed. */
export function hydrateOpen(root: HTMLElement, options: Options) {
  const container = document.createElement('div');
  // A trigger in the corner has no room above or to the left of it.
  container.style.cssText = options.corner
    ? 'position:fixed;top:0;left:0'
    : 'position:fixed;top:400px;left:600px';
  root.append(container);
  const registry = createRouteRegistry(() =>
    route(window.location.pathname, () => open(options))
  );
  container.innerHTML = renderToString({ url: window.location.href, registry });
  const content = () =>
    document.querySelector<HTMLElement>(
      `[data-slot="${options.family}-content"]`
    );
  const server = content()?.dataset.side ?? null;

  return {
    hydrate: async () => {
      const frames: string[] = [];
      let frame = 0;
      const record = () => {
        const node = content();
        if (node && getComputedStyle(node).position === 'fixed') {
          const rect = node.getBoundingClientRect();
          frames.push(
            `${node.dataset.side} ${node.dataset.align} ${rect.left},${rect.top}`
          );
        }
        frame = requestAnimationFrame(record);
      };
      frame = requestAnimationFrame(record);
      await hydrateSPA({
        root: container,
        registry,
        hydrate: { verifyMarkup: true },
      });
      for (let turn = 0; turn < 3; turn += 1) await settle();
      cancelAnimationFrame(frame);
      cleanupApp(container);
      return { server, frames };
    },
  };
}
