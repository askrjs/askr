/** DOM snapshots and reversible writes use the owning Pass journal. */
import { attributeNamespace } from '../../common/attr-names';
import { getRenderedAttributeName } from './element-attributes';
import { captureDomPropertyUndo, hasDomPropertyWrite } from './dom-properties';
import {
  applyScalarPropValue,
  isDangerousInnerHTMLPayload,
} from './prop-values';
import { CommitMutationError, type Pass } from './pass';
import { isRangeConstraint } from './prop-policy';
import { replaceChildrenOf } from './replace-children';
import { hostContent, type HostNode } from './tree';

function snapshot<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new CommitMutationError(error);
  }
}

/** Record the live attribute before applying a reversible scalar write. */
export function writeSimpleAttribute(
  pass: Pass,
  node: HostNode,
  key: string,
  value: unknown,
  previous: unknown,
  beforeApply?: () => void
): void {
  const { el, tag } = node;
  const name = getRenderedAttributeName(el, key);
  pass.op(() => {
    recordRadioGroupPeerUndo(pass, node, key, value);
    recordAttributeUndo(pass, el, name);
    try {
      beforeApply?.();
      applyScalarPropValue(el, key, value, tag, previous);
    } catch (error) {
      throw new CommitMutationError(error);
    }
  });
}

/** Record a reflected class or style write for an abortable commit. */
export function writeReflectedProp(
  pass: Pass,
  node: HostNode,
  key: string,
  apply: () => void,
  beforeApply?: () => void
): void {
  const { el } = node;
  const name = getRenderedAttributeName(el, key);
  pass.op(() => {
    recordAttributeUndo(pass, el, name);
    try {
      beforeApply?.();
      apply();
    } catch (error) {
      throw new CommitMutationError(error);
    }
  });
}

export function recordAttributeUndo(
  pass: Pass,
  el: Element,
  name: string
): void {
  const namespace = attributeNamespace(el.namespaceURI, name);
  const colon = name.indexOf(':');
  const localName = colon === -1 ? name : name.slice(colon + 1);
  const before = snapshot(() =>
    namespace ? el.getAttributeNS(namespace, localName) : el.getAttribute(name)
  );
  // Undo the constraint before restoring any value the browser clamped.
  if (isRangeConstraint(el, name)) {
    const value = snapshot(() => el.value);
    pass.onReversibleCommit(() => {
      el.value = value;
    });
  }
  pass.onReversibleCommit(() => {
    if (before === null) {
      if (namespace) el.removeAttributeNS(namespace, localName);
      else el.removeAttribute(name);
    } else if (namespace) {
      el.setAttributeNS(namespace, name, before);
    } else {
      el.setAttribute(name, before);
    }
  });
}

/** Restore exact child identities without needlessly disconnecting unchanged nodes. */
export function restoreElementChildren(
  el: Element,
  children: readonly Node[]
): void {
  if (el.childNodes.length === children.length) {
    let unchanged = true;
    for (let index = 0; index < children.length; index += 1) {
      if (el.childNodes[index] !== children[index]) {
        unchanged = false;
        break;
      }
    }
    if (unchanged) return;
  }
  replaceChildrenOf(el, children);
}

/** Make property-backed scalar writes part of the pass rollback journal. */
function writePropertyScalar(
  pass: Pass,
  node: HostNode,
  key: string,
  value: unknown,
  apply: () => void
): void {
  pass.op(() => {
    try {
      recordRadioGroupPeerUndo(pass, node, key, value);
      const undo = captureDomPropertyUndo(node.el, key, value, node.tag);
      if (undo) pass.onReversibleCommit(undo);
      apply();
    } catch (error) {
      throw new CommitMutationError(error);
    }
  });
}

export function queueScalarProp(
  pass: Pass,
  node: HostNode,
  key: string,
  value: unknown,
  apply: () => void
): void {
  if (key === 'dangerouslySetInnerHTML') {
    if (!isDangerousInnerHTMLPayload(value)) {
      pass.op(apply);
      return;
    }
    pass.op(() => {
      const content = hostContent(node);
      const children = Array.from(content.childNodes);
      pass.onReversibleCommit(() => restoreElementChildren(content, children));
      try {
        apply();
      } catch (error) {
        if (error instanceof CommitMutationError) throw error;
        throw new CommitMutationError(error);
      }
    });
    return;
  }
  if (hasDomPropertyWrite(node.el, key, value, node.tag)) {
    writePropertyScalar(pass, node, key, value, apply);
  } else {
    pass.op(() => {
      recordRadioGroupPeerUndo(pass, node, key, value);
      recordAttributeUndo(
        pass,
        node.el,
        getRenderedAttributeName(node.el, key)
      );
      try {
        apply();
      } catch (error) {
        if (error instanceof CommitMutationError) throw error;
        throw new CommitMutationError(error);
      }
    });
  }
}

/** Restore both the reflected attribute and the live form value on abort. */
export function writeInputValue(
  pass: Pass,
  node: HostNode,
  value: unknown,
  previous: unknown
): void {
  const { el, tag } = node;
  pass.op(() => {
    recordInputValueUndo(pass, node);
    try {
      applyScalarPropValue(el, 'value', value, tag, previous);
    } catch (error) {
      throw new CommitMutationError(error);
    }
  });
}

/** Restore a checkbox or option's live state and reflected attribute. */
export function writeBooleanControl(
  pass: Pass,
  node: HostNode,
  key: 'checked' | 'selected',
  value: unknown,
  previous: unknown
): void {
  const { el, tag } = node;
  pass.op(() => {
    if (!recordBooleanControlUndo(pass, node, key, value)) return;
    try {
      applyScalarPropValue(el, key, value, tag, previous);
    } catch (error) {
      throw new CommitMutationError(error);
    }
  });
}

export function recordInputValueUndo(pass: Pass, node: HostNode): void {
  const control = node.el as HTMLInputElement | HTMLTextAreaElement;
  const [beforeValue, beforeAttribute] = snapshot(
    () => [control.value, node.el.getAttribute('value')] as const
  );
  pass.onReversibleCommit(() => {
    // The attribute last: on a checkbox or radio, assigning the value writes it.
    control.value = beforeValue;
    if (beforeAttribute === null) node.el.removeAttribute('value');
    else node.el.setAttribute('value', beforeAttribute);
  });
}

export function recordBooleanControlUndo(
  pass: Pass,
  node: HostNode,
  key: 'checked' | 'selected',
  value: unknown
): boolean {
  const control = node.el as HTMLInputElement & HTMLOptionElement;
  // Check at commit time. A user or another radio may have changed the live
  // property even if this render supplied the same value as the last one.
  const [beforeValue, beforeAttribute] = snapshot(
    () => [control[key], node.el.getAttribute(key)] as const
  );
  const next = Boolean(value);
  if (beforeValue === next && (beforeAttribute !== null) === next) return false;
  const radioPeers =
    key === 'checked' ? snapshot(() => captureRadioPeerState(control)) : [];
  pass.onReversibleCommit(() => {
    if (beforeAttribute === null) node.el.removeAttribute(key);
    else node.el.setAttribute(key, beforeAttribute);
    control[key] = beforeValue;
    for (const [peer, checked] of radioPeers) peer.checked = checked;
  });
  return true;
}

/** Checking one radio mutates every same-group peer, including uncontrolled inputs. */
function captureRadioPeerState(
  control: HTMLInputElement,
  name = control.name,
  includeNonRadio = false
): Array<readonly [HTMLInputElement, boolean]> {
  if ((!includeNonRadio && control.type !== 'radio') || !name) return [];
  const candidates = control.form
    ? control.form.elements
    : (control.getRootNode() as ParentNode).querySelectorAll?.('input');
  if (!candidates) return [];
  const peers: Array<readonly [HTMLInputElement, boolean]> = [];
  for (let index = 0; index < candidates.length; index++) {
    const peer = candidates[index] as HTMLInputElement;
    if (
      peer !== control &&
      peer.type === 'radio' &&
      peer.name === name &&
      peer.form === control.form
    ) {
      peers.push([peer, peer.checked]);
    }
  }
  return peers;
}

function recordRadioGroupPeerUndo(
  pass: Pass,
  node: HostNode,
  key: string,
  value: unknown
): void {
  const isName = key === 'name' || key === 'prop:name';
  const isType = key === 'type' || key === 'prop:type';
  if (node.tag !== 'input' || (!isName && !isType) || typeof value !== 'string')
    return;
  const control = node.el as HTMLInputElement;
  const peers = snapshot(() => {
    if (
      !control.checked ||
      (!(isName && control.type === 'radio') &&
        !(isType && value.toLowerCase() === 'radio'))
    )
      return [];
    return captureRadioPeerState(
      control,
      isName ? value : control.name,
      isType
    );
  });
  pass.onReversibleCommit(() => {
    for (const [peer, checked] of peers) peer.checked = checked;
  });
}
