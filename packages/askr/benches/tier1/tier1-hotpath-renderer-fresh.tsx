import { describe, expect, test } from 'vite-plus/test';
import { state, type State } from '../../src';
import { createIsland } from '../../src/boot';
import type { JSXElement } from '../../src/jsx/types';
import {
  createTestContainer,
  flushScheduler,
} from '../../test-utils/render/test-renderer';
import {
  createDirectionalBenchCycle,
  runBench,
  tier1BenchOptions,
  verifyTier1Invariant,
} from '../shared/_shared';

function fixture(children: JSXElement[]) {
  const { container, cleanup } = createTestContainer();
  let visible!: State<boolean>;
  createIsland({
    root: container,
    component() {
      visible = state(false);
      return <div>{visible() ? children : null}</div>;
    },
  });
  flushScheduler();
  function show(value: boolean) {
    visible.set(value);
    flushScheduler();
  }
  const parent = container.firstElementChild!;
  function verifyEmpty() {
    if (parent.firstChild) throw new Error('Fresh mount did not reset');
  }
  verifyEmpty();
  return { parent, show, verifyEmpty, cleanup };
}

function measureMount(
  shape: string,
  render: () => JSXElement,
  expected: string
) {
  const label = 'mount 1,000 ' + shape;
  const children = Array.from({ length: 1000 }, render);
  verifyTier1Invariant(label, () => {
    const { parent, show, verifyEmpty, cleanup } = fixture(children);
    try {
      show(true);
      expect(parent.childElementCount).toBe(children.length);
      expect(parent.firstElementChild?.outerHTML).toBe(expected);
      expect(parent.lastElementChild?.outerHTML).toBe(expected);
      show(false);
      verifyEmpty();
    } finally {
      cleanup();
    }
  });

  test(label, async ({ bench }) => {
    let mounted: ReturnType<typeof fixture>;
    let cycle: ReturnType<typeof createDirectionalBenchCycle>;
    await runBench(bench, label, () => cycle.runForward(), {
      ...tier1BenchOptions,
      iterations: 20,
      setup() {
        mounted = fixture(children);
        cycle = createDirectionalBenchCycle({
          label,
          forward: () => mounted.show(true),
          reset: () => mounted.show(false),
          verifyInitial: mounted.verifyEmpty,
        });
      },
      teardown() {
        try {
          cycle.teardown();
        } finally {
          mounted.cleanup();
        }
      },
    });
  });
}

describe('fresh renderer mounts', () => {
  measureMount('empty elements', () => <span />, '<span></span>');
  measureMount('text children', () => <span>item</span>, '<span>item</span>');
  measureMount(
    'nested elements',
    () => (
      <span>
        <i />
      </span>
    ),
    '<span><i></i></span>'
  );
  measureMount(
    'static classes',
    () => <span class="item" />,
    '<span class="item"></span>'
  );
  measureMount(
    'static and bound props',
    () => <span class="item" title={() => 'value'} data-id="1" />,
    '<span class="item" title="value" data-id="1"></span>'
  );
});
