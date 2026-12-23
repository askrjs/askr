import { beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  createRouteRegistry,
  matchRoute,
  route,
  to,
} from '../../../src/router';
import { clearRouteState } from '../../../src/router/store';
import {
  interpolateRoutePath,
  interpolateRouteUrl,
} from '../../../src/ssg/route-utils';
import type { RouteRef } from '../../../src/common/router';

const ORIGIN = 'https://app.example';

// Seeded, so that a failure reproduces.
function random(seed: number) {
  return (bound: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % bound;
  };
}

const PIECES = [
  'a',
  'B',
  ' ',
  '.',
  '/',
  '\\',
  '%',
  '2',
  'F',
  '5',
  'C',
  '%2F',
  '%5C',
  '%25',
  '%2e',
  '?',
  '#',
  '&',
  '=',
  '+',
  ':',
  '@',
  '*',
  '{',
  'é',
  '✓',
  '😀',
  '\t',
];

function text(next: (bound: number) => number, pieces = PIECES): string {
  let value = '';
  for (let length = next(6); length >= 0; length--) {
    value += pieces[next(pieces.length)];
  }
  return value;
}

const PATTERNS = [
  '/*',
  '/users/{id}',
  '/users/{id}/posts/{post}',
  '/files/*',
  '/files/{*path}',
  '/{org}/{*path}',
  '/a/*/b',
];

/** What a URL says after a browser has parsed it. */
function visit(href: string) {
  const url = new URL(href, ORIGIN);
  expect(url.origin).toBe(ORIGIN);
  return url.pathname;
}

/** What is captured from a link to a splat value: a slash that ends it is not. */
function capturedSplat(pattern: string, value: string): string {
  const rest = value.replace(/^\/+/, '').replace(/\/$/, '');
  // `/*` captures a leading slash with everything but a single segment.
  return pattern === '/*' && (rest === '' || rest.includes('/'))
    ? `/${rest}`
    : rest;
}

describe('route destinations build back what the router captured', () => {
  beforeEach(() => {
    clearRouteState();
  });

  function registered(pattern: string, basePath?: string) {
    let ref!: RouteRef<Record<string, string>>;
    const registry = createRouteRegistry(
      () => {
        ref = route(pattern, () => null) as never;
      },
      basePath ? { basePath } : {}
    );
    return {
      ref,
      capture(href: string) {
        return matchRoute(visit(href), { registry })?.params ?? null;
      },
    };
  }

  it.each(PATTERNS)('should round-trip random URLs under %s', (pattern) => {
    const next = random(7);
    const { ref, capture } = registered(pattern);
    const segments = [...PIECES.filter((piece) => piece !== '/'), ''];
    const splat = pattern === '/*' ? '*' : /\{\*(\w+)\}$/.exec(pattern)?.[1];
    let matched = 0;

    for (let run = 0; run < 2000; run++) {
      // Written as a link would be, or left for the URL parser to encode.
      const part = () => {
        const raw = next(8) === 0 ? '' : text(next, segments);
        return next(2) ? encodeURIComponent(raw) : raw.replace(/[?#]/g, '');
      };
      // The route's own shape, with any number of segments where it spans them.
      let url = pattern.replace(/\{\*\w+\}|\{\w+\}|\*/g, (found) => {
        let written = part();
        if (pattern === '/*' || found.startsWith('{*')) {
          for (let count = next(4); count > 0; count--) written += `/${part()}`;
        }
        return written;
      });
      if (next(6) === 0) url += '/';
      // Skip what a browser would read as another host.
      if (!URL.canParse(url, ORIGIN)) continue;
      const parsed = new URL(url, ORIGIN);
      if (parsed.origin !== ORIGIN || parsed.pathname.startsWith('//'))
        continue;
      const params = capture(url);
      if (!params) continue;
      // A catch-all drops the empty segments that would name another host.
      if (pattern === '/*' && params['*'].startsWith('//')) continue;
      matched++;

      expect([url, capture(to(ref, params).href)]).toEqual([
        url,
        splat
          ? { ...params, [splat]: capturedSplat(pattern, params[splat]!) }
          : params,
      ]);
    }

    expect(matched).toBeGreaterThan(50);
  });

  it.each(PATTERNS)(
    'should capture random values written under %s or reject them',
    (pattern) => {
      const next = random(11);
      const { ref, capture } = registered(pattern, '/base');
      const names = [...pattern.matchAll(/\{\*?(\w+)\}|(\*)/g)].map(
        (found) => found[1] ?? found[2]
      );
      const splat = pattern === '/*' || pattern.includes('{*');

      for (let run = 0; run < 1000; run++) {
        const params: Record<string, string> = {};
        const expected: Record<string, string> = {};
        let rejected: string | undefined;
        names.forEach((name, index) => {
          const value = next(10) === 0 ? ['', '.', '..'][next(3)] : text(next);
          params[name] = value;
          const spans = splat && index === names.length - 1;
          const rest = spans ? value.replace(/^\/+/, '') : value;
          const pieces = spans ? rest.split('/') : [rest];
          if (
            (!spans && value === '') ||
            pieces.includes('.') ||
            pieces.includes('..')
          ) {
            rejected ??= name;
          }
          // Separators inside one segment are captured percent-encoded.
          expected[name] = (
            spans ? capturedSplat(pattern, value) : value.replaceAll('/', '%2F')
          )
            .replaceAll('\\', '%5C')
            .replace(/%(?:25)*(?:2f|5c)/gi, (found) => found.toUpperCase());
        });

        if (rejected !== undefined) {
          expect(() => to(ref, params)).toThrow(
            `Route parameter "${rejected}" cannot be`
          );
          continue;
        }
        const { href } = to(ref, params);
        const captured = capture(href);
        expect([params, href.startsWith('/base/'), captured]).toEqual([
          params,
          true,
          expected,
        ]);
      }
    }
  );

  it('should keep a catch-all link on this site', () => {
    const { ref, capture } = registered('/*');

    expect(to(ref, capture('/docs/intro')!).href).toBe('/docs/intro');
    expect(to(ref, { '*': '//evil.example' }).href).toBe('/evil.example');
    expect(to(ref, { '*': '/' }).href).toBe('/');
  });

  it('should not double the slash that ends a splat value', () => {
    const { ref, capture } = registered('/files/{*path}');

    const { href } = to(ref, { path: 'docs/' });
    expect(href).toBe('/files/docs/');
    expect(capture(href)).toEqual({ path: 'docs' });
    expect(interpolateRoutePath('/files/{*path}', { path: 'docs/' })).toBe(
      '/files/docs/'
    );
  });

  it('should name the parameter for a value that cannot be written', () => {
    const { ref } = registered('/users/{id}');

    for (const id of ['', '.', '..', '\ud800', null as never]) {
      expect(() => to(ref, { id })).toThrow('Route parameter "id" cannot be');
    }
  });

  it('should reject two parameters written in one segment', () => {
    expect(() => registered('/files/{name}.{extension}')).toThrow(
      'complete {name} interpolation'
    );
  });

  it('should write static generation paths by the same rules', () => {
    expect(interpolateRoutePath('/*', { '*': '/docs/intro' })).toBe(
      '/docs/intro'
    );
    expect(interpolateRoutePath('/docs/*', { '*': 'intro' })).toBe(
      '/docs/intro'
    );
    expect(interpolateRouteUrl('/files/{*path}', { path: '/a b/c' })).toBe(
      '/files/a%20b/c'
    );
    expect(interpolateRoutePath('/files/{*path}', { path: '' })).toBe(
      '/files/'
    );
    for (const id of ['', '.', '..']) {
      expect(() => interpolateRoutePath('/users/{id}', { id })).toThrow(
        'Route parameter "id" cannot be'
      );
    }
  });
});
