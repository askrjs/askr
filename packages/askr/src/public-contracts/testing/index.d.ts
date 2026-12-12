import {
  RouteAuthOptions,
  RouteRegistry,
  RouteMatch,
  ComponentFunction,
  QueryStaleReason,
  Mutation,
  Query,
  DataRuntime,
} from '../core.js';
/** Options for {@link render} and {@link mount}. */
interface RenderOptions {
  /**
   * Existing element to own for the duration of the render. When omitted, the
   * harness appends a managed `<div>` to `document.body`.
   */
  container?: HTMLElement;
  /** Surface lifecycle cleanup errors during unmount. */
  cleanupStrict?: boolean;
  /** Isolated data runtime owned by this component render. */
  dataRuntime?: DataRuntime;
}
/** Options for {@link renderRoute}. */
interface RouteRenderOptions extends RenderOptions {
  registry: RouteRegistry;
  /** Initial path, query, and hash for the routed render. */
  url?: string;
  auth?: RouteAuthOptions;
  dataRuntime?: DataRuntime;
}
type DispatchEventInit =
  | EventInit
  | UIEventInit
  | FocusEventInit
  | MouseEventInit
  | WheelEventInit
  | KeyboardEventInit
  | InputEventInit
  | CompositionEventInit
  | PointerEventInit
  | TouchEventInit
  | DragEventInit;
/** Handle to a mounted test render, returned by {@link render}/{@link mount}/{@link renderRoute}. */
interface RenderResult {
  readonly container: HTMLElement;
  readonly root: HTMLElement;
  flush(): void;
  dispatch(
    target: EventTarget,
    event: Event | string,
    init?: DispatchEventInit
  ): boolean;
  unmount(): void;
  cleanup(): void;
}
/** Synchronously flush the runtime's scheduled work (renders, effects). */
declare function flush(): void;
/** Dispatch an event (constructed from a type string, or given directly) on `target`. */
declare function dispatch(
  target: EventTarget,
  event: Event | string,
  init?: DispatchEventInit
): boolean;
/** Tear down a test render, given either its {@link RenderResult} or container element. */
declare function cleanup(target: RenderResult | HTMLElement): void;
/** Mount `component` as an island into a test container and flush pending work. */
declare function render(
  component: ComponentFunction,
  options?: RenderOptions
): RenderResult;
/** Alias for {@link render}. */
declare function mount(
  component: ComponentFunction,
  options?: RenderOptions
): RenderResult;
/** Mount a routed app for the given registry after cleaning up any component renders. */
declare function renderRoute(
  options: RouteRenderOptions
): Promise<RenderResult>;
/** Dispatch one bubbling `click` MouseEvent (no pointerdown/mousedown/mouseup sequence). */
declare function click(element: Element): boolean;
/** Append `text` to a text control's value one character at a time, emitting an input event for each. */
declare function type(
  element: HTMLInputElement | HTMLTextAreaElement,
  text: string
): void;
/** Dispatch a cancelable bubbling submit event on a form. */
declare function submit(form: HTMLFormElement): boolean;
/** Keyed query fixture registry returned by {@link createQueryTestRegistry}. */
interface QueryTestRegistry {
  readonly runtime: DataRuntime;
  set<T extends {}>(key: string, query: Query<T>): void;
  delete(key: string): void;
  clear(): void;
}
/** Create a keyed query fixture registry for a test render runtime. */
declare function createQueryTestRegistry(
  runtime?: DataRuntime
): QueryTestRegistry;
/** Keyed mutation fixture registry returned by {@link createMutationTestRegistry}. */
interface MutationTestRegistry {
  readonly runtime: DataRuntime;
  set<TInput, TResult>(key: string, mutation: Mutation<TInput, TResult>): void;
  delete(key: string): void;
  clear(): void;
}
/** Create a keyed mutation fixture registry for a test render runtime. */
declare function createMutationTestRegistry(
  runtime?: DataRuntime
): MutationTestRegistry;
/** Initial state for {@link mutationState}; exactly one of `pending`/`error`/`result` may be set. */
type MutationFixtureInitial<TResult> = {
  pending?: boolean;
  error?: {} | null;
  result?: TResult;
};
/** A {@link Mutation} whose state is driven manually via `setPending`/`succeed`/`fail`. */
type MutationFixture<TInput, TResult> = Mutation<TInput, TResult> & {
  /** Inputs received by the fixture's execute method. */
  readonly inputs: readonly TInput[];
  /** Move the fixture to pending without starting application work. */
  setPending(): void;
  /** Resolve the current fixture execution and expose its result. */
  succeed(result: TResult): void;
  /** Reject the current fixture execution and expose its error. */
  fail(error: {}): void;
};
declare function createMutationFixture<TInput = unknown, TResult = unknown>(
  initial?: MutationFixtureInitial<TResult>
): MutationFixture<TInput, TResult>;
/**
 * Build a {@link MutationFixture} for tests: call directly with initial
 * state, or use `.idle()`/`.pending()`/`.success(result)`/`.error(error)`.
 */
declare const mutationState: typeof createMutationFixture & {
  idle<TInput = unknown, TResult = unknown>(): MutationFixture<TInput, TResult>;
  pending<TInput = unknown, TResult = unknown>(): MutationFixture<
    TInput,
    TResult
  >;
  success<TInput = unknown, TResult = unknown>(
    result: TResult
  ): MutationFixture<TInput, TResult>;
  error<TInput = unknown, TResult = unknown>(error: {}): MutationFixture<
    TInput,
    TResult
  >;
};
/** Refresh callback for a {@link mockQuery} fixture, invoked by the query's `refresh()`. */
type MockRefresh = () => void | Promise<void>;
/** Options for {@link mockQuery} fixtures. */
interface MockQueryOptions {
  refresh?: MockRefresh;
}
/** A single recorded call to {@link invalidate}, captured by {@link createInvalidationRecorder}. */
interface InvalidationRecord {
  prefix: string;
  markPendingWrite: boolean;
}
/** Recorder returned by {@link createInvalidationRecorder}. */
interface InvalidationRecorder {
  readonly calls: readonly InvalidationRecord[];
  readonly prefixes: readonly string[];
  clear(): void;
  stop(): void;
}
interface MatchRouteOptions {
  registry: RouteRegistry;
}
/** A splat-route/static-route path collision reported by {@link getRouteWarnings}. */
interface RoutePatternWarning {
  kind: 'route-collision';
  path: string;
  conflictingPath: string;
  segment: string;
  namespace: string | undefined;
  message: string;
}
type StaleValueReason = Exclude<QueryStaleReason, 'error'>;
declare function createFreshQuery<T extends {}>(
  data: T,
  options?: MockQueryOptions
): Query<T>;
/**
 * Build a fresh {@link Query} fixture for tests: call directly with data, or
 * use `.loading()`/`.error()`/`.refreshing()`/`.stale()`/`.pendingWrite()`.
 */
declare const mockQuery: typeof createFreshQuery & {
  loading<T extends {} = {}>(options?: MockQueryOptions): Query<T>;
  error<T extends {} = {}>(
    error: {},
    previousData?: T,
    options?: MockQueryOptions
  ): Query<T>;
  refreshing<T extends {}>(data: T, options?: MockQueryOptions): Query<T>;
  stale<T extends {}>(
    data: T,
    reason?: StaleValueReason,
    options?: MockQueryOptions
  ): Query<T>;
  pendingWrite<T extends {}>(data: T, options?: MockQueryOptions): Query<T>;
};
/** Alias table mirroring {@link mockQuery}'s state builders (`fresh`, `loading`, `error`, ...). */
declare const queryState: {
  fresh: typeof createFreshQuery;
  loading: <T extends {} = {}>(options?: MockQueryOptions) => Query<T>;
  error: <T extends {} = {}>(
    error: {},
    previousData?: T,
    options?: MockQueryOptions
  ) => Query<T>;
  refreshing: <T extends {}>(data: T, options?: MockQueryOptions) => Query<T>;
  stale: <T extends {}>(
    data: T,
    reason?: StaleValueReason,
    options?: MockQueryOptions
  ) => Query<T>;
  pendingWrite: <T extends {}>(data: T, options?: MockQueryOptions) => Query<T>;
};
/** Start recording {@link invalidate} calls for assertions; call `stop()` when done. */
declare function createInvalidationRecorder(): InvalidationRecorder;
/** Match `path` against a route registry for tests, without mounting the app. */
declare function matchRoute(
  path: string,
  options: MatchRouteOptions
): RouteMatch | null;
/** Find named-splat routes whose reserved segments collide with sibling static routes. */
declare function getRouteWarnings(
  options: MatchRouteOptions
): RoutePatternWarning[];
export {
  InvalidationRecord,
  InvalidationRecorder,
  MockQueryOptions,
  MockRefresh,
  MutationFixture,
  MutationFixtureInitial,
  MutationTestRegistry,
  QueryTestRegistry,
  type RenderOptions,
  type RenderResult,
  RoutePatternWarning,
  type RouteRenderOptions,
  cleanup,
  click,
  createInvalidationRecorder,
  createMutationTestRegistry,
  createQueryTestRegistry,
  dispatch,
  flush,
  getRouteWarnings,
  mockQuery,
  mutationState,
  render,
  renderRoute,
  submit,
  type,
};

/** The browser evaluation and handle operations needed from Playwright Page or Frame. */
export interface WebMcpTestPage {
  evaluate<TResult, TArg>(
    run: (argument: TArg) => TResult | Promise<TResult>,
    argument: TArg
  ): Promise<TResult>;
  evaluateHandle<THandle, TArg>(
    run: (argument: TArg) => THandle,
    argument: TArg
  ): Promise<{
    evaluate<TResult>(
      run: (handle: THandle) => TResult | Promise<TResult>
    ): Promise<TResult>;
    dispose(): Promise<void>;
  }>;
}

/** A serializable snapshot of the metadata the browser exposed for a tool. */
export interface WebMcpTestTool {
  readonly name: string;
  readonly description: string;
  readonly title: string;
  readonly inputSchema: {
    readonly properties?: Readonly<Record<string, unknown>>;
  } | null;
  readonly outputSchema: object | null;
  readonly annotations: object | null;
}

/** Compare native form controls with the parameters the browser exposes. */
export interface WebMcpFormInspection {
  readonly name: string | null;
  readonly status:
    | 'unsupported'
    | 'missing-metadata'
    | 'ambiguous'
    | 'not-discovered'
    | 'discovered';
  readonly missingAttributes: readonly ('toolname' | 'tooldescription')[];
  readonly parameters: readonly string[];
  readonly fields: readonly {
    readonly name: string;
    readonly control: string;
    readonly status:
      | 'hidden'
      | 'disabled'
      | 'unnamed'
      | 'unverified'
      | 'exposed'
      | 'not-exposed';
  }[];
}

/** Drive genuine, document-local WebMCP discovery and invocation in browser tests. */
export interface WebMcpBrowserTest {
  list(): Promise<readonly WebMcpTestTool[]>;
  inspectForm(selector: string): Promise<WebMcpFormInspection>;
  /** Resolve with the decoded result, or undefined when the tool navigates. */
  invoke(
    name: string,
    input?: object,
    options?: { readonly signal?: AbortSignal }
  ): Promise<unknown>;
}

/** Test agent discovery, reviewed submission, and cancellation in a Playwright Page or Frame. */
export declare function webMcpBrowser(page: WebMcpTestPage): WebMcpBrowserTest;
