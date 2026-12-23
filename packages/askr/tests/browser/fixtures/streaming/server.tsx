/** Serves the streamed page over HTTP and settles its values on request. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defer } from '../../../../src/router/deferred';
import { renderRouteRequest } from '../../../../src/ssr';
import { createRegistry, VALUES, type Data, type Name } from './app';

type Settle = () => void;

const sessions = new Map<string, Map<Name, Settle>>();

function load(session: string): Data {
  const settlers = new Map<Name, Settle>();
  sessions.set(session, settlers);
  const data: Record<string, unknown> = {};
  for (const name of Object.keys(VALUES) as Name[]) {
    const promise = new Promise<unknown>((resolve, reject) => {
      settlers.set(name, () =>
        name === 'rejected' ? reject(new Error('no')) : resolve(VALUES[name])
      );
    });
    void promise.catch(() => undefined);
    data[name] = defer(promise);
  }
  return data as Data;
}

export async function handle(
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const [, , action, session = ''] = url.pathname.split('/');
  if (action === 'settle') {
    for (const name of (url.searchParams.get('names') ?? '').split(',')) {
      sessions.get(session)?.get(name as Name)?.();
    }
    response.end('ok');
    return;
  }

  // A `table-two-` page holds a second streamed response, in its own root,
  // whose last patch is sent only after the first one has ended.
  const other = session.startsWith('table-two-')
    ? await secondApplication()
    : undefined;

  const result = await renderRouteRequest({
    url: url.pathname,
    registry: createRegistry(load),
    cspNonce: 'dGVzdG5vbmNlMTIzNDU2Nzg5MA',
  });
  if (result.kind !== 'render' || !result.stream) {
    response.statusCode = 500;
    response.end('expected a stream');
    return;
  }
  response.setHeader('content-type', 'text/html; charset=utf-8');
  // A `blocked-` session gets a policy without the nonce, so its patch
  // scripts never run.
  const nonce = session.startsWith('blocked-')
    ? ''
    : " 'nonce-dGVzdG5vbmNlMTIzNDU2Nzg5MA'";
  response.setHeader(
    'content-security-policy',
    `script-src 'self'${nonce}; object-src 'none'`
  );
  response.write(
    '<!doctype html><html><head>' +
      '<script type="module" async src="/tests/browser/fixtures/streaming/client.tsx"></script>' +
      '</head><body>'
  );
  if (other) response.write(`<div id="other">${other.start}</div>`);
  response.write('<div id="root">');
  const reader = result.stream.getReader();
  response.on('close', () => void reader.cancel());
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    response.write(chunk.value);
  }
  sessions.delete(session);
  response.write('</div>');
  if (other) response.write(await other.finish());
  response.end('</body></html>');
}

/** A complete response but for its last patch, which `finish` settles. */
async function secondApplication() {
  const session = `table-other-${sessions.size}-${performance.now()}`;
  const result = await renderRouteRequest({
    url: `/__stream/page/${session}`,
    registry: createRegistry(load),
    cspNonce: 'dGVzdG5vbmNlMTIzNDU2Nzg5MA',
  });
  if (result.kind !== 'render' || !result.stream) {
    throw new Error('expected a stream');
  }
  const settle = (names: Name[]) => {
    for (const name of names) sessions.get(session)!.get(name)!();
  };
  const reader = result.stream.getReader();
  const decoder = new TextDecoder();
  const next = async () => decoder.decode((await reader.read()).value);
  let start = await next();
  settle(['rows']);
  start += await next();
  return {
    start,
    async finish() {
      settle(['cells', 'word']);
      let rest = '';
      for (;;) {
        const chunk = await next();
        if (!chunk) return rest;
        rest += chunk;
      }
    },
  };
}
