/**
 * Component instances and positional hooks.
 *
 * A component instance is an Owner that persists across renders. Its render
 * is a computation: the component function runs with a hook cursor reset to
 * zero, reads are tracked, and a change to anything it read schedules the
 * instance in the render lane. Hooks claim slots by call order; a later render
 * must claim the same kinds in the same order.
 */

import type { PortalPart } from '../../common/portal';
import type {
  ComponentContext,
  ComponentFunction,
} from '../../common/component';
import type { Props } from '../../common/props';
import { Owner, getOwner, runWithOwner, type Cleanup } from '../reactive/owner';
import {
  Computation,
  Signal,
  writeHeld,
  type HeldWrite,
} from '../reactive/graph';
import { schedule, type Job } from '../reactive/scheduler';
import { withRendering } from './render-state';
import { isTimingRenders, reportRenderTime } from './diagnostics';
import { recordUndo } from './journal';
import {
  setupDefinitionFor,
  type SetupDefinition,
  type SetupRender,
} from './setup';

export type HookKind = string;

export interface RenderHost {
  /** Re-render a component instance on its own (scheduled update). */
  rerender(instance: ComponentInstance): void;
  /** Whether what `instance` renders stands before `node` in the document. */
  isBefore(instance: ComponentInstance, node: Node): boolean;
}

interface HydrationRenderHost {
  /**
   * While hydrating, render `instance` again once the rest of its root has
   * rendered, claiming server nodes from where it rendered first. Returns
   * false when not hydrating.
   */
  deferHydration(
    instance: ComponentInstance,
    writers: () => readonly PortalPart[],
    defaultHost: boolean
  ): boolean;
  /** While hydrating a `<Portal>`: the server's comment where it stands. */
  claimWriterAnchor(portal: boolean): Comment | undefined;
  /** `instance` renders writer `id`: claim that writer's server nodes. */
  adoptPart(
    instance: ComponentInstance,
    id: number,
    anchor: Comment | undefined
  ): void;
}

let hydrationRenderHost: HydrationRenderHost | null = null;

export function getHydrationRenderHost(): HydrationRenderHost | null {
  return hydrationRenderHost;
}

export function withHydrationRenderHost<T>(
  host: HydrationRenderHost | null,
  render: () => T
): T {
  const previous = hydrationRenderHost;
  hydrationRenderHost = host;
  try {
    return render();
  } finally {
    hydrationRenderHost = previous;
  }
}

let renderHost: RenderHost | null = null;
let nextContextRevision = 0;
/** Bumped whenever any instance's `contextRevision` changes or is undone. */
let contextEpoch = 0;

/** Current context epoch; cached inherited revisions are valid within one. */
export function getContextEpoch(): number {
  return contextEpoch;
}

export function setRenderHost(host: RenderHost): void {
  renderHost = host;
}

/** The current value of one provider of a lexical scope. */
export class ScopeCell extends Signal<unknown> {
  /**
   * Writes whose readers are stale and not yet scheduled. Kept here, not in a
   * commit callback: a provider that renders again before it commits discards
   * the callbacks of the earlier render.
   */
  readonly unpublished: HeldWrite[] = [];

  readonly publish = (): void => {
    for (const write of this.unpublished.splice(0)) write.publish();
  };
}

// Allocate private arrays on the first hook claim or server render.
const EMPTY_SLOTS: never[] = [];
Object.freeze(EMPTY_SLOTS);

export class ComponentInstance extends Owner {
  fn: ComponentFunction;
  props: Props;
  propsSource: Signal<Props> | null = null;
  readonly setupDefinition: SetupDefinition | undefined;
  readonly depth: number;
  hooks: unknown[] = EMPTY_SLOTS;
  hookKinds: HookKind[] = EMPTY_SLOTS;
  hookIndex = 0;
  /** Name for diagnostics when the component function's name is not it. */
  name: string | null = null;
  /** Set once the first render has committed. */
  mounted = false;
  renderCount = 0;
  readonly computation: Computation<unknown>;
  /** Callbacks to run after this instance's next commit. */
  commitQueue: Array<() => void | Cleanup> | null = null;
  /** Renderer bookkeeping that must settle before the next render job. */
  commitSyncQueue: Array<() => void> | null = null;
  private abortController: AbortController | null = null;
  private lifetimeEnded = false;
  private setupRender: SetupRender | null = null;
  private setupPhase: 'setup' | 'render' | null = null;
  /** Renderer-owned view of this instance's committed output. */
  view: unknown = null;
  /** Rendering on the server: lifecycle work that needs a commit is skipped. */
  server = false;
  /** Resource render-order keys recorded for this SSR component. */
  serverResourceKeys: string[] = EMPTY_SLOTS;
  /** Resource keys claimed from this component's SSR marker during hydration. */
  hydrationResourceKeys: readonly string[] | null = null;
  hydrationResourceIndex = 0;
  /** Server render context passed to the component as `context.ssr`. */
  serverContext: unknown = undefined;
  /** Error boundary handler, when this instance is a boundary. */
  boundary:
    | ((error: unknown, relayed?: boolean, reported?: boolean) => boolean)
    | null = null;
  contextRevision = 0;
  seenAncestorContextRevision = 0;
  /** Highest `contextRevision` among component ancestors, cached per epoch. */
  inheritedContextRevision = 0;
  inheritedContextEpoch = -1;

  get displayName(): string {
    return this.name ?? this.fn.name;
  }

  constructor(
    parent: Owner | null,
    fn: ComponentFunction,
    props: Props,
    onStale?: () => void
  ) {
    super(parent);
    this.fn = fn;
    this.props = props;
    this.setupDefinition = setupDefinitionFor(fn);
    this.depth = depthOf(parent) + 1;
    this.computation = new Computation<unknown>(
      this,
      () => this.invoke(),
      onStale ?? renderLaneScheduler(this),
      null,
      'previous'
    );
  }

  get signal(): AbortSignal {
    if (!this.abortController) {
      this.abortController = new AbortController();
      if (this.lifetimeEnded)
        this.abortController.abort(COMPONENT_ABORT_REASON);
    }
    return this.abortController.signal;
  }

  /** Run the component function. Called only through `computation`. */
  private invoke(): unknown {
    const previous = enterInstance(this);
    this.hookIndex = 0;
    this.hydrationResourceIndex = 0;
    if (this.server) this.serverResourceKeys = [];
    // Commit work belongs to the render that registers it.
    this.commitQueue = null;
    this.commitSyncQueue = null;
    try {
      const context = createComponentContext(this);
      const started = !this.server && isTimingRenders() ? Date.now() : 0;
      const output = withRendering(() =>
        runWithOwner(this, () => {
          const setup = this.setupDefinition;
          if (!setup) return this.fn(this.props, context);
          if (!this.setupRender) {
            this.setupPhase = 'setup';
            try {
              this.setupRender = setup(this.props, context, () =>
                (this.propsSource ??= new Signal(this.props)).read()
              );
            } finally {
              this.setupPhase = null;
            }
            verifyHookCount(this);
          }
          this.setupPhase = 'render';
          try {
            return this.setupRender(this.props, context);
          } finally {
            this.setupPhase = null;
          }
        })
      );
      if (started) {
        reportRenderTime(
          this,
          this.displayName || '<anonymous>',
          Date.now() - started
        );
      }
      if (!this.setupDefinition) verifyHookCount(this);
      this.renderCount++;
      return output;
    } finally {
      enterInstance(previous);
    }
  }

  /** Render now with the current props, tracking reads. Throws on failure. */
  render(onDiscard?: (undo: () => void) => void): unknown {
    if (onDiscard && this.mounted) {
      const sources = new Set(this.computation._sources ?? []);
      onDiscard(() => this.computation.restoreSources(sources));
    }
    this.computation.run();
    if (this.computation._hasError) throw this.computation._error;
    return this.computation._value;
  }

  /**
   * Make `value` visible under `key` to everything this instance renders.
   * Called during render; undone if the render is discarded.
   */
  provide(key: unknown, value: unknown): void {
    const had = this.context?.has(key) ?? false;
    const previous = this.context?.get(key);
    if (had && Object.is(previous, value)) return;
    const previousRevision = this.contextRevision;
    this.contextRevision = ++nextContextRevision;
    contextEpoch++;
    this.setContext(key, value);
    recordUndo(() => {
      this.contextRevision = previousRevision;
      contextEpoch++;
      if (had) this.setContext(key, previous);
      else this.deleteContext(key);
    });
  }

  /**
   * `provide()` for a lexical scope. The provider keeps one cell for its
   * whole life and readers subscribe to it, so a change also reaches those
   * its render does not revisit (below an element whose props are unchanged).
   * Readers the same pass renders see the new value at once; the others are
   * scheduled only when this render commits, and never if it is discarded.
   */
  provideScope(key: unknown, value: unknown): void {
    const cell = this.context?.get(key);
    if (!(cell instanceof ScopeCell)) {
      this.provide(key, new ScopeCell(value));
      return;
    }
    const previous = cell.peek();
    if (!Object.is(previous, value)) {
      const write = writeHeld(cell, value);
      cell.unpublished.push(write);
      const previousRevision = this.contextRevision;
      this.contextRevision = ++nextContextRevision;
      contextEpoch++;
      recordUndo(() => {
        this.contextRevision = previousRevision;
        contextEpoch++;
        const index = cell.unpublished.indexOf(write);
        if (index >= 0) cell.unpublished.splice(index, 1);
        write.revert();
      });
    }
    // Every render with readers still to schedule asks again.
    if (cell.unpublished.length) this.onCommitSync(cell.publish);
  }

  /** Replace props for the render that follows; undone if it is discarded. */
  setProps(props: Props): void {
    const previous = this.props;
    if (previous === props) return;
    this.props = props;
    this.propsSource?.write(props);
    recordUndo(() => {
      this.props = previous;
      this.propsSource?.write(previous);
    });
  }

  onCommit(fn: () => void | Cleanup): void {
    (this.commitQueue ??= []).push(fn);
  }

  onCommitSync(fn: () => void): void {
    (this.commitSyncQueue ??= []).push(fn);
  }

  isSetupRenderPhase(): boolean {
    return this.setupPhase === 'render';
  }

  protected override onDispose(): void {
    this.lifetimeEnded = true;
    this.abortController?.abort(COMPONENT_ABORT_REASON);
    // A retained instance (a stale closure, a diagnostic) must not keep the
    // detached DOM, its ancestors, or the hook values alive.
    this.view = null;
    this.hooks = EMPTY_SLOTS;
  }
}

function createComponentContext(instance: ComponentInstance): ComponentContext {
  const context: ComponentContext = {
    get signal() {
      return instance.signal;
    },
    set signal(value) {
      Object.defineProperty(this, 'signal', {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    },
  };
  if (instance.server)
    context.ssr = instance.serverContext as ComponentContext['ssr'];
  return context;
}

const COMPONENT_ABORT_REASON = new DOMException(
  'This operation was aborted',
  'AbortError'
);

function depthOf(owner: Owner | null): number {
  for (let o = owner; o; o = o.parent) {
    if (o instanceof ComponentInstance) return o.depth;
    const depth = (o as { depth?: number }).depth;
    if (typeof depth === 'number') return depth;
  }
  return 0;
}

function renderLaneScheduler(instance: ComponentInstance) {
  let job: Job | null = null;
  return () => {
    job ??= {
      depth: instance.depth,
      run: () => renderHost?.rerender(instance),
      cancel: () => instance.computation.dropScheduled(),
      get name() {
        return instance.displayName;
      },
      get skip() {
        return instance.disposed || !instance.computation.stale;
      },
    };
    schedule(job, 'render');
  };
}

let currentInstance: ComponentInstance | null = null;

function enterInstance(
  instance: ComponentInstance | null
): ComponentInstance | null {
  const previous = currentInstance;
  currentInstance = instance;
  return previous;
}

export function getCurrentInstance(): ComponentInstance | null {
  return currentInstance;
}

export function requireInstance(api: string): ComponentInstance {
  const instance = currentInstance;
  if (!instance) {
    throw new Error(
      `${api} can only be called during component render execution. ` +
        `Move ${api} calls to the top level of your component function.`
    );
  }
  return instance;
}

/**
 * Claim the next hook slot. Returns the slot index; the caller stores its
 * value in `instance.hooks[index]`.
 */
export function claimHook(instance: ComponentInstance, kind: HookKind): number {
  if (instance.isSetupRenderPhase()) {
    throw new Error(
      `[Askr] ${kind}() cannot be called during setup component render. ` +
        'Declare lifecycle values in the setup callback.'
    );
  }
  const index = instance.hookIndex++;
  const expected = instance.hookKinds[index];
  if (expected === undefined) {
    if (instance.renderCount > 0) {
      throw hookOrderError(instance, index, kind, undefined);
    }
    if (instance.hookKinds === EMPTY_SLOTS) {
      instance.hooks = [];
      instance.hookKinds = [];
    }
    instance.hookKinds[index] = kind;
  } else if (expected !== kind) {
    throw hookOrderError(instance, index, kind, expected);
  }
  return index;
}

function verifyHookCount(instance: ComponentInstance): void {
  if (
    instance.renderCount > 0 &&
    instance.hookIndex !== instance.hookKinds.length
  ) {
    throw hookOrderError(
      instance,
      instance.hookIndex,
      undefined,
      instance.hookKinds[instance.hookIndex]
    );
  }
}

export class HookOrderChangeError extends Error {
  constructor(
    readonly instance: ComponentInstance,
    message: string
  ) {
    super(message);
  }
}

function hookOrderError(
  instance: ComponentInstance,
  index: number,
  actual: HookKind | undefined,
  expected: HookKind | undefined
): Error {
  const name = instance.displayName || 'anonymous component';
  return new HookOrderChangeError(
    instance,
    `[Askr] Hook order changed in ${name}: slot ${index} was ` +
      `${expected ? `${expected}()` : 'not claimed'} on the first render but ` +
      `${actual ? `${actual}()` : 'not claimed'} now. ` +
      `Call state(), derive() and other lifecycle APIs unconditionally at the ` +
      `top level of the component, in the same order on every render.`
  );
}

/** The nearest component instance owning the current execution. */
export function getLifecycleInstance(): ComponentInstance | null {
  if (currentInstance) return currentInstance;
  for (let owner = getOwner(); owner; owner = owner.parent) {
    if (owner instanceof ComponentInstance) return owner;
  }
  return null;
}

/** Schedule a standalone re-render of `instance`. */
export function invalidateInstance(instance: ComponentInstance): void {
  instance.computation.invalidate();
}

export function getRenderHost(): RenderHost | null {
  return renderHost;
}
