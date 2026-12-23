/** Test-server routes that stream a server-rendered page to the browser. */
import type { Plugin } from 'vite-plus';

export function streamedPages(): Plugin {
  return {
    name: 'askr-test-streamed-pages',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!request.url?.startsWith('/__stream/')) return next();
        server
          .ssrLoadModule('/tests/browser/fixtures/streaming/server.tsx')
          .then((module) => module.handle(request, response))
          .catch(next);
      });
    },
  };
}
