import type { RouteConfig } from './types';
import { encodePathSegment } from '../router/match';
import { buildRoutePath } from '../router/route-path';
import { foldPortablePathCase } from './unicode-case-fold';
import { PathIndex } from './path-index';

export interface ResolvedRouteDescriptor {
  route: RouteConfig;
  path: string;
  filePath: string;
  routeId: string;
  invalidationKeys: string[];
}

function getPortableOutputPathKey(filePath: string): string {
  return foldPortablePathCase(filePath.normalize('NFC').replaceAll('\\', '/'));
}

function describeRoute(descriptor: ResolvedRouteDescriptor): string {
  if (descriptor.route.path === descriptor.path) {
    return `"${descriptor.path}"`;
  }
  return `"${descriptor.route.path}" (resolved as "${descriptor.path}")`;
}

/** Reject routes that could overwrite one another on any supported filesystem. */
export function validateOutputPathCollisions(
  descriptors: readonly ResolvedRouteDescriptor[]
): void {
  const seen = new Map<string, ResolvedRouteDescriptor>();
  const routes = new PathIndex<ResolvedRouteDescriptor>();
  const reservedFiles = new PathIndex<string>();
  for (const reservedFile of ['metadata.json', '.askr/ssg-manifest.json']) {
    reservedFiles.add(getPortableOutputPathKey(reservedFile), reservedFile);
  }

  const collision = (
    left: ResolvedRouteDescriptor,
    right: ResolvedRouteDescriptor
  ) =>
    new Error(
      `SSG output path collision: routes ${describeRoute(left)} and ${describeRoute(right)} map to overlapping paths after case-insensitive normalization`
    );

  for (const descriptor of descriptors) {
    const key = getPortableOutputPathKey(descriptor.filePath);
    const existing = seen.get(key);
    if (existing) throw collision(existing, descriptor);
    const reservedFile = reservedFiles.findOverlap(key);
    if (reservedFile) {
      throw new Error(
        `SSG output path collision: route ${describeRoute(descriptor)} overlaps generated file "${reservedFile}"`
      );
    }
    const prior = routes.findOverlap(key);
    if (prior) throw collision(prior, descriptor);
    seen.set(key, descriptor);
    routes.add(key, descriptor);
  }
}

function assertSafeRoutePath(pathStr: string): void {
  if (
    !pathStr.startsWith('/') ||
    pathStr.startsWith('//') ||
    pathStr.includes('\\') ||
    pathStr.includes('\0') ||
    pathStr.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    throw new Error(
      `SSG route path must be an absolute URL path without dot segments or backslashes: ${pathStr}`
    );
  }
}

/** Where hosts look for the not-found page. */
export const NOT_FOUND_FILE = '404.html';

export function getOutputFilePath(pathStr: string): string {
  assertSafeRoutePath(pathStr);
  if (pathStr === '/') {
    return 'index.html';
  }
  const normalized = pathStr.replace(/^\/|\/$/g, '');
  return `${normalized}/index.html`;
}

/** Prefer normalized names while accepting legacy raw template keys. */
export function readRouteParameter(
  params: Record<string, string>,
  key: string
): { name: string; splat: boolean; value: string | undefined } {
  const normalized = key.trim();
  const splat = normalized.startsWith('*');
  const name = splat ? normalized.slice(1).trim() : normalized;
  const canonical = params[name];
  const value =
    key === name ||
    typeof canonical === 'string' ||
    Object.prototype.hasOwnProperty.call(params, name)
      ? canonical
      : params[key];
  return { name, splat, value };
}

function interpolate(
  routePath: string,
  params: Record<string, string>,
  encode: (segment: string) => string
): string {
  return buildRoutePath(
    routePath,
    (segment) => {
      const whole = segment === '*' ? '*' : /^\{([^{}]+)\}$/.exec(segment)?.[1];
      if (whole !== undefined) {
        const parameter = readRouteParameter(params, whole);
        if (parameter.value !== undefined) {
          return whole === '*'
            ? { ...parameter, splat: routePath === '/*' }
            : parameter;
        }
        if (whole === '*') return segment;
      }
      // Parameters written inside a segment, and missing values.
      return segment.replace(/\{([^}]+)\}/g, (_, key: string) =>
        encode(readRouteParameter(params, key).value ?? '')
      );
    },
    encode
  );
}

export function interpolateRoutePath(
  routePath: string,
  params?: Record<string, string>
): string {
  if (!params) return routePath;
  return interpolate(routePath, params, (segment) => segment);
}

/** Encode the render URL while retaining the existing concrete output path. */
export function interpolateRouteUrl(
  routePath: string,
  params?: Record<string, string>
): string {
  const rawPath = interpolateRoutePath(routePath, params);
  // Keep the output-path traversal rejection before encoding parameters.
  // Otherwise encoding could disguise a formerly rejected dot segment.
  assertSafeRoutePath(rawPath);
  if (!params) return routePath;
  return interpolate(routePath, params, encodePathSegment);
}

export function resolveRouteDescriptor(
  route: RouteConfig
): ResolvedRouteDescriptor {
  const path = interpolateRoutePath(route.path, route.params);
  const filePath = route.notFound ? NOT_FOUND_FILE : getOutputFilePath(path);
  return {
    route,
    path,
    filePath,
    routeId: `${path}::${filePath}`,
    invalidationKeys: route.invalidationKeys?.slice() ?? [],
  };
}
