import { Link, type RouteDestination } from "@askrjs/askr/router";

export function normalizePathname(pathname: string): string {
  return pathname.endsWith("/") && pathname !== "/" ? pathname.slice(0, -1) : pathname;
}

function getWindowLocation(): Location | null {
  return typeof window === "undefined" ? null : window.location;
}

export function assertSafeNavigationHref(href: string): void {
  const trimmed = href.trim();
  if (!trimmed || trimmed !== href)
    throw new TypeError("Navigation href must be a non-empty canonical URL.");
  const scheme = /^([a-z][a-z\d+.-]*):/iu.exec(trimmed)?.[1]?.toLowerCase();
  if (scheme && !["http", "https", "mailto", "tel"].includes(scheme))
    throw new TypeError(`Navigation URL scheme is not allowed: ${scheme}`);
  if ([...trimmed].some((character) => character.charCodeAt(0) <= 31))
    throw new TypeError("Navigation href must not contain control characters.");
}

export function resolvePathname(destination: string | RouteDestination): string | null {
  const href = typeof destination === "string" ? destination : destination.href;
  if (href.startsWith("#")) return null;

  const location = getWindowLocation();
  const baseHref = location?.href ?? "http://localhost/";
  try {
    const target = new URL(href, baseHref);
    if (target.origin !== (location?.origin ?? "http://localhost")) return null;

    const pathname = normalizePathname(target.pathname);
    if (
      location &&
      target.hash &&
      pathname === normalizePathname(location.pathname) &&
      target.search === location.search
    ) {
      return null;
    }

    // A root-relative string is logical. Typed destinations and browser-resolved
    // URLs already include the mount point, while currentRoute().path omits it.
    if (typeof destination === "string" && href.startsWith("/") && !href.startsWith("//")) {
      return pathname;
    }
    const root = new URL(String(Link({ href: "/" }).props.href), baseHref).pathname;
    if (pathname === normalizePathname(root)) return "/";
    return pathname.startsWith(root) ? pathname.slice(root.length - 1) : null;
  } catch {
    return null;
  }
}
