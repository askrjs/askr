import type { RenderableChild } from '../common/vnode';
import { anyAbortSignal } from '../common/abort-signal';
import type { JSXElement } from '../common/jsx';
import type { KnownIntrinsicElementProps } from '../common/props';
import type { ObjectSchema } from '@askrjs/schema';
import { getSignal, state } from '../core/api/state';
import {
  currentAppRuntime,
  currentComponent,
  onRenderDiscard,
} from '../core/api/hooks';
import {
  isCsrfCookieName,
  readSubmitTimeCsrfToken,
  TOKEN_PATTERN,
} from './csrf';
import { getCurrentRenderData } from '../common/render-context';
import {
  assertDataRuntimeActive,
  invalidateQueriesForRuntime,
  resolveDataRuntimeState,
  type DataRuntimeState,
} from '../data/data-runtime';
import { readActionFramework } from './runtime';
import { isCurrentAsyncGeneration, raceAbort } from '../data/shared';
import { resolveNavigationUrl } from '../common/url';
import { followSameOriginRedirect } from '../common/redirect-host';

const actionSubmissionGenerations = new WeakMap<object, number>();
const actionRuntimeBindings = new WeakMap<
  object,
  { readonly runtime: DataRuntimeState; readonly actionId: string }
>();

function csrfToken(): string | undefined {
  const value =
    getCurrentRenderData()?.framework.csrf ?? readActionFramework().csrf;
  return typeof value === 'string' ? value : undefined;
}

/** A declared server action, built by {@link defineAction}, bound to a form via {@link ActionForm}. */
export interface ActionDescriptor<
  TInput extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly id: string;
  readonly input: ObjectSchema<TInput>;
  readonly invalidates: readonly string[];
}
/** Declare a server action with a stable id, input schema, and query prefixes to invalidate on success. */
export function defineAction<TInput extends Record<string, unknown>>(options: {
  readonly id: string;
  readonly input: ObjectSchema<TInput>;
  readonly invalidates?: readonly string[];
}): ActionDescriptor<TInput> {
  if (!options.id) throw new Error('defineAction requires a stable id.');
  if (options.input.kind !== 'object')
    throw new Error('defineAction input must be an object schema.');
  return Object.freeze({
    id: options.id,
    input: options.input,
    invalidates: Object.freeze([...(options.invalidates ?? [])]),
  });
}
/** A native form bound to a declared action; it is not a synthetic event API. */
export function ActionForm<TInput extends Record<string, unknown>>({
  action,
  children,
  ...props
}: {
  readonly action: ActionDescriptor<TInput>;
  readonly children?: RenderableChild;
  readonly [key: string]: unknown;
} & Pick<
  KnownIntrinsicElementProps['form'],
  | 'toolname'
  | 'tooldescription'
  | 'toolautosubmit'
  | Extract<keyof KnownIntrinsicElementProps['form'], `onSubmit${string}`>
>): JSXElement {
  const token = csrfToken();
  return (
    <form {...props} method="post">
      <input type="hidden" name="_askr_action" value={action.id} />
      {token ? <input type="hidden" name="_csrf" value={token} /> : null}
      {children}
    </form>
  );
}
/** Server-replayed validation failure for an {@link ActionForm} submission. */
export interface ActionValidationError {
  readonly kind: 'invalid';
  readonly action: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly issues: readonly unknown[];
  readonly fieldErrors: Readonly<Record<string, readonly string[]>>;
}
/** Pending/result/error status for an action, as reported by the `action()` hook. */
export interface ActionStatus<TResult = unknown> {
  readonly pending: boolean;
  readonly result?: TResult;
  readonly error?: unknown;
}

function validationError(
  value: unknown,
  actionId: string
): ActionValidationError | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const replay = value as Partial<ActionValidationError>;
  if (replay.kind !== 'invalid' || replay.action !== actionId) return undefined;
  if (!replay.values || !Array.isArray(replay.issues) || !replay.fieldErrors)
    return undefined;
  return replay as ActionValidationError;
}

function initialStatus<TResult>(actionId: string): ActionStatus<TResult> {
  const replay = validationError(
    getCurrentRenderData()?.framework.action ?? readActionFramework().action,
    actionId
  );
  return replay ? { pending: false, error: replay } : { pending: false };
}

/**
 * Validate an action redirect and return its absolute URL. Path-like targets
 * that leave the origin, including dot segments that collapse to `//host`,
 * are refused by {@link resolveNavigationUrl}; explicit URLs on another origin
 * are refused here. The absolute form keeps the redirect on the origin.
 */
function normalizeActionRedirect(value: string): string {
  const current = new URL(location.href);
  const target = resolveNavigationUrl(value, current.href);
  if (
    (target.protocol !== 'http:' && target.protocol !== 'https:') ||
    target.origin !== current.origin
  ) {
    throw new TypeError('Action redirects must stay on the current origin.');
  }
  return target.href;
}

/**
 * The `Error` an action submission rejects with for a failed or unreadable
 * response. The message always carries the HTTP status, plus a string
 * error, or the `detail`, `message`, or `title` of an error object or RFC 7807
 * problem body. The server value, or the body parse failure, is kept as
 * `cause`.
 */
function actionFailure(status: number, cause?: unknown): Error {
  let detail = typeof cause === 'string' ? cause : undefined;
  if (cause && typeof cause === 'object' && !(cause instanceof Error)) {
    const fields = cause as Record<string, unknown>;
    detail = [fields.detail, fields.message, fields.title].find(
      (field): field is string => typeof field === 'string'
    );
  }
  const error = new Error(
    detail
      ? `Action failed (${status}): ${detail}`
      : `Action failed (${status}).`
  );
  if (cause !== undefined) {
    (error as Error & { cause?: unknown }).cause = cause;
  }
  return error;
}

/**
 * Bind an action descriptor to the calling component and return its
 * `{ state, submit }` handle. `action()` allocates its status with `state()`,
 * so it follows the same rule: call it during component render, at the top
 * level and in the same order on every render. `submit()` itself may be
 * called from event handlers or other async work. An explicit csrfToken
 * resolver runs fresh for every submission under the component/data lifetime.
 * Its undefined result omits the token instead of falling back to SSR data.
 * Without a resolver the token is read at every submission: the hydration
 * token (until the session identity changes), else the `csrf-token` meta
 * element, else the cookie named by `csrfCookie`.
 */
export function action<
  TInput extends Record<string, unknown>,
  TResult = unknown,
>(
  descriptor: ActionDescriptor<TInput>,
  options?: {
    readonly csrfToken?: (signal: AbortSignal) => Promise<string | undefined>;
    readonly csrfCookie?: string;
  }
) {
  if (
    options !== undefined &&
    (options === null ||
      typeof options !== 'object' ||
      Array.isArray(options) ||
      Object.keys(options).some(
        (key) => key !== 'csrfToken' && key !== 'csrfCookie'
      ))
  ) {
    throw new TypeError('action options accept only csrfToken and csrfCookie.');
  }
  // A present key must be a resolver: `{ csrfToken: undefined }` is more
  // likely a lost value than a request for the default token sources.
  if (
    options !== undefined &&
    'csrfToken' in options &&
    typeof options.csrfToken !== 'function'
  ) {
    throw new TypeError('action csrfToken requires an explicit resolver.');
  }
  if (
    options?.csrfCookie !== undefined &&
    !isCsrfCookieName(options.csrfCookie)
  ) {
    throw new TypeError('action csrfCookie must be a cookie name.');
  }
  const resolveToken = options?.csrfToken;
  const csrfCookie = options?.csrfCookie;
  // The render-data token first, as `ActionForm` reads it, then the app's.
  const appRuntime = currentAppRuntime();
  const token =
    csrfToken() ??
    (typeof appRuntime?.framework.csrf === 'string'
      ? appRuntime.framework.csrf
      : undefined);
  const runtime = resolveDataRuntimeState(undefined, true);
  if (runtime.retired) {
    const instance = currentComponent();
    const existing =
      instance?.hookKinds[instance.hookIndex] === 'state'
        ? instance.hooks[instance.hookIndex]
        : undefined;
    const binding =
      typeof existing === 'function'
        ? actionRuntimeBindings.get(existing)
        : undefined;
    // Disposal permits an existing mounted reader, never a new action owner.
    if (binding?.runtime !== runtime || binding?.actionId !== descriptor.id)
      assertDataRuntimeActive(runtime);
  }
  const lifetime = composedActionSignal(getSignal(), runtime.retirement.signal);
  const value = state<ActionStatus<TResult>>(
    initialStatus<TResult>(descriptor.id)
  );
  const previousBinding = actionRuntimeBindings.get(value);
  if (
    previousBinding?.runtime !== runtime ||
    previousBinding?.actionId !== descriptor.id
  ) {
    const binding = { runtime, actionId: descriptor.id };
    actionRuntimeBindings.set(value, binding);
    onRenderDiscard(() => {
      if (actionRuntimeBindings.get(value) !== binding) return;
      if (previousBinding) actionRuntimeBindings.set(value, previousBinding);
      else actionRuntimeBindings.delete(value);
    });
  }
  const setValue = value.set;
  return {
    state: value,
    async submit(
      input: TInput,
      { signal: callerSignal }: { readonly signal?: AbortSignal } = {}
    ): Promise<TResult> {
      lifetime.throwIfAborted();
      callerSignal?.throwIfAborted();
      let releaseSignal: (() => void) | undefined;
      const signal = callerSignal
        ? anyAbortSignal([lifetime, callerSignal], (release) => {
            releaseSignal = release;
          })
        : lifetime;
      const generation = (actionSubmissionGenerations.get(value) ?? 0) + 1;
      actionSubmissionGenerations.set(value, generation);
      // Keep the last settled result visible while a replacement submission
      // is in flight. This is important for hydrated forms, where users may
      // submit again before the first request settles.
      try {
        setValue((previous) => ({ pending: true, result: previous.result }));
        signal.throwIfAborted();
        const submissionToken = resolveToken
          ? await raceAbort(Promise.resolve(resolveToken(signal)), [signal])
          : readSubmitTimeCsrfToken(token, csrfCookie);
        signal.throwIfAborted();
        if (
          resolveToken &&
          submissionToken !== undefined &&
          (typeof submissionToken !== 'string' ||
            !TOKEN_PATTERN.test(submissionToken))
        ) {
          throw new TypeError(
            'action csrfToken must resolve to a non-empty ASCII token or undefined.'
          );
        }
        const responsePromise = fetch(location.href, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/vnd.askr.action+json;v=1',
            'x-askr-action': descriptor.id,
            ...(submissionToken
              ? { 'x-askr-csrf-token': submissionToken }
              : {}),
          },
          body: JSON.stringify(input),
          signal,
        });
        const responseResult = responsePromise.then(async (response) => {
          let parsed: unknown;
          try {
            const body = await response.text();
            // A bodiless success (204/205 or an empty 2xx) is a completed
            // mutation with no result; it still runs declared invalidations.
            parsed = response.ok && body === '' ? undefined : JSON.parse(body);
          } catch (cause) {
            // A proxy or crashed server can answer with HTML or plain text;
            // keep the HTTP status visible rather than a JSON parse error.
            throw actionFailure(response.status, cause);
          }
          const envelope = (parsed ?? {}) as {
            result?: TResult;
            error?: unknown;
            invalidates?: unknown;
            redirect?: unknown;
            kind?: unknown;
            action?: unknown;
            values?: unknown;
            issues?: unknown;
            fieldErrors?: unknown;
          };
          if (!response.ok) {
            if (envelope.error != null) {
              throw actionFailure(response.status, envelope.error);
            }
            // Otherwise report the body itself, such as a problem response.
            throw (
              validationError(envelope, descriptor.id) ??
              actionFailure(response.status, parsed ?? undefined)
            );
          }
          const redirect =
            typeof envelope.redirect === 'string'
              ? normalizeActionRedirect(envelope.redirect)
              : undefined;
          const invalidates = Array.isArray(envelope.invalidates)
            ? envelope.invalidates.filter(
                (prefix): prefix is string => typeof prefix === 'string'
              )
            : descriptor.invalidates;
          // A client abort cannot undo a server mutation that has already
          // succeeded. Observe the response independently of the caller so
          // surviving query readers still become stale, without publishing
          // action state or following a late redirect.
          const runtimes = new Set([runtime]);
          const currentBinding = actionRuntimeBindings.get(value);
          if (currentBinding?.actionId === descriptor.id) {
            runtimes.add(currentBinding.runtime);
          }
          for (const targetRuntime of runtimes) {
            for (const prefix of invalidates) {
              invalidateQueriesForRuntime(targetRuntime, prefix, true);
            }
          }
          return { envelope, redirect };
        });
        // If cancellation wins the race, the response observer still needs
        // to consume and classify a later response without an unhandled error.
        void responseResult.catch(() => undefined);
        const { envelope, redirect } = await raceAbort(responseResult, [
          signal,
        ]);
        signal.throwIfAborted();
        if (
          isCurrentAsyncGeneration(
            actionSubmissionGenerations.get(value) ?? 0,
            generation
          )
        ) {
          setValue({ pending: false, result: envelope.result });
          signal.throwIfAborted();
          if (redirect) followSameOriginRedirect(redirect);
        }
        return envelope.result as TResult;
      } catch (error) {
        if (
          !lifetime.aborted &&
          isCurrentAsyncGeneration(
            actionSubmissionGenerations.get(value) ?? 0,
            generation
          )
        ) {
          if (signal.aborted) {
            setValue((previous) => ({
              pending: false,
              result: previous.result,
            }));
          } else {
            setValue({ pending: false, error });
          }
        }
        throw error;
      } finally {
        releaseSignal?.();
      }
    },
  };
}

/**
 * The component's signal joined with its runtime's, computed once per pair.
 * Without native `AbortSignal.any` the join adds listeners, and a render runs
 * `action()` again each time, so the join is cached per component signal.
 */
const composedActionSignals = new WeakMap<
  AbortSignal,
  WeakMap<AbortSignal, AbortSignal>
>();

function composedActionSignal(
  owner: AbortSignal,
  retirement: AbortSignal
): AbortSignal {
  let byRetirement = composedActionSignals.get(owner);
  if (!byRetirement) {
    byRetirement = new WeakMap();
    composedActionSignals.set(owner, byRetirement);
  }
  let composed = byRetirement.get(retirement);
  if (!composed) {
    composed = anyAbortSignal([owner, retirement]);
    byRetirement.set(retirement, composed);
  }
  return composed;
}
