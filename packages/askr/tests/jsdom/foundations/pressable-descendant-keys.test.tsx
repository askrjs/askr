import { describe, expect, it, vi } from 'vite-plus/test';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';
import { pressable } from '@askrjs/askr/foundations/interactions';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

describe('pressable keys from descendants', () => {
  it.each([false, true])(
    'should leave them to the descendant (disabled: %s)',
    (disabled) => {
      const onPress = vi.fn();
      const { container, cleanup } = createTestContainer();
      try {
        createIsland({
          root: container,
          component: () => (
            <div {...(pressable({ onPress, disabled }) as object)}>
              <input />
              <button type="button">inner</button>
            </div>
          ),
        });
        flushScheduler();

        for (const element of container.querySelectorAll('input, button')) {
          for (const [type, key] of [
            ['keydown', 'Enter'],
            ['keydown', ' '],
            ['keyup', ' '],
          ]) {
            const event = new KeyboardEvent(type, {
              key,
              bubbles: true,
              cancelable: true,
            });
            element.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(false);
          }
        }
        expect(onPress).not.toHaveBeenCalled();
      } finally {
        cleanupApp(container);
        cleanup();
      }
    }
  );
});
