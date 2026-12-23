/**
 * Lexical scopes. A scope's provider is a component that records its value
 * on its own lifetime; `readScope()` finds the nearest provider by walking up
 * the owner tree from the code that is running.
 */

import { ELEMENT_TYPE, Fragment, type JSXElement } from '../../common/jsx';
import { ScopeCell } from '../component/instance';
import { getOwner, type Owner } from '../reactive/owner';
import { currentComponent } from './hooks';

type ScopeChildren = unknown;

/** A lexical scope created by {@link defineScope}. */
export interface Scope<T> {
  (props: { value: T; children?: ScopeChildren }): JSXElement;
  readonly key: symbol;
  readonly defaultValue: T;
}

interface ProviderProps {
  scopeKey: symbol;
  value: unknown;
  children?: ScopeChildren;
}

// Only lexical providers are copied into a deferred pass. Other owner context
// (including the application runtime) belongs to its original render.
const scopes = new WeakMap<Owner, ReadonlyMap<symbol, unknown>>();

export function captureScope(): () => void {
  const values = new Map<symbol, unknown>();
  for (let owner = getOwner(); owner; owner = owner.parent) {
    for (const [key, value] of scopes.get(owner) ?? []) {
      if (!values.has(key)) values.set(key, value);
    }
  }
  return () => {
    const owner = getOwner();
    if (!owner) return;
    for (const [key, value] of values) owner.setContext(key, value);
    scopes.set(owner, values);
  };
}

function ScopeProvider(props: ProviderProps): unknown {
  const instance = currentComponent();
  if (instance?.serverContext)
    scopes.set(instance, new Map([[props.scopeKey, props.value]]));
  instance?.provideScope(props.scopeKey, props.value);
  if (typeof Node !== 'undefined' && props.children instanceof Node) {
    return null;
  }
  return {
    $$typeof: ELEMENT_TYPE,
    type: Fragment,
    props: { children: props.children },
    key: null,
  };
}

/** Create a scope whose value defaults to `defaultValue`. */
export function defineScope<T>(defaultValue: T): Scope<T> {
  const key = Symbol('AskrScope');
  const scope = (props: { value: T; children?: ScopeChildren }): JSXElement =>
    ({
      $$typeof: ELEMENT_TYPE,
      type: ScopeProvider,
      props: { scopeKey: key, value: props.value, children: props.children },
      key: null,
    }) as unknown as JSXElement;
  return Object.assign(scope, { key, defaultValue });
}

const NOT_FOUND = Symbol('not-found');

/** Whether `readScope()` can run here (inside a render or owned callback). */
export function isScopeReadable(): boolean {
  return getOwner() !== null;
}

/** Read the nearest provided value of `scope`, or its default. */
export function readScope<T>(scope: Scope<T>): T {
  const owner = getOwner();
  if (!owner) {
    throw new Error(
      'readScope() can only be called during component render or async resource execution. ' +
        'Ensure you are calling this from inside your component or resource function.'
    );
  }
  const value = owner.lookupScope(scope.key, NOT_FOUND);
  if (value === NOT_FOUND) return scope.defaultValue;
  // A deferred pass holds copied values (see captureScope), not cells.
  return (value instanceof ScopeCell ? value.read() : value) as T;
}
