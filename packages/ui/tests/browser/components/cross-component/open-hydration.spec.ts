import { expect, test } from '../../fixtures';

const FAMILIES = [
  'tooltip',
  'popover',
  'hover-card',
  'dropdown',
  'select',
] as const;
const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const ALIGNS = ['start', 'center', 'end'] as const;
const FLIPPED = {
  top: 'bottom',
  right: 'right',
  bottom: 'bottom',
  left: 'right',
} as const;

test.describe('Open overlays - Hydration', () => {
  for (const family of FAMILIES) {
    for (const portal of [false, true]) {
      test(`should hydrate an open ${family} and first paint it in place (portal=${portal})`, async ({
        render,
        run,
      }) => {
        for (const corner of [false, true]) {
          for (const side of SIDES) {
            for (const align of ALIGNS) {
              await render('hydrateOpen', {
                family,
                side,
                align,
                portal,
                corner,
              });
              const { server, frames } = await run<{
                server: string | null;
                frames: string[];
              }>('hydrate');
              const label = `${side} ${align} corner=${corner}`;

              if (!portal) expect(server, label).toBe(side);
              expect(frames.length, label).toBeGreaterThan(0);
              expect(frames[0], label).toBe(frames.at(-1));
              expect(frames[0]!.split(' ').slice(0, 2), label).toEqual([
                corner ? FLIPPED[side] : side,
                align,
              ]);
            }
          }
        }
      });
    }
  }
});
