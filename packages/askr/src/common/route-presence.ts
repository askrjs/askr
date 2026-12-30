let probe: (() => boolean) | undefined;

export function setRoutePresenceProbe(read: () => boolean): void {
  probe = read;
}

export function hasRegisteredRoutes(): boolean {
  return probe?.() ?? false;
}
