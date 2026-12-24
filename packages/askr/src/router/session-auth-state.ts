import type { AuthContext } from '@askrjs/auth';
import type { RouteAuthOptions } from '../common/router';

export interface SessionRecovery {
  readonly href: string;
  readonly document: boolean;
}

/** Private boot/router bridge. Only the factory's exact configuration opts in. */
export interface SessionAuthState {
  read(): AuthContext | undefined;
  capture(): () => void;
  adopt(context: AuthContext): boolean;
  attach(
    root: object,
    retire: () => void,
    mounted?: boolean
  ): (preserveIdentity?: boolean) => void;
  hasMountedRoots(): boolean;
  /** The recovery chosen since the identity last changed. */
  recovery(): SessionRecovery | undefined;
  /** A route of `owner` resolved: to a page, or to a redirect from `from`. */
  settled(owner: object, from?: string, basePath?: string): void;
  /** Throws when another recovery would only repeat an earlier one. */
  recover(
    failure: unknown,
    returnTo: string,
    basePath?: string,
    owner?: object
  ): SessionRecovery | undefined;
  /**
   * The same target for a server request, which changes and remembers nothing.
   * Throws when the login page itself needs sign-in.
   */
  redirect(
    failure: unknown,
    returnTo: string,
    basePath: string
  ): SessionRecovery | undefined;
}

const states = new WeakMap<RouteAuthOptions, SessionAuthState>();
const invalidatedRoots = new WeakSet<object>();

export function markSessionRootInvalidated(root: object): void {
  invalidatedRoots.add(root);
}

export function isSessionRootInvalidated(root: object): boolean {
  return invalidatedRoots.has(root);
}

export function clearSessionRootInvalidated(root: object): void {
  invalidatedRoots.delete(root);
}

export function registerSessionAuthState(
  options: RouteAuthOptions,
  state: SessionAuthState
): void {
  states.set(options, state);
}

export function getSessionAuthState(
  options: RouteAuthOptions | undefined
): SessionAuthState | undefined {
  return options ? states.get(options) : undefined;
}
