import { state } from '@askrjs/askr';
import { createIsland, cleanupApp } from '@askrjs/askr/boot';
import { flush } from '@askrjs/askr/testing';
import { describe, expect, test } from 'vite-plus/test';
import { Progress } from '../../src/components';

const options = { time: 0, iterations: 10, warmupTime: 0, warmupIterations: 2 };

function progressFixture(count: number) {
  const ids = Array.from({ length: count }, (_, i) => i);
  const root = document.createElement('div');
  let toggle!: () => void;
  function App() {
    const offset = state(0);
    toggle = () => offset.set(1 - offset());
    const value = offset();
    return (
      <div>
        {ids.map((id) => (
          <Progress
            key={id}
            id={'progress-' + id}
            value={(value + id) % 100}
            max={100}
          />
        ))}
      </div>
    );
  }
  function mount() {
    document.body.appendChild(root);
    createIsland({ root, component: App });
    flush();
  }
  function update() {
    toggle();
    flush();
  }
  function rules() {
    return document.querySelector<HTMLStyleElement>(
      'style[data-askr-dynamic-styles]'
    )?.sheet?.cssRules;
  }
  async function unmount() {
    cleanupApp(root);
    root.remove();
    flush();
    // Let deferred ref cleanup release every rule before reusing the IDs.
    await Promise.resolve();
  }
  return { mount, update, unmount, rules };
}

describe('mounted Progress rules', () => {
  for (const count of [512, 513, 1000]) {
    const name = 'mount ' + count + ' distinct progress bars';
    test(name, async ({ bench }) => {
      const fixture = progressFixture(count);
      fixture.mount();
      try {
        expect(fixture.rules()).toHaveLength(count);
      } finally {
        await fixture.unmount();
      }
      expect(fixture.rules()).toBeUndefined();
      await bench(
        name,
        { async: false, afterEach: fixture.unmount },
        fixture.mount
      ).run(options);
    });
  }

  test('replace all 1,000 live rules', async ({ bench }) => {
    const fixture = progressFixture(1000);
    fixture.mount();
    try {
      const before = fixture.rules()?.[999]?.cssText;
      fixture.update();
      expect(fixture.rules()).toHaveLength(1000);
      expect(fixture.rules()?.[999]?.cssText).not.toBe(before);
      fixture.update();
      expect(fixture.rules()?.[999]?.cssText).toBe(before);
      await bench('replace all 1,000 live rules', fixture.update).run(options);
    } finally {
      await fixture.unmount();
    }
  });
});
