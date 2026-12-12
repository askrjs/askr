import { renderToStringSync } from '@askrjs/askr/ssr';
import { expect, it } from 'vite-plus/test';
import { Slider, SliderThumb, SliderTrack } from '../../src/components/slider';

it('should dispose a server-rendered slider without a browser window', async () => {
  const html = renderToStringSync(() => (
    <Slider defaultValue={25}>
      <SliderTrack />
      <SliderThumb aria-label="Volume" />
    </Slider>
  ));
  expect(html).toContain('aria-valuenow="25"');
  // Node reports errors thrown in abort listeners on the next tick.
  await new Promise<void>((resolve) => setImmediate(resolve));
});
