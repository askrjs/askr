import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { getSignal } from '../../../src';
import { cleanupApp, createIsland, hasApp } from '../../../src/boot';
import { task } from '../../../src/resources';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

let target: Element;

class Leaver extends HTMLElement {
  connectedCallback() {
    if (target.contains(this)) cleanupApp(target);
  }
}
customElements.define('x-island-leaver', Leaver);

describe('cleanupApp while an island mounts', () => {
  let container: HTMLDivElement;
  let release: () => void;

  beforeEach(() => {
    ({ container, cleanup: release } = createTestContainer());
    target = container;
  });

  afterEach(() => release());

  it.each([
    [
      'a ref',
      () => <p ref={(el: Element | null) => el && cleanupApp(target)}>a</p>,
    ],
    [
      'a focus handler',
      () => (
        <input
          onFocus={() => cleanupApp(target)}
          ref={(el: HTMLInputElement | null) => el?.focus()}
        />
      ),
    ],
    [
      'a connectedCallback',
      () => (
        <div>
          <x-island-leaver />
          <p>after</p>
        </div>
      ),
    ],
    [
      'a render',
      () => {
        cleanupApp(target);
        return <p>a</p>;
      },
    ],
  ])('should leave nothing behind when called from %s', async (_from, Body) => {
    const log: string[] = [];
    createIsland({
      root: container,
      component: () => {
        getSignal().addEventListener('abort', () => log.push('abort'));
        task(() => {
          log.push('task');
          return () => log.push('task cleanup');
        });
        return (
          <section
            ref={(el: Element | null) => log.push(el ? 'attach' : 'detach')}
          >
            <Body />
          </section>
        );
      },
    });
    flushScheduler();
    await Promise.resolve();

    expect(container.innerHTML).toBe('');
    expect(hasApp(container)).toBe(false);
    expect(log.filter((entry) => entry === 'abort')).toHaveLength(1);
    expect(log.filter((entry) => entry === 'attach')).toHaveLength(1);
    expect(log.filter((entry) => entry === 'detach')).toHaveLength(1);
    expect(log.filter((entry) => entry === 'task cleanup')).toHaveLength(
      log.filter((entry) => entry === 'task').length
    );
  });

  it.each([
    ['cleanupApp and createIsland', true],
    ['createIsland', false],
  ])('should end the island that %s replaces from its ref', (_calls, first) => {
    const log: string[] = [];
    const logged = (name: string) => (el: Element | null) => {
      log.push(`${name} ${el ? 'attach' : 'detach'}`);
    };
    const Next = () => <b ref={logged('next')}>next</b>;
    createIsland({
      root: container,
      component: () => {
        getSignal().addEventListener('abort', () => log.push('abort'));
        return (
          <section ref={logged('late')}>
            <i ref={logged('early')} />
            <p
              ref={(el: Element | null) => {
                if (!el) return;
                if (first) cleanupApp(container);
                createIsland({ root: container, component: Next });
              }}
            />
          </section>
        );
      },
    });
    flushScheduler();

    expect(container.innerHTML).toBe('<b>next</b>');
    expect(hasApp(container)).toBe(true);
    expect(log.filter((entry) => entry === 'abort')).toHaveLength(1);
    expect(log.filter((entry) => entry.startsWith('early'))).toEqual([
      'early attach',
      'early detach',
    ]);
    expect(log).not.toContain('late attach');
    expect(log.filter((entry) => entry.startsWith('next'))).toEqual([
      'next attach',
    ]);
  });
});
