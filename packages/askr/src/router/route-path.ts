/**
 * Write parameter values into a route path: the inverse of matching.
 */

import { encodePathSegment } from './match';

export interface RouteParameterSegment {
  name: string;
  /** Whether the value spans any number of segments (splat or `/*`). */
  splat: boolean;
  value: unknown;
}

function reject(name: string, reason: string): never {
  throw new Error(`Route parameter "${name}" cannot be ${reason}.`);
}

function writeSegment(
  name: string,
  segment: string,
  encode: (segment: string) => string
): string {
  // URL parsing drops or climbs these, so the link would reach another page.
  if (segment === '.' || segment === '..') {
    reject(name, `"${segment}": a URL reads it as a dot segment`);
  }
  try {
    return encode(segment);
  } catch {
    return reject(name, 'written in a URL: it contains a lone surrogate');
  }
}

/**
 * Build a path from a route template. `resolve` returns the text to keep for a
 * segment, or the parameter whose value replaces it. A splat loses its leading
 * slashes, as matching does.
 */
export function buildRoutePath(
  routePath: string,
  resolve: (segment: string) => string | RouteParameterSegment,
  encode: (segment: string) => string = encodePathSegment
): string {
  const parts: string[] = [];
  let trailingSlash = '';
  for (const segment of routePath.split('/')) {
    const parameter = resolve(segment);
    if (typeof parameter === 'string') {
      parts.push(parameter);
      continue;
    }
    const { name, splat } = parameter;
    if (parameter.value === null) reject(name, 'null');
    const value = String(parameter.value);
    if (!splat) {
      if (value === '') reject(name, 'empty');
      parts.push(writeSegment(name, value, encode));
      continue;
    }
    const rest = value.replace(/^\/+/, '');
    parts.push(
      rest
        .split('/')
        .map((piece) => writeSegment(name, piece, encode))
        .join('/')
    );
    // Matching ignores one trailing slash, so a value that ends in one needs
    // another to be captured again.
    if (rest.endsWith('/')) trailingSlash = '/';
  }
  return parts.join('/') + trailingSlash || '/';
}
