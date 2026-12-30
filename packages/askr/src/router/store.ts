import { setRoutePresenceProbe } from '../common/route-presence';
import type {
  RouteManifest,
  LayoutScopeRecord,
  PageScopeRecord,
  Route,
  RouteAuthOptions,
  RouteDefinition,
  RoutePolicy,
  RouteMetaSource,
} from '../common/router';
import type { AuthRequirement } from '@askrjs/auth';
import { getActiveRenderContext } from '../common/render-context';
import { currentAppRuntime as getCurrentAppRenderRuntime } from '../core/api/hooks';
import type {
  InternalRoute,
  InternalRouteRecord,
  RegistrationScope,
  AppMetaDeclaration,
} from './internal-types';
import { compareRouteSpecificity, routeMatchKey } from './match';

/**
 * One route table: everything `route()`, `page()` and `group()` write to.
 *
 * The registration DSL is a set of bare functions, so it has to write somewhere
 * ambient. Naming that target makes it swappable: building a registry now runs
 * the definition against a table of its own instead of clearing the live one,
 * saving a snapshot, and restoring it afterwards. That dance was reentrant only
 * by accident and would have interleaved badly the moment two registries were
 * built concurrently.
 */
export interface RouteTable {
  readonly routes: InternalRoute[];
  readonly records: InternalRouteRecord[];
  /** Match shapes of `records`, for O(1) duplicate detection. */
  readonly matchKeys: Set<string>;
  /** Bumped on every change to `records`; match indexes key on it. */
  version: number;
  readonly namespaces: Set<string>;
  readonly routesByDepth: Map<number, Route[]>;
  readonly registrationScopeStack: RegistrationScope[];
  registrationLocked: boolean;
  defaultRouteAuthOptions: RouteAuthOptions | undefined;
  activeClientRouteAuthOptions: RouteAuthOptions | undefined;
  defaultRouteBasePath: string;
}

export function createRouteTable(): RouteTable {
  return {
    routes: [],
    records: [],
    matchKeys: new Set<string>(),
    version: 0,
    namespaces: new Set<string>(),
    routesByDepth: new Map<number, Route[]>(),
    registrationScopeStack: [],
    registrationLocked: false,
    defaultRouteAuthOptions: undefined,
    activeClientRouteAuthOptions: undefined,
    defaultRouteBasePath: '',
  };
}

/** The application's own table, used whenever no other one is active. */
const defaultTable = createRouteTable();
let activeTable: RouteTable = defaultTable;

/** Run `fn` with `table` as the registration target, then restore the previous one. */
export function withRouteTable<T>(table: RouteTable, fn: () => T): T {
  const previous = activeTable;
  activeTable = table;
  try {
    return fn();
  } finally {
    activeTable = previous;
  }
}

function getDepth(path: string): number {
  const normalized =
    path.endsWith('/') && path !== '/' ? path.slice(0, -1) : path;
  return normalized === '/' ? 0 : normalized.split('/').filter(Boolean).length;
}

export function getRouteRecords(): readonly InternalRouteRecord[] {
  return activeTable.records;
}

/** Changes whenever the live record list changes. */
export function getRouteTableVersion(): number {
  return activeTable.version;
}

/** The registered record with the same match shape as `key`, if any. */
export function findRecordByMatchKey(
  key: string
): InternalRouteRecord | undefined {
  if (!activeTable.matchKeys.has(key)) return undefined;
  return activeTable.records.find(
    (record) => routeMatchKey(record.segments, record.fallbackPrefix) === key
  );
}

export function isRouteStoreRoutes(routeList: readonly Route[]): boolean {
  return routeList === activeTable.routes;
}

export function insertRecordSorted(record: InternalRouteRecord): void {
  let lo = 0;
  let hi = activeTable.records.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    // Stable: a record sorts after every record at least as specific, so
    // declaration order breaks ties.
    if (
      compareRouteSpecificity(
        activeTable.records[mid].segments,
        record.segments
      ) <= 0
    ) {
      lo = mid + 1;
    } else hi = mid;
  }
  activeTable.records.splice(lo, 0, record);
  setRoutePresenceProbe(hasRegisteredRoutes);
  activeTable.matchKeys.add(
    routeMatchKey(record.segments, record.fallbackPrefix)
  );
  activeTable.version += 1;
}

export function addRouteToStores(routeObj: InternalRoute): void {
  activeTable.routes.push(routeObj);
  setRoutePresenceProbe(hasRegisteredRoutes);

  const depth = getDepth(routeObj.path);
  let depthRoutes = activeTable.routesByDepth.get(depth);
  if (!depthRoutes) {
    depthRoutes = [];
    activeTable.routesByDepth.set(depth, depthRoutes);
  }
  depthRoutes.push(routeObj);

  if (routeObj.namespace) {
    activeTable.namespaces.add(routeObj.namespace);
  }
}

/**
 * The registry manifest a route list belongs to, when it sets a
 * `trailingSlash` or `caseSensitive` policy: activity reads and matching
 * apply the same canonical form resolution does.
 */
const routePathPolicies = new WeakMap<readonly Route[], RouteManifest>();

export function setRoutePathPolicy(
  routes: readonly Route[],
  manifest: RouteManifest
): void {
  if (manifest.trailingSlash || manifest.caseSensitive === false) {
    routePathPolicies.set(routes, manifest);
  } else {
    routePathPolicies.delete(routes);
  }
}

export function getRoutePathPolicy(
  routes: readonly Route[]
): RouteManifest | undefined {
  return routePathPolicies.get(routes);
}

/** Adopt a manifest's path policy for the live route table. */
export function setActivePathPolicy(manifest: RouteManifest): void {
  setRoutePathPolicy(activeTable.routes, manifest);
}

export function getActiveRoutes(): readonly Route[] {
  const renderContext = getActiveRenderContext();
  return (
    renderContext?.routes ??
    getCurrentAppRenderRuntime()?.routeRegistry?.routes ??
    activeTable.routes
  );
}

export function getActiveRouteAuthOptions(
  override?: RouteAuthOptions
): RouteAuthOptions | undefined {
  if (override !== undefined) {
    return override;
  }

  const renderContext = getActiveRenderContext();
  if (renderContext) return renderContext.routeAuth;

  const appRuntime = getCurrentAppRenderRuntime();
  if (appRuntime) return appRuntime.routeAuth;

  return (
    activeTable.activeClientRouteAuthOptions ??
    activeTable.defaultRouteAuthOptions
  );
}

export function _setActiveRouteAuthOptions(
  auth: RouteAuthOptions | undefined
): void {
  activeTable.activeClientRouteAuthOptions = auth;
}

export function getDefaultRouteAuthOptions(): RouteAuthOptions | undefined {
  return activeTable.defaultRouteAuthOptions;
}

export function setDefaultRouteAuthOptions(
  auth: RouteAuthOptions | undefined
): void {
  activeTable.defaultRouteAuthOptions = auth;
}

export function getDefaultRouteBasePath(): string {
  return activeTable.defaultRouteBasePath;
}

export function setDefaultRouteBasePath(basePath: string): void {
  activeTable.defaultRouteBasePath = basePath;
}

export function getActiveRouteBasePath(): string {
  const renderContext = getActiveRenderContext();
  if (renderContext?.basePath !== undefined) {
    return renderContext.basePath;
  }

  const appRegistry = getCurrentAppRenderRuntime()?.routeRegistry;
  if (appRegistry) {
    return appRegistry.manifest.basePath ?? '';
  }

  return activeTable.defaultRouteBasePath;
}

export function getCurrentLayoutChain(): LayoutScopeRecord[] {
  const layoutChain: LayoutScopeRecord[] = [];

  for (const scope of activeTable.registrationScopeStack) {
    if (scope.layout) {
      layoutChain.push({ component: scope.layout });
    }
  }

  return layoutChain;
}

export function getCurrentPageChain(): PageScopeRecord[] {
  const pageChain: PageScopeRecord[] = [];

  for (const scope of activeTable.registrationScopeStack) {
    if (scope.page) {
      pageChain.push({ component: scope.page });
    }
  }

  return pageChain;
}

export function hasActivePageScope(): boolean {
  return activeTable.registrationScopeStack.some((scope) => !!scope.page);
}

export function getCurrentPageScope(): RegistrationScope | null {
  for (
    let index = activeTable.registrationScopeStack.length - 1;
    index >= 0;
    index -= 1
  ) {
    const scope = activeTable.registrationScopeStack[index];
    if (scope.kind === 'page') {
      return scope;
    }
  }

  return null;
}

export function getCurrentScopeKind(): RegistrationScope['kind'] | null {
  return (
    activeTable.registrationScopeStack[
      activeTable.registrationScopeStack.length - 1
    ]?.kind ?? null
  );
}

export function getCurrentPathPrefix(): string {
  return (
    activeTable.registrationScopeStack[
      activeTable.registrationScopeStack.length - 1
    ]?.pathPrefix ?? ''
  );
}

export function getCurrentInheritedPolicies(): RoutePolicy[] {
  const policies: RoutePolicy[] = [];

  for (const scope of activeTable.registrationScopeStack) {
    if (scope.policies.length > 0) {
      policies.push(...scope.policies);
    }
  }

  return policies;
}

export function getCurrentInheritedAuthRequirements(): AuthRequirement[] {
  return activeTable.registrationScopeStack.flatMap((scope) =>
    scope.auth ? [scope.auth] : []
  );
}

export function getCurrentInheritedMeta(): RouteMetaSource[] {
  return activeTable.registrationScopeStack.flatMap((scope) =>
    scope.meta ? [scope.meta] : []
  );
}

/** The enclosing registration scopes, outermost first. */
export function getRegistrationScopes(): readonly RegistrationScope[] {
  return activeTable.registrationScopeStack;
}

/** The nearest enclosing scope's value for `key`, if any scope declares it. */
export function getNearestScopeValue<K extends keyof RegistrationScope>(
  key: K
): RegistrationScope[K] | undefined {
  const stack = activeTable.registrationScopeStack;
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const value = stack[index]![key];
    if (value !== undefined) return value;
  }
  return undefined;
}

export function getCurrentInheritedAppMeta(): readonly AppMetaDeclaration[] {
  return Object.freeze(
    activeTable.registrationScopeStack.flatMap((scope) =>
      scope.appMeta !== undefined
        ? [
            Object.freeze({
              path: scope.pathPrefix || '/',
              appMeta: scope.appMeta,
            }),
          ]
        : []
    )
  );
}

export function pushRegistrationScope(
  scope: RegistrationScope,
  fn: RouteDefinition
): void {
  activeTable.registrationScopeStack.push(scope);
  try {
    fn();
  } finally {
    activeTable.registrationScopeStack.pop();
  }
}

export function lockRouteRegistration(): void {
  activeTable.registrationLocked = true;
}

export function _lockRouteRegistrationForTests(): void {
  activeTable.registrationLocked = true;
}

export function _unlockRouteRegistrationForTests(): void {
  activeTable.registrationLocked = false;
}

export function assertRouteRegistrationUnlocked(): void {
  if (activeTable.registrationLocked) {
    throw new Error(
      'Route registration is locked after app startup. ' +
        'Register routes at module load time before calling createSPA or hydrateSPA.'
    );
  }
}

export function getRouteList(): Route[] {
  return [...activeTable.routes];
}

export function hasRegisteredRoutes(): boolean {
  return activeTable.routes.length > 0 || activeTable.records.length > 0;
}

export function getNamespaceRoutes(namespace: string): Route[] {
  return activeTable.routes.filter((route) => route.namespace === namespace);
}

export function unloadNamespace(namespace: string): number {
  const before = activeTable.routes.length;

  for (let i = activeTable.routes.length - 1; i >= 0; i--) {
    if (activeTable.routes[i].namespace === namespace) {
      const removed = activeTable.routes[i];
      activeTable.routes.splice(i, 1);

      const depth = getDepth(removed.path);
      const depthRoutes = activeTable.routesByDepth.get(depth);
      if (depthRoutes) {
        const idx = depthRoutes.indexOf(removed);
        if (idx >= 0) depthRoutes.splice(idx, 1);
      }
    }
  }

  for (let i = activeTable.records.length - 1; i >= 0; i--) {
    const record = activeTable.records[i];
    if (record.options.namespace === namespace) {
      activeTable.records.splice(i, 1);
      activeTable.matchKeys.delete(
        routeMatchKey(record.segments, record.fallbackPrefix)
      );
      activeTable.version += 1;
    }
  }

  activeTable.namespaces.delete(namespace);
  return before - activeTable.routes.length;
}

export function getLoadedNamespaces(): string[] {
  return Array.from(activeTable.namespaces);
}

export function clearRouteState(): void {
  routePathPolicies.delete(activeTable.routes);
  activeTable.routes.length = 0;
  activeTable.records.length = 0;
  activeTable.matchKeys.clear();
  activeTable.version += 1;
  activeTable.namespaces.clear();
  activeTable.routesByDepth.clear();
  activeTable.registrationScopeStack.length = 0;
  activeTable.registrationLocked = false;
  activeTable.defaultRouteAuthOptions = undefined;
  activeTable.activeClientRouteAuthOptions = undefined;
  activeTable.defaultRouteBasePath = '';
}
