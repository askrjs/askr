import { describe, expect, it } from 'vite-plus/test';
import { validateRoutes } from '../../../src/ssg/resolve-ssg-data';
import {
  interpolateRoutePath,
  interpolateRouteUrl,
  resolveRouteDescriptor,
  validateOutputPathCollisions,
} from '../../../src/ssg/route-utils';

describe('SSG route parameter map compatibility', () => {
  it('should retain inherited string getter parameters', () => {
    class ParameterMap {
      [name: string]: string;

      get slug(): string {
        return 'inherited#value';
      }
    }
    const params = new ParameterMap();

    expect(() =>
      validateRoutes([{ path: '/posts/{slug}', handler: () => null, params }])
    ).not.toThrow();
    expect(interpolateRoutePath('/posts/{slug}', params)).toBe(
      '/posts/inherited#value'
    );
    expect(interpolateRouteUrl('/posts/{slug}', params)).toBe(
      '/posts/inherited%23value'
    );
  });

  it.each(['toString', '__proto__'])(
    'should reject an inherited builtin value for parameter %s',
    (name) => {
      expect(() =>
        validateRoutes([
          { path: `/posts/{${name}}`, handler: () => null, params: {} },
        ])
      ).toThrow(`missing required param "${name}"`);
    }
  );

  it('should accept an own prototype-named string parameter', () => {
    const params = JSON.parse('{"__proto__":"own"}') as Record<string, string>;

    expect(() =>
      validateRoutes([
        { path: '/posts/{__proto__}', handler: () => null, params },
      ])
    ).not.toThrow();
  });
});

describe('SSG portable output path collisions', () => {
  const descriptor = (path: string) => ({
    route: { path, handler: () => null },
    path,
    filePath: `${path.slice(1)}/index.html`,
    routeId: `${path}::${path.slice(1)}/index.html`,
    invalidationKeys: [],
  });

  it.each([
    ['/Straße', '/STRASSE'],
    ['/Ꭰ', '/ꭰ'],
    ['/Ᏸ', '/ᏸ'],
    ['/Σ', '/ς'],
    ['/ſ', '/s'],
    ['/ﬀ', '/ff'],
    ['/µ', '/μ'],
    ['/ẞ', '/ss'],
  ])('should reject case-fold-equivalent paths %s and %s', (left, right) => {
    expect(() =>
      validateOutputPathCollisions([descriptor(left), descriptor(right)])
    ).toThrow(/output path collision/i);
  });

  it('should keep Unicode case-fold-distinct dotless i paths separate', () => {
    expect(() =>
      validateOutputPathCollisions([descriptor('/ı'), descriptor('/i')])
    ).not.toThrow();
  });

  it.each([
    '/metadata.json',
    '/metadata.json/report',
    '/.askr/ssg-manifest.json',
  ])('should reject a route that overlaps generated file %s', (path) => {
    expect(() => validateOutputPathCollisions([descriptor(path)])).toThrow(
      /output path collision.*generated file/i
    );
  });

  it('should see that a splat ending in a slash writes the file of the route without it', () => {
    const outputs = [
      { path: '/f/{*path}', params: { path: 'a/' } },
      { path: '/f/a' },
    ].map((entry) => resolveRouteDescriptor({ ...entry, handler: () => null }));

    expect(outputs.map((output) => output.filePath)).toEqual([
      'f/a/index.html',
      'f/a/index.html',
    ]);
    expect(() => validateOutputPathCollisions(outputs)).toThrow(
      'SSG output path collision'
    );
  });

  it('should reject route outputs where one file path is another route directory', () => {
    expect(() =>
      validateOutputPathCollisions([
        descriptor('/posts'),
        descriptor('/posts/index.html'),
      ])
    ).toThrow(/output path collision/i);
  });

  it.each([
    // The earlier route is named, whether it is the file or the directory.
    [['/a/index.html/b', '/a/index.html/c', '/a'], '/a/index.html/b', '/a'],
    [['/z', '/a', '/A/index.html/b'], '/a', '/A/index.html/b'],
    [['/Caf\u00e9', '/CAFE\u0301'], '/Caf\u00e9', '/CAFE\u0301'],
  ])('should name the first colliding routes of %j', (paths, first, second) => {
    expect(() => validateOutputPathCollisions(paths.map(descriptor))).toThrow(
      `SSG output path collision: routes "${first}" and "${second}" map to overlapping paths after case-insensitive normalization`
    );
  });
});
