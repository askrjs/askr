/** Serves the streamed page over HTTP and settles its values on request. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defer, reviveDeferredValue } from '../../../../src/router/deferred';
import { renderRouteRequest, renderToString } from '../../../../src/ssr';
import { createRegistry, VALUES, type Data, type Name } from './app';
import { portalsRegistry } from './portals';
import { ShapesPage, SLOTS } from './shapes';

type Settle = () => void;

const sessions = new Map<string, Map<Name, Settle>>();

function load(session: string): Data {
  if (/(shapes|focus)-/.test(session)) return loadSlots(session);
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

/** Deferred values settled by their position. */
function loadSlots(session: string): Data {
  const settlers = new Map<Name, Settle>();
  sessions.set(session, settlers);
  const count = session.includes('shapes-') ? SLOTS : 4;
  const slots = Array.from({ length: count }, (_, index) =>
    defer(
      new Promise<string>((resolve) => {
        settlers.set(String(index) as Name, () => resolve('done'));
      })
    )
  );
  return { slots } as unknown as Data;
}

/** A repeatable pseudo-random sequence. */
function random(seed: number): () => number {
  return () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
}

/** Writes a chunk in pieces cut at random places. */
async function writeInPieces(
  response: ServerResponse,
  chunk: Uint8Array,
  next: () => number
): Promise<void> {
  for (let start = 0; start < chunk.length;) {
    const end = start + 1 + Math.floor(next() * 400);
    response.write(chunk.subarray(start, end));
    start = end;
    await new Promise((resolve) => setTimeout(resolve, next() < 0.1 ? 1 : 0));
  }
}

export async function handle(
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const [, , action, session = ''] = url.pathname.split('/');
  // A whole response, for a test that runs it in a frame of its own.
  if (action === 'portals') {
    let release!: (value: string) => void;
    const value = defer(new Promise<string>((resolve) => (release = resolve)));
    const result = await renderRouteRequest({
      url: url.pathname,
      registry: portalsRegistry(value),
    });
    if (result.kind !== 'render' || !result.stream) {
      response.statusCode = 500;
      response.end('expected a stream');
      return;
    }
    const text = new Response(result.stream).text();
    release('cell');
    response.end(await text);
    return;
  }
  if (action === 'settled') {
    const slots = Array.from({ length: SLOTS }, () =>
      reviveDeferredValue('fulfilled', 'done', undefined)
    );
    response.end(renderToString(() => <ShapesPage values={slots as never} />));
    return;
  }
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
  const seed = Number(url.searchParams.get('seed'));
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (seed) await writeInPieces(response, chunk.value, random(seed));
    else response.write(chunk.value);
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
