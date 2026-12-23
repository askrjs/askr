import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { getSignal } from '../../../src';
import { cleanupApp, createSPA, hasApp, hydrateSPA } from '../../../src/boot';
import { task } from '../../../src/resources';
import { renderToString } from '../../../src/ssr';
import { createTestContainer } from '../../../test-utils/render/test-renderer';
import { routeRegistryFromTable } from '../../router-test-utils';

let target: Element;

class Leaver extends HTMLElement {
  connectedCallback() {
    if (target.contains(this)) cleanupApp(target);
  }
}
customElements.define('x-app-leaver', Leaver);

const fromRef = () => (
  <p ref={(el: Element | null) => el && cleanupApp(target)}>a</p>
);
const fromFocus = () => (
  <input
    onFocus={() => cleanupApp(target)}
    ref={(el: HTMLInputElement | null) => el?.focus()}
  />
);
const fromConnected = () => (
  <div>
    <x-app-leaver />
    <p>after</p>
  </div>
);
const fromTask = () => {
  task(() => cleanupApp(target));
  return <p>a</p>;
};

describe('cleanupApp while an app mounts', () => {
  let container: HTMLDivElement;
  let release: () => void;
  let log: string[];

  beforeEach(() => {
    ({ container, cleanup: release } = createTestContainer());
    target = container;
    log = [];
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => release());

  function app(Body: () => unknown) {
    const App = () => {
      if (typeof document !== 'undefined') {
        getSignal().addEventListener('abort', () => log.push('abort'));
      }
      return (
        <section
          ref={(el: Element | null) => log.push(el ? 'attach' : 'detach')}
        >
          {Body()}
        </section>
      );
    };
    return routeRegistryFromTable([{ path: '/', handler: App as never }]);
  }

  function expectNothingLeft(): void {
    expect(container.innerHTML).toBe('');
    expect(hasApp(container)).toBe(false);
    expect(log.filter((entry) => entry !== 'abort')).toEqual([
      'attach',
      'detach',
    ]);
  }

  it.each([
    ['a ref', fromRef],
    ['a focus handler', fromFocus],
    ['a connectedCallback', fromConnected],
    ['a task', fromTask],
  ])('should resolve createSPA when called from %s', async (_from, Body) => {
    await createSPA({ root: container, registry: app(Body) });

    expectNothingLeft();
  });

  // A connectedCallback does not run for an element that hydration adopts.
  it.each([
    ['a ref', fromRef, {}],
    ['a focus handler', fromFocus, {}],
    ['a task', fromTask, {}],
    ['a ref, verifying markup', fromRef, { verifyMarkup: true }],
    ['a ref, hydrating when idle', fromRef, { deferUntilIdle: true }],
    ['a ref, deferring below the fold', fromRef, { deferBelowFold: true }],
  ])(
    'should resolve hydrateSPA when called from %s',
    async (_from, Body, hydrate) => {
      const registry = app(Body);
      container.innerHTML = renderToString({ url: '/', registry });
      log = [];

      await hydrateSPA({ root: container, registry, hydrate });

      expectNothingLeft();
    }
  );

  it('should mount again after it', async () => {
    await createSPA({ root: container, registry: app(fromRef) });

    await createSPA({
      root: container,
      registry: routeRegistryFromTable([
        { path: '/', handler: () => <p>again</p> },
      ]),
    });

    expect(container.textContent).toBe('again');
  });
});
