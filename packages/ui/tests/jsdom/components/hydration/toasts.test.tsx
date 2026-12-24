import { describe, expect, it, vi } from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import {
  Toast,
  ToastHost,
  ToastViewport,
} from '../../../../src/components/toast';
import { flushUpdates } from '../../test-utils';

describe('toast hydration', () => {
  it('should show many toasts once, in order', async () => {
    const errors: unknown[] = [];
    vi.stubGlobal('reportError', (error: unknown) => errors.push(error));
    const ids = Array.from({ length: 51 }, (_, index) => `a${index}`);
    const registry = createRouteRegistry(() =>
      route('/', () => (
        <ToastHost duration={Infinity}>
          <ToastViewport />
          {ids.map((id) => (
            <Toast key={id} id={id}>
              {id}
            </Toast>
          ))}
        </ToastHost>
      ))
    );
    const root = document.createElement('div');
    document.body.append(root);
    root.innerHTML = renderToString({ url: window.location.href, registry });

    await hydrateSPA({ root, registry, hydrate: { verifyMarkup: true } });
    for (let index = 0; index < 20; index += 1) await flushUpdates();

    expect(errors).toEqual([]);
    expect(
      [...root.querySelectorAll('[data-toast="true"]')].map(
        (node) => node.textContent
      )
    ).toEqual(ids);

    cleanupApp(root);
    root.remove();
    vi.unstubAllGlobals();
  });
});
