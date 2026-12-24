import { state } from '@askrjs/askr';
import {
  Dialog,
  DialogContent,
  DialogPortal,
} from '../../../../../src/components/dialog';
import {
  HoverCard,
  HoverCardContent,
  HoverCardPortal,
  HoverCardTrigger,
} from '../../../../../src/components/hover-card';
import {
  Tooltip,
  TooltipContent,
  TooltipPortal,
  TooltipTrigger,
} from '../../../../../src/components/tooltip';
import { mount } from '../../_mount';

export function tooltip(root: HTMLElement) {
  mount(
    <div style={{ padding: '120px' }}>
      <Tooltip>
        <TooltipTrigger>Help</TooltipTrigger>
        <TooltipPortal>
          <TooltipContent sideOffset={6}>Explanation</TooltipContent>
        </TooltipPortal>
      </Tooltip>
    </div>,
    root
  );
}

export function composingDialog(root: HTMLElement) {
  mount(
    <Dialog defaultOpen>
      <DialogPortal>
        <DialogContent aria-label="Note">
          <input aria-label="Text" />
        </DialogContent>
      </DialogPortal>
    </Dialog>,
    root
  );
}

export function rerenderedHoverCard(root: HTMLElement) {
  let rerender: (value: number) => void = () => {};
  function Fixture() {
    const count = state(0);
    rerender = count.set;
    return (
      <HoverCard>
        <HoverCardTrigger>{`Preview ${count()}`}</HoverCardTrigger>
        <HoverCardPortal>
          <HoverCardContent>Details</HoverCardContent>
        </HoverCardPortal>
      </HoverCard>
    );
  }
  mount(<Fixture />, root);
  return {
    countAbortListeners: async () => {
      const original = AbortSignal.prototype.addEventListener;
      let added = 0;
      AbortSignal.prototype.addEventListener = function (
        this: AbortSignal,
        ...args: Parameters<AbortSignal['addEventListener']>
      ) {
        if (args[0] === 'abort') added += 1;
        return original.apply(this, args);
      };
      for (let count = 1; count <= 20; count += 1) {
        rerender(count);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      AbortSignal.prototype.addEventListener = original;
      return added;
    },
  };
}
