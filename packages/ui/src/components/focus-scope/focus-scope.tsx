import type { JSX } from '@askrjs/askr/jsx-runtime';
import { Slot } from '@askrjs/askr/foundations/structures';
import { state } from '@askrjs/askr';
import { composeRefs, type Ref } from '@askrjs/askr/foundations/utilities';
import { mergeComponentProps } from '../_internal/component-props';
import {
  isHTMLElement,
  isFocusable,
  focusScopeContent,
  getTabbableElements,
  markKeyboardModality,
} from '../_internal/focus';
import { focusBranchOwners } from '../_internal/focus/branch';
import { resolveCompoundId } from '../_internal/id';
import type {
  FocusScopeAsChildProps,
  FocusScopeProps,
} from './focus-scope.types';

type ScopeEntry = {
  node: HTMLElement | null;
  previousFocused: HTMLElement | null;
  /** Where `previousFocused` came from, for when it is gone by the close. */
  previousOwner: HTMLElement | null;
  pendingDetachedNode: HTMLElement | null;
  trapped: boolean;
  inactive: boolean;
};

const focusScopeEntries = new WeakMap<HTMLElement, ScopeEntry>();
const trappedScopes = new Map<ScopeEntry, number>();
let nextScopeOrder = 0;

function readFocusScopeChildRef(
  children: unknown
): Ref<HTMLElement> | undefined {
  if (typeof children !== 'object' || children === null) return undefined;
  return (children as { props?: { ref?: Ref<HTMLElement> } }).props?.ref;
}

function isTopTrappedScope(scope: ScopeEntry): boolean {
  if (!scope.trapped || !scope.node) return false;
  for (const [other, order] of trappedScopes) {
    if (
      other === scope ||
      !other.node ||
      other.node.ownerDocument !== scope.node.ownerDocument
    )
      continue;
    if (scope.node.contains(other.node)) return false;
    if (
      !other.node.contains(scope.node) &&
      order > (trappedScopes.get(scope) ?? 0)
    )
      return false;
  }
  return true;
}

/** Follows focus into shadow roots, where the document only reports the host. */
function getDeepActiveElement(ownerDocument: Document): HTMLElement | null {
  let active = ownerDocument.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return isHTMLElement(active) ? active : null;
}

function rememberPreviousFocus(scope: ScopeEntry, node: HTMLElement): void {
  const active = getDeepActiveElement(node.ownerDocument);
  scope.previousFocused = active;
  // Read now: the menu item that opened a dialog is gone by the time it closes,
  // and so is the record of which trigger its menu came from.
  scope.previousOwner = active ? readFocusOwner(active) : null;
}

function composedContains(node: Node, target: Node): boolean {
  let current: Node | null = target;
  while (current) {
    if (node.contains(current)) return true;
    current = (current.getRootNode() as Partial<ShadowRoot>).host ?? null;
  }
  return false;
}

/** Whether focus has moved somewhere the closing scope has no claim on. */
function hasFocusMovedAway(scope: ScopeEntry, node: HTMLElement): boolean {
  const ownerDocument = node.ownerDocument;
  const active = getDeepActiveElement(ownerDocument);
  return (
    active !== null &&
    active !== ownerDocument.body &&
    active !== ownerDocument.documentElement &&
    !composedContains(node, active) &&
    !isInsideDescendantScope(scope, active, node)
  );
}

/** The element that the nearest scope or branch around `target` came from. */
function readFocusOwner(target: HTMLElement): HTMLElement | null {
  for (let node: HTMLElement | null = target; node; node = node.parentElement) {
    const branchOwner = focusBranchOwners.get(node);
    if (branchOwner) return branchOwner();
    const scope = focusScopeEntries.get(node);
    if (scope) return scope.previousFocused;
  }
  return null;
}

function isInsideDescendantScope(
  scope: ScopeEntry,
  target: HTMLElement,
  node = scope.node
): boolean {
  const visited = new Set<HTMLElement>();
  let owner = readFocusOwner(target);

  while (owner && !visited.has(owner)) {
    visited.add(owner);
    if (node?.contains(owner)) return true;
    owner = readFocusOwner(owner);
  }

  return false;
}

/**
 * A menu item that opens a dialog leaves with its menu before the dialog can
 * record where focus came from. The closing menu passes its trigger on.
 */
function handOverFocusOrigin(closing: ScopeEntry, origin: HTMLElement): void {
  for (
    let node = getDeepActiveElement(origin.ownerDocument);
    node;
    node = node.parentElement
  ) {
    const scope = focusScopeEntries.get(node);
    if (!scope) continue;
    const previous = scope.previousFocused;
    if (
      scope !== closing &&
      (!previous?.isConnected || previous === previous.ownerDocument.body)
    ) {
      scope.previousOwner = origin;
    }
    return;
  }
}

/**
 * Renders a part of `focus-scope`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function FocusScope(props: FocusScopeProps): JSX.Element;
export function FocusScope(props: FocusScopeAsChildProps): JSX.Element;
export function FocusScope(props: FocusScopeProps | FocusScopeAsChildProps) {
  const {
    asChild,
    children,
    trapped = false,
    loop = false,
    autoFocus = true,
    restoreFocus = true,
    restoreFocusTarget,
    id,
    ref,
    tabIndex,
    ...rest
  } = props;

  const scopeId = resolveCompoundId('focus-scope', id, children);
  const scopeEntry = state<ScopeEntry>({
    node: null,
    previousFocused: null,
    previousOwner: null,
    pendingDetachedNode: null,
    trapped: false,
    inactive: true,
  })();
  const childRef = asChild ? readFocusScopeChildRef(children) : undefined;

  const restore = (node: HTMLElement | null) => {
    if (!restoreFocus) return;
    const explicitTarget =
      typeof restoreFocusTarget === 'function'
        ? restoreFocusTarget()
        : restoreFocusTarget;
    let target = explicitTarget ?? scopeEntry.previousFocused;
    if (!target?.isConnected || target === target.ownerDocument.body) {
      target = scopeEntry.previousOwner;
    }
    if (node && hasFocusMovedAway(scopeEntry, node)) {
      if (target?.isConnected) handOverFocusOrigin(scopeEntry, target);
      return;
    }
    if (
      target?.isConnected &&
      !target.hasAttribute('disabled') &&
      getDeepActiveElement(target.ownerDocument) !== target
    )
      target.focus();
  };

  const setNode = (node: HTMLElement | null) => {
    if (node) {
      if (
        asChild &&
        tabIndex === undefined &&
        !node.hasAttribute('tabindex') &&
        !isFocusable(node)
      ) {
        node.tabIndex = -1;
      }
      const inactive = 'inert' in rest && Boolean(rest.inert);
      const closing = !scopeEntry.inactive && inactive;
      const reopening = scopeEntry.inactive && !inactive;
      scopeEntry.inactive = inactive;
      const becameTrapped = trapped && !scopeEntry.trapped;
      scopeEntry.trapped = trapped;
      if (trapped && !trappedScopes.has(scopeEntry))
        trappedScopes.set(scopeEntry, ++nextScopeOrder);
      if (!trapped) trappedScopes.delete(scopeEntry);
      if (becameTrapped) rememberPreviousFocus(scopeEntry, node);
      const pendingDetachedNode = scopeEntry.pendingDetachedNode;
      scopeEntry.pendingDetachedNode = null;
      scopeEntry.node = node;
      focusScopeEntries.set(node, scopeEntry);

      // An inert retained scope relinquishes focus before visual removal.
      if (closing) restore(node);
      if (inactive) return;
      if (pendingDetachedNode && !reopening) {
        if (
          trapped &&
          pendingDetachedNode !== node &&
          !node.contains(node.ownerDocument.activeElement)
        ) {
          focusScopeContent(node);
        }
        return;
      }

      rememberPreviousFocus(scopeEntry, node);

      if (autoFocus) {
        const focus = () => {
          if (
            scopeEntry.node !== node ||
            scopeEntry.inactive ||
            node.contains(node.ownerDocument.activeElement)
          )
            return;
          focusScopeContent(node);
        };
        // On reactivation the retained child's hidden and inert attributes
        // can still be pending when the outer ref is attached.
        if (pendingDetachedNode) queueMicrotask(focus);
        else focus();
      }
      return;
    }

    const detachedNode = scopeEntry.node;
    if (detachedNode && focusScopeEntries.get(detachedNode) === scopeEntry) {
      focusScopeEntries.delete(detachedNode);
    }
    scopeEntry.node = null;
    scopeEntry.pendingDetachedNode = detachedNode;
    queueMicrotask(() => {
      if (scopeEntry.pendingDetachedNode !== detachedNode) {
        return;
      }

      scopeEntry.pendingDetachedNode = null;
      trappedScopes.delete(scopeEntry);
      if (trappedScopes.size === 0) nextScopeOrder = 0;
      if (!scopeEntry.inactive) restore(detachedNode);
    });
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.key !== 'Tab') {
      return;
    }

    markKeyboardModality();

    if (trapped && !isTopTrappedScope(scopeEntry)) return;
    if (!loop && !trapped) {
      return;
    }

    const node = scopeEntry.node;

    if (!node) {
      return;
    }

    const focusableElements = getTabbableElements(node);

    if (focusableElements.length === 0) {
      if (trapped) {
        event.preventDefault();
        focusScopeContent(node);
      }
      return;
    }

    const first = focusableElements[0];
    const last = focusableElements[focusableElements.length - 1];
    const active = getDeepActiveElement(node.ownerDocument);

    if (event.shiftKey) {
      if (active === first || (trapped && active && !node.contains(active))) {
        event.preventDefault();
        if (loop || trapped) {
          (loop ? last : first).focus();
        }
      }
      return;
    }

    if (active === last || (trapped && active && !node.contains(active))) {
      event.preventDefault();
      if (loop || trapped) {
        (loop ? first : last).focus();
      }
    }
  };

  const handleFocusOut = (event: FocusEvent) => {
    if (!trapped || !isTopTrappedScope(scopeEntry)) {
      return;
    }

    const node = scopeEntry.node;

    if (!node) {
      return;
    }

    const relatedTarget = isHTMLElement(event.relatedTarget)
      ? event.relatedTarget
      : null;

    if (!relatedTarget) {
      queueMicrotask(() => {
        if (scopeEntry.node !== node || !isTopTrappedScope(scopeEntry)) {
          return;
        }
        const active = getDeepActiveElement(node.ownerDocument);
        if (
          active &&
          (node.contains(active) || isInsideDescendantScope(scopeEntry, active))
        ) {
          return;
        }
        focusScopeContent(node);
      });
      return;
    }

    if (node.contains(relatedTarget)) {
      return;
    }

    if (isInsideDescendantScope(scopeEntry, relatedTarget)) {
      return;
    }

    focusScopeContent(node);
  };

  const refHandler =
    ref || childRef
      ? composeRefs(ref as Ref<HTMLElement> | undefined, childRef, setNode)
      : setNode;

  const finalProps = mergeComponentProps(rest, {
    id: scopeId,
    ref: refHandler,
    tabIndex: asChild ? tabIndex : (tabIndex ?? -1),
    'data-focus-scope': 'true',
    onKeyDown: handleKeyDown,
    onFocusOut: handleFocusOut,
  });

  if (asChild) {
    return <Slot asChild {...finalProps} children={children as JSX.Element} />;
  }

  return <div {...finalProps}>{children}</div>;
}
