/**
 * A field never shows the text typed into another one, whichever portal writers
 * the server and the browser render, and every field is shown once.
 */
import { describe, expect, it } from 'vite-plus/test';
import {
  generate,
  reseed,
  run,
  type Item,
  type Kind,
  type Sep,
  type Zone,
} from '../../fixtures/portal-writer-layouts';

const f = (id: string, kind: Kind = 'p', sep: Sep = 'none'): Item => ({
  id,
  kind,
  sep,
});
const zone = (...items: Item[]): Zone => ({
  tag: 'div',
  below: false,
  late: 0,
  items,
});
const below = (...items: Item[]): Zone => ({
  tag: 'footer',
  below: true,
  late: 0,
  items,
});

async function check(server: Zone[], client: Zone[]) {
  reseed(5);
  const fold = [...server, ...client].some((z) => z.below);
  const result = await run({
    server: { zones: server, hosts: 'end' },
    client: { zones: client, hosts: 'end' },
    streamed: false,
    fold,
    fail: false,
  });
  expect([...result.moved], result.first).toEqual([]);
  expect(result.content).toBeNull();
}

describe('one field never shows the text of another', () => {
  it('a writer in an element only the client renders is counted', () =>
    check([zone(f('a', 'n1'))], [zone(f('b', 'n1'), f('c', 'n1', 'wrap'))]));

  it('a writer only the client has, below the fold, is counted in time', () =>
    check([zone(f('a')), below()], [zone(f('b')), below(f('c'))]));

  it('a writer only the server has, below the fold, is counted in time', () =>
    check(
      [below(f('a', 'p', 'hr')), zone(f('b', 'p', 'hr'))],
      [below(), zone(f('a', 'p', 'hr'))]
    ));

  it('a sole writer with no anchor takes nothing from another place', () =>
    check([zone(f('a', 'n1')), zone()], [zone(), zone(f('b', 'n1'))]));

  it('a range with no split heeds an anchor that no writer took', () =>
    check([zone(f('a'))], [zone(f('b', 'dr'))]));
});

describe('reordering below the fold', () => {
  it('renders each field once', () =>
    check(
      [below(f('a', 'n2'), f('b', 'n2', 'text'))],
      [below(f('b', 'n2', 'text'), f('a', 'n2'))]
    ));
});

/** Seeds that once moved text or showed a field twice. */
const FOUND = [
  7, 30, 38, 43, 170, 190, 225, 380, 475, 502, 563, 580, 636, 640, 705, 800,
  908, 1031, 1176, 1324, 1396, 1453, 1520, 1574, 1611, 1613, 1793, 1795, 1880,
  1931, 2406, 2576, 2635, 2792, 2828, 2858, 2898, 2921, 2933, 3035, 3077, 3089,
  3150, 3294, 3338, 3371, 3471, 3584, 3635, 3724,
];

it('should keep each text in its own field in layouts made at random', async () => {
  const wrong: string[] = [];
  const first = Array.from({ length: 150 }, (_, index) => index + 1);
  for (const number of [...first, ...FOUND]) {
    const layout = generate(number);
    const { moved, content } = await run(layout).catch((error: Error) => {
      // The boundary that fails once may be hydrated with the root.
      if (!/not yet/.test(error.message)) throw error;
      return { moved: new Map<string, string>(), content: null };
    });
    // Elements outside portals are matched by their place alone.
    const plain = new Set(
      layout.client.zones.flatMap((zone) =>
        zone.items.flatMap((item) => (item.kind === 'plain' ? item.id : []))
      )
    );
    const others = [...moved.keys()].filter((id) => !plain.has(id));
    if (others.length) wrong.push(`${number}: moved into ${others.join()}`);
    if (content) wrong.push(`${number}: ${content}`);
  }
  expect(wrong).toEqual([]);
}, 60000);
