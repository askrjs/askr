import { expect, test } from 'vite-plus/test';
import { state, type State } from '@askrjs/askr';
import { cleanupApp, createIsland, hasApp } from '@askrjs/askr/boot';
import { resource, watch } from '@askrjs/askr/resources';
import { flush, render } from '@askrjs/askr/testing';
import { deferredPromise } from '../../test-utils/promise';

test('should settle the current resource when its loader independently aborts', async () => {
  let request!: AbortSignal;
  const pending = deferredPromise<string>();
  const app = render(() => {
    const read = resource(({ signal }) => {
      request = signal;
      return pending.promise;
    });
    return <p>{read.pending ? 'pending' : read.error?.name}</p>;
  });
  try {
    pending.reject(new DOMException('User cancelled', 'AbortError'));
    await pending.promise.catch(() => undefined);
    app.flush();
    expect(request.aborted).toBe(false);
    expect(app.container.textContent).toBe('AbortError');
  } finally {
    app.cleanup();
  }
});

test.each(['abort', 'callback'])(
  'should stop watch work when unmounted during %s',
  (mode) => {
    const root = document.body.appendChild(document.createElement('div'));
    let step!: State<number>;
    const started: number[] = [];
    const stopped: number[] = [];
    try {
      createIsland({
        root,
        component: () => {
          step = state(0);
          watch(step, (n, { signal }) => {
            started.push(n);
            if (mode === 'abort' && n === 0) {
              signal.addEventListener('abort', () => cleanupApp(root));
            }
            if (mode === 'callback' && n === 1) cleanupApp(root);
            return () => {
              stopped.push(n);
            };
          });
          return <p>Watching</p>;
        },
      });
      flush();
      step.set(1);
      flush();
      expect(hasApp(root)).toBe(false);
      expect(started).toEqual(mode === 'abort' ? [0] : [0, 1]);
      expect(stopped).toEqual(started);
    } finally {
      if (hasApp(root)) cleanupApp(root);
      root.remove();
    }
  }
);
