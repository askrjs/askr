import { state } from '@askrjs/askr';
import { getOverlayNodes } from './overlay';

/** A press on a trigger belongs to the trigger, not to the outside world. */
export function keepTriggerPress(identity: object, event: PointerEvent): void {
  const trigger = getOverlayNodes(identity).trigger;
  const target = event.target;
  if (
    trigger &&
    target &&
    'nodeType' in target &&
    trigger.contains(target as Node)
  ) {
    event.preventDefault();
  }
}

/**
 * Pointing at a trigger can open its menu, and a tap points before it presses.
 * The press that follows must not close what the same pointer just opened. The
 * claim is the open path that pointing set, so any later change to what is open
 * ends it, even if the pointer never leaves the trigger.
 */
export function createPointerOpenClaim() {
  const opened = state<{ path: string[] | null }>({ path: null })();
  return {
    record: (path: string[] | null) => {
      opened.path = path;
    },
    /** Keyboard and scripted presses have no click count and never claim it. */
    consume: (event: object, openPath: string[]): boolean => {
      const claimed = opened.path === openPath;
      opened.path = null;
      return claimed && ((event as { detail?: number }).detail ?? 0) > 0;
    },
  };
}
