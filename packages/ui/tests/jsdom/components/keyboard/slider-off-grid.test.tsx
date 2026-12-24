import { afterEach, describe, expect, test } from 'vite-plus/test';
import {
  Slider,
  SliderThumb,
  SliderTrack,
} from '../../../../src/components/slider';
import { flushUpdates, mount, unmount } from '../../test-utils';

let container: HTMLElement | undefined;

afterEach(() => {
  unmount(container);
  container = undefined;
});

async function settle() {
  for (let turn = 0; turn < 6; turn += 1) await flushUpdates();
}

describe('Slider with a max off the step grid', () => {
  for (const [max, step, last] of [
    [10, 3, '9'],
    [11, 3, '9'],
    [1, 0.1, '1'],
  ] as const) {
    test(`should stop at ${last} for max=${max} step=${step}`, async () => {
      container = mount(
        <Slider max={max} step={step} defaultValue={max}>
          <SliderTrack>
            <SliderThumb />
          </SliderTrack>
        </Slider>
      );
      await settle();
      const thumb = container.querySelector<HTMLElement>('[role="slider"]')!;
      expect(thumb.getAttribute('aria-valuenow')).toBe(last);

      for (const key of ['Home', 'End', 'ArrowRight', 'PageUp']) {
        thumb.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        );
        await settle();
        expect(thumb.getAttribute('aria-valuenow')).toBe(
          key === 'Home' ? '0' : last
        );
      }
    });
  }
});
