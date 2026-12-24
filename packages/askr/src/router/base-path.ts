import { isDevelopmentEnvironment } from '../common/env';
import { logger } from '../common/logger';
import { staticSegmentMatches } from './match';
declare const __ASKR_DEVELOPMENT_BUILD__: boolean;

/** Normalize the public mount point used by one route registry. */
export function normalizeRouteBasePath(value: string | undefined): string {
  if (value === undefined || value === '' || value === '/') return '';
  if (
    !value.startsWith('/') ||
    /\/{2,}/.test(value) ||
    value.includes('?') ||
    value.includes('#') ||
    value.includes('\\')
  ) {
    throw new TypeError(
      `Route basePath must be an absolute pathname without a query or hash. Received: ${JSON.stringify(value)}`
    );
  }
  const normalized = value.endsWith('/') ? value.slice(0, -1) : value;
  if (
    normalized.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    throw new TypeError('Route basePath must not contain dot segments.');
  }
  return normalized;
}

function parsedTarget(target: string): URL {
  return new URL(target, 'http://askr.invalid');
}

/**
 * Strip `basePath` from a pathname, comparing segments in decoded form so an
 * encoded pathname (`/caf%C3%A9/menu`) matches its base (`/café`). Returns the
 * remaining pathname (at least `/`), or `undefined` outside the base.
 */
function stripRouteBasePath(
  pathname: string,
  basePath: string
): string | undefined {
  const pathParts = pathname.split('/');
  const baseParts = basePath.split('/');
  if (pathParts.length < baseParts.length) return undefined;
  for (let i = 1; i < baseParts.length; i++) {
    if (!staticSegmentMatches(baseParts[i], pathParts[i])) return undefined;
  }
  return `/${pathParts.slice(baseParts.length).join('/')}`;
}

/**
 * Add a registry mount point to one logical root-relative route target. The
 * target is always logical, so `/app/settings` under `/app` becomes
 * `/app/app/settings`; callers holding a public href must not pass it here.
 */
export function addRouteBasePath(target: string, basePath: string): string {
  if (!basePath || !target.startsWith('/') || target.startsWith('//')) {
    return target;
  }
  const parsed = parsedTarget(target);
  if (parsed.origin !== 'http://askr.invalid') {
    return target;
  }
  return `${basePath}${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/**
 * Add the mount point to an app-supplied string target (`navigate()`,
 * `<Link href>`, `redirect()`). In development, warn when the target already
 * starts with the base: strings are logical, so it gains the base again.
 */
export function addLogicalRouteBasePath(
  target: string,
  basePath: string
): string {
  const mounted = addRouteBasePath(target, basePath);
  if (
    __ASKR_DEVELOPMENT_BUILD__ &&
    isDevelopmentEnvironment() &&
    mounted !== target &&
    stripRouteBasePath(parsedTarget(target).pathname, basePath) !== undefined
  ) {
    logger.warn(
      `[Askr] ${JSON.stringify(target)} already starts with the registry basePath ${JSON.stringify(basePath)}. String targets are logical, so it resolves to ${JSON.stringify(mounted)}. Drop the prefix, or pass a to() destination for a public URL.`
    );
  }
  return mounted;
}

/** Remove a registry mount point and retain query/hash for logical matching. */
export function removeRouteBasePath(
  target: string,
  basePath: string
): string | undefined {
  // Appended rather than resolved, a path beginning `//` cannot name a host.
  const parsed = parsedTarget(
    /^[/\\]{2}/.test(target) ? `http://askr.invalid${target}` : target
  );
  const logicalPath = basePath
    ? stripRouteBasePath(parsed.pathname, basePath)
    : parsed.pathname;
  // No route path begins `//`, and matching would read one as a host.
  if (logicalPath === undefined || logicalPath.startsWith('//')) {
    return undefined;
  }
  return `${logicalPath}${parsed.search}${parsed.hash}`;
}
