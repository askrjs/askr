import { describe, expect, it, vi } from 'vite-plus/test';
import { ErrorBoundary } from '@askrjs/askr/components';
import { resource } from '@askrjs/askr/resources';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderRouteRequestToString } from '@askrjs/askr/ssr';

const Empty = () => {
  resource(() => null, []);
  return <i />;
};

const Broken = (): never => {
  throw new Error('broken');
};

describe('resource snapshots of a server render', () => {
  it('should keep one for every resource and none of a failed subtree', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const registry = createRouteRegistry(() => {
      route('/', () => (
        <div>
          <Empty />
          <ErrorBoundary fallback={<b />}>
            <Empty />
            <Broken />
          </ErrorBoundary>
          <Empty />
        </div>
      ));
    });

    const result = await renderRouteRequestToString({ url: '/', registry });
    const html = result.kind === 'render' ? result.html : '';
    const envelope = JSON.parse(
      new DOMParser()
        .parseFromString(html, 'text/html')
        .querySelector('script[type="application/json"]')!.textContent!
    );

    expect(Object.keys(envelope.framework.rv)).toHaveLength(2);
    vi.restoreAllMocks();
  });
});
