import {
  JSXElementType,
  JSXElement,
  Props,
  KnownIntrinsicElementProps,
} from '../elements.js';
import '../jsx-globals.js';
import { InferSchema, ObjectSchema } from '../peer-types.js';
import { StateTuple, state } from './state.js';
import { RenderableChild } from './context.js';
import { on } from './lifecycle.js';
import { invalidate } from './data.js';

/** A declared server action, built by {@link defineAction}, bound to a form via {@link ActionForm}. */
interface ActionDescriptor<
  TInput extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly id: string;
  readonly input: ObjectSchema<TInput>;
  readonly invalidates: readonly string[];
}

/** Declare a server action with a stable id, input schema, and query prefixes to invalidate on success. */
declare function defineAction<TInput extends Record<string, unknown>>(options: {
  readonly id: string;
  readonly input: ObjectSchema<TInput>;
  readonly invalidates?: readonly string[];
}): ActionDescriptor<TInput>;

/** A native form bound to a declared action; it is not a synthetic event API. */
declare function ActionForm<TInput extends Record<string, unknown>>({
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
>): JSXElement;

/** Server-replayed validation failure for an {@link ActionForm} submission. */
interface ActionValidationError {
  readonly kind: 'invalid';
  readonly action: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly issues: readonly unknown[];
  readonly fieldErrors: Readonly<Record<string, readonly string[]>>;
}

/** Pending/result/error status for an action, as reported by the `action()` hook. */
interface ActionStatus<TResult = unknown> {
  readonly pending: boolean;
  readonly result?: TResult;
  readonly error?: unknown;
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
 * token (until the session identity changes), else the \`csrf-token\` meta
 * element, else the cookie named by \`csrfCookie\`.
 */
declare function action<
  TInput extends Record<string, unknown>,
  TResult = unknown,
>(
  descriptor: ActionDescriptor<TInput>,
  options?: {
    readonly csrfToken?: (signal: AbortSignal) => Promise<string | undefined>;
    /** Name of a cookie holding the token, read at submit when no other source has one. */
    readonly csrfCookie?: string;
  }
): {
  state: StateTuple<ActionStatus<TResult>>;
  /** Submit the action, optionally canceling the client request with a caller signal. */
  submit(
    input: TInput,
    options?: { readonly signal?: AbortSignal }
  ): Promise<TResult>;
};
export {
  ActionDescriptor,
  defineAction,
  ActionForm,
  ActionValidationError,
  ActionStatus,
  action,
};
