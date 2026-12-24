import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '../../../src/boot';
import { createRouteRegistry, route } from '../../../src/router/route';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

describe('mismatch paths of a boundary activated later', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should count the siblings there are at activation', async () => {
    const { container, cleanup } = createTestContainer();
    const registry = createRouteRegistry(() =>
      route('/', () => (
        <main>
          <p />
          <section class="deferred">
            <button>below</button>
          </section>
        </main>
      ))
    );
    container.innerHTML =
      '<main><b></b><section class="deferred"><i></i></section></main>';
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: Element) {
        return {
          top: this.classList.contains('deferred') ? 1000 : 0,
        } as DOMRect;
      }
    );
    const paths: string[] = [];
    await hydrateSPA({
      root: container,
      registry,
      hydrate: {
        deferBelowFold: true,
        foldThreshold: 100,
        onMismatch: (info) => {
          paths.push(info.path);
          return 'continue';
        },
        verifyMarkup: false,
      },
    });
    flushScheduler();
    container.querySelector('main')!.prepend(document.createElement('aside'));
    paths.length = 0;

    container.querySelector<HTMLElement>('.deferred')!.click();
    flushScheduler();

    expect(paths).toContain('main > section:nth-child(3) > i');
    cleanupApp(container);
    cleanup();
  });
});
