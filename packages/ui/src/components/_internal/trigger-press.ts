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
 * The press that follows must not close what the same pointer just opened.
 */
export function createPointerOpenClaim() {
  const opened = state({ current: false })();
  return {
    record: (value: boolean) => {
      opened.current = value;
    },
    /** Keyboard and scripted presses have no click count and never claim it. */
    consume: (event: object): boolean => {
      const value = opened.current;
      opened.current = false;
      return value && ((event as { detail?: number }).detail ?? 0) > 0;
    },
  };
}
