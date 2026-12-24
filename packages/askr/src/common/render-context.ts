import type { SSRData, SSRStyleRegistration } from './ssr';
import type { Route, RouteAuthOptions } from './router';
import { SSRDataMissingError } from './ssr-errors';
import type { RenderableChild } from './vnode';
import {
  withPageFramework,
  type PageRenderEnvelope,
} from './page-render-envelope';
import type { AuthContext } from '@askrjs/auth';

/** The parsing and selection context of a boundary's place in the markup. */
export interface DeferredBoundarySite {
  readonly namespace: import('../ssr/namespace').SSRNamespace;
  readonly selection: SelectSelection | undefined;
}

/** The value of the `<select>` being rendered, and whether an option took it. */
export interface SelectSelection {
  values: Set<string>;
  multiple: boolean;
  matched: boolean;
}

export interface DeferredBoundaryRegistration {
  id: string;
  /** See {@link claimResolvePlace}. */
  place?: string;
  /** The `Deferred` rendered, for the markup check to render its outcome. */
  value?: { state: string; value?: unknown; error?: unknown };
  /** Set when the placeholder is written, so the patch renders in place. */
  site?: DeferredBoundarySite;
  promise: Promise<unknown>;
  fulfilled(value: unknown): RenderableChild;
  rejected(error: unknown): RenderableChild;
}

export interface SSRPortalHostRegistration {
  token: string;
  automatic: boolean;
}

export interface SSRPortalSlot {
  hasValue: boolean;
  value: RenderableChild | undefined;
  /** Owner at the writer position, used when the host renders later. */
  owner?: unknown;
  /** Independent writer entries, ordered by first evaluation in this root. */
  writers: Map<unknown, SSRPortalWrite>;
  hosts: SSRPortalHostRegistration[];
}

export interface SSRPortalWrite {
  readonly owner: unknown;
  readonly value: RenderableChild | undefined;
  readonly order: number;
  /** Names the writer's content, for hydration. */
  key?: string;
}

export interface SSRPortalState {
  slots: Map<object, SSRPortalSlot>;
  nextHostId: number;
  nextWriteOrder: number;
}

export interface ActiveRenderContext {
  url: string;
  data?: SSRData;
  params?: Record<string, string>;
  routes?: readonly Route[];
  routeAuth?: RouteAuthOptions;
  basePath?: string;
  authContext?: AuthContext;
  signal?: AbortSignal;
  dataRuntime?: unknown;
  queryCache?: Map<string, unknown>;
  resourceDataProvided: boolean;
  mode?: 'ssr' | 'spa';
  queryPrefetch?: import('../data/types').QueryPrefetchContext;
  keyCounter: number;
  renderData: PageRenderEnvelope | null;
  hydrationData: PageRenderEnvelope | null;
  /** Group/page loader results by loader function, bound by the route handler. */
  layoutData?: ReadonlyMap<unknown, unknown>;
  deferredBoundaries: DeferredBoundaryRegistration[];
  /** Marks the boundaries of a response that streams; made with the first. */
  boundaryToken?: string;
  /** Set by a render whose pending boundaries will be patched. */
  createBoundaryToken?: () => string;
  ssrStyles: Map<string, SSRStyleRegistration>;
  ssrPortals: SSRPortalState;
}

export interface RenderContextProvider {
  getRenderContext(): ActiveRenderContext | null;
}

let provider: RenderContextProvider = {
  getRenderContext() {
    return null;
  },
};
let hydrationRenderData: PageRenderEnvelope | null = null;
let hydrationKeyCounter = 0;
let hydrationVerificationDepth = 0;
let verificationFillsOnce = false;
const RESOURCE_VERIFICATION_SNAPSHOTS = 'rv';

export interface ResourceVerificationSnapshot {
  readonly value: unknown;
  readonly pending: boolean;
}

export function configureRenderContextProvider(
  nextProvider: RenderContextProvider
): void {
  provider = nextProvider;
}

export function getActiveRenderContext(): ActiveRenderContext | null {
  return provider.getRenderContext();
}

const deferredBoundaryParents = new WeakMap<ActiveRenderContext, string>();

/**
 * Scope deferred boundaries registered in `context` under an already streamed
 * parent boundary, so nested ids never collide with top-level ones.
 */
export function setDeferredBoundaryParent(
  context: ActiveRenderContext,
  parentId: string,
  place?: string
): void {
  deferredBoundaryParents.set(context, parentId);
  if (place !== undefined) boundaryPlaces.set(context, place);
}

/**
 * Where a `Resolve` stands among those of its pass, which a streamed response
 * and the markup check of the browser count alike.
 */
export function claimResolvePlace(context: ActiveRenderContext): string {
  // Each pass over a page has portal writes of its own.
  const pass = context.ssrPortals;
  const index = resolveCounts.get(pass) ?? 0;
  resolveCounts.set(pass, index + 1);
  const parent = boundaryPlaces.get(context);
  return parent === undefined ? `${index}` : `${parent}/${index}`;
}

const resolveCounts = new WeakMap<object, number>();
const boundaryPlaces = new WeakMap<ActiveRenderContext, string>();
let streamedPlaces: ReadonlySet<string> | null = null;

/** Run `fn` with the `Resolve`s at `places` streamed, as a response had them. */
export function withStreamedPlaces<T>(
  places: ReadonlySet<string>,
  fn: () => T
): T {
  const previous = streamedPlaces;
  streamedPlaces = places;
  try {
    return fn();
  } finally {
    streamedPlaces = previous;
  }
}

export function isStreamedPlace(place: string): boolean {
  return streamedPlaces?.has(place) ?? false;
}

/** Register a pending `Resolve` boundary for streaming and return it. */
export function registerDeferredBoundary(
  context: ActiveRenderContext,
  registration: Omit<DeferredBoundaryRegistration, 'id'>
): DeferredBoundaryRegistration {
  context.boundaryToken ??= context.createBoundaryToken?.();
  const parent = deferredBoundaryParents.get(context);
  const index = context.deferredBoundaries.length;
  const id =
    parent === undefined
      ? `${context.boundaryToken ?? 'd'}:${index}`
      : `${parent}.${index}`;
  const boundary: DeferredBoundaryRegistration = { id, ...registration };
  context.deferredBoundaries.push(boundary);
  return boundary;
}

/** Register request-local CSS produced during SSR without importing the SSR renderer in clients. */
export function registerSSRStyle(id: string, cssText: string): void {
  const context = getActiveRenderContext();
  if (!context?.ssrStyles) return;

  const safeCssText = cssText.replace(/<\/style/gi, '<\\/style');

  const existing = context.ssrStyles.get(id);
  if (existing && existing.cssText !== safeCssText) {
    throw new RangeError(
      `SSR style registration collision for ${JSON.stringify(id)}.`
    );
  }
  context.ssrStyles.set(id, { id, cssText: safeCssText });
}

export function getCurrentRenderData(): PageRenderEnvelope | null {
  const ctx = getActiveRenderContext();
  return ctx?.renderData ?? hydrationRenderData;
}

export function getNextRenderKey(): string {
  const ctx = getActiveRenderContext();
  if (ctx) {
    return `r:${ctx.keyCounter++}`;
  }

  if (hydrationRenderData) {
    return `r:${hydrationKeyCounter++}`;
  }

  return 'r:0';
}

export function startHydrationRenderPhase(data: PageRenderEnvelope): void {
  hydrationRenderData = data;
  hydrationKeyCounter = 0;
}

export function stopHydrationRenderPhase(): void {
  hydrationRenderData = null;
  hydrationKeyCounter = 0;
}

/**
 * @internal Run one synchronous client-side markup verification pass. With
 * `fillsOnce`, it fills each portal host once, as the server render did.
 */
export function withHydrationVerificationRender<T>(
  fn: () => T,
  fillsOnce = false
): T {
  const previous = verificationFillsOnce;
  verificationFillsOnce = fillsOnce;
  hydrationVerificationDepth += 1;
  try {
    return fn();
  } finally {
    hydrationVerificationDepth -= 1;
    verificationFillsOnce = previous;
  }
}

/** @internal Whether this render leaves portal content out, as a server did. */
export function verifiesOneFill(): boolean {
  return verificationFillsOnce;
}

/** @internal Whether resources should reflect their server pending snapshot. */
export function isHydrationVerificationRender(): boolean {
  return hydrationVerificationDepth > 0;
}

/** @internal Read a server-captured resource branch without invoking its loader. */
export function getResourceVerificationSnapshot(
  key: string,
  framework:
    | Readonly<Record<string, unknown>>
    | undefined = getCurrentRenderData()?.framework
): ResourceVerificationSnapshot | null {
  const snapshots = framework?.[RESOURCE_VERIFICATION_SNAPSHOTS];
  if (!snapshots || typeof snapshots !== 'object' || Array.isArray(snapshots)) {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(snapshots, key)) return null;
  const snapshot = (snapshots as Record<string, unknown>)[key];
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return null;
  }
  const candidate = snapshot as Partial<ResourceVerificationSnapshot>;
  return typeof candidate.pending === 'boolean'
    ? { value: candidate.value, pending: candidate.pending }
    : null;
}

/**
 * The snapshot record each render context has put in its envelope, and its
 * keys in order. The record grows in place: copying it for every resource
 * takes quadratic time.
 */
const collected = new WeakMap<
  ActiveRenderContext,
  { snapshots: Record<string, unknown>; keys: string[] }
>();

/** @internal How many snapshots a render has collected so far. */
export function countResourceVerificationSnapshots(ctx: object): number {
  return collected.get(ctx as ActiveRenderContext)?.keys.length ?? 0;
}

/** @internal Forget the snapshots collected after the first `count`. */
export function dropResourceVerificationSnapshots(
  ctx: object,
  count: number
): void {
  const own = collected.get(ctx as ActiveRenderContext);
  if (!own) return;
  for (const key of own.keys.splice(count)) delete own.snapshots[key];
}

/** @internal Preserve a JSON-safe server branch solely for markup verification. */
export function recordResourceVerificationSnapshot(
  key: string,
  snapshot: ResourceVerificationSnapshot
): void {
  const ctx = getActiveRenderContext();
  const envelope = ctx?.hydrationData;
  if (!ctx || !envelope) return;

  const current = envelope.framework[RESOURCE_VERIFICATION_SNAPSHOTS];
  let own = collected.get(ctx);
  if (!own || own.snapshots !== current) {
    const snapshots: Record<string, unknown> =
      current && typeof current === 'object' && !Array.isArray(current)
        ? { ...current }
        : {};
    own = { snapshots, keys: Object.keys(snapshots) };
    collected.set(ctx, own);
    ctx.hydrationData = withPageFramework(envelope, {
      ...envelope.framework,
      [RESOURCE_VERIFICATION_SNAPSHOTS]: snapshots,
    });
  }
  if (!Object.prototype.hasOwnProperty.call(own.snapshots, key)) {
    own.keys.push(key);
  }
  own.snapshots[key] = snapshot;
}

export function startRenderPhase(data: PageRenderEnvelope | null): void {
  const ctx = getActiveRenderContext();
  if (ctx) {
    ctx.renderData = data ?? null;
    ctx.keyCounter = 0;
  }
}

export function stopRenderPhase(): void {
  const ctx = getActiveRenderContext();
  if (ctx) {
    ctx.renderData = null;
    ctx.keyCounter = 0;
  }
}

export function throwSSRDataMissing(): never {
  throw new SSRDataMissingError();
}
