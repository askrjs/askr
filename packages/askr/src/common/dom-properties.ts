/**
 * Which JSX props are written to DOM properties instead of attributes.
 *
 * Attributes are the default because SSR can serialize them and hydration can
 * compare them. Some element state only lives in a property, though: the
 * `muted` attribute is only the initial value of `media.muted`, `indeterminate`
 * has no attribute at all, and custom elements take objects and arrays as
 * properties. Both renderers classify props here so the DOM renderer writes
 * the property and SSR leaves out whatever it cannot serialize.
 *
 * - `prop:name` always assigns `el.name`, verbatim, and never renders.
 * - `attr:name` always renders the `name` attribute (see attr-names.ts).
 */

import { isCustomElementName } from './attr-names';

export const PROPERTY_PROP_PREFIX = 'prop:';
export const ATTRIBUTE_PROP_PREFIX = 'attr:';

/**
 * Known properties the attribute does not keep in sync, on the elements that
 * have them. Their value is coerced to a boolean and an absent prop resets
 * them to `false`. `muted` also keeps its attribute, which SSR renders and
 * which sets the initial state on parse; `indeterminate` has no attribute and
 * never renders.
 */
function isKnownPropertyOf(tagName: string, key: string): boolean {
  if (key === 'muted') {
    const tag = tagName.toLowerCase();
    return tag === 'video' || tag === 'audio';
  }
  return key === 'indeterminate' && tagName.toLowerCase() === 'input';
}

export function isKnownBooleanProperty(key: string): boolean {
  return key === 'muted' || key === 'indeterminate';
}

/**
 * Names that are both a global HTML attribute and a property of every element.
 * The property reads a value its own way (`translate = false` writes
 * `translate="no"`), which the server, writing the attribute, does not.
 */
const GLOBAL_ATTRIBUTE_PROPERTIES = new Set(
  'accessKey autocapitalize autocorrect autofocus contentEditable dir draggable enterKeyHint hidden id inert inputMode lang nonce popover role slot spellcheck tabIndex title translate writingSuggestions'.split(
    ' '
  )
);

/** Whether `key` is such a property that `el`'s own class does not define. */
function isInheritedGlobalAttribute(el: Element, key: string): boolean {
  if (!GLOBAL_ATTRIBUTE_PROPERTIES.has(key)) return false;
  const platform = (el.ownerDocument.defaultView ?? globalThis).HTMLElement
    ?.prototype;
  for (let at = el; at && at !== platform; at = Object.getPrototypeOf(at)) {
    if (Object.prototype.hasOwnProperty.call(at, key)) return false;
  }
  return true;
}

/**
 * The DOM property a prop is written to, or `null` when it is an attribute.
 *
 * Custom elements (a tag name containing `-`) receive object and array values
 * as properties. With the element in hand (`el`, at write time), any
 * non-string value (a boolean, number or function too) is assigned as a
 * property when the element has one by that name (`key in el`), so an upgraded
 * element gets typed values; strings stay attributes, and so does anything
 * the element has no property for, and a global attribute such as `draggable`
 * that the element's class does not define itself.
 */
export function getDomPropertyName(
  tagName: string,
  key: string,
  value: unknown,
  el?: Element
): string | null {
  if (key.startsWith(PROPERTY_PROP_PREFIX)) {
    return key.slice(PROPERTY_PROP_PREFIX.length);
  }

  if (isKnownPropertyOf(tagName, key)) {
    return key;
  }

  if (
    value !== null &&
    value !== undefined &&
    key !== 'style' &&
    key !== 'dangerouslySetInnerHTML' &&
    isCustomElementName(tagName)
  ) {
    if (typeof value === 'object') return key;
    if (
      typeof value !== 'string' &&
      el &&
      key in el &&
      !isInheritedGlobalAttribute(el, key)
    ) {
      return key;
    }
  }

  return null;
}

/** Whether a property-routed prop also renders its attribute (`muted`). */
export function propertyReflectsAttribute(key: string): boolean {
  return key === 'muted';
}

/**
 * Whether SSR leaves a prop out entirely because it is written only as a
 * property on the client.
 */
export function isPropertyOnlyProp(
  tagName: string,
  key: string,
  value: unknown
): boolean {
  return (
    getDomPropertyName(tagName, key, value) !== null &&
    !propertyReflectsAttribute(key)
  );
}

/** The value a property prop assigns: `muted`/`indeterminate` are booleans. */
export function domPropertyValue(key: string, value: unknown): unknown {
  return key === 'muted' || key === 'indeterminate' ? Boolean(value) : value;
}

/**
 * For the static-props fast paths: whether a property prop already holds the
 * value, or `null` when the prop is an attribute and must be compared there.
 */
export function matchesDomPropertyProp(
  el: Element,
  key: string,
  value: unknown,
  tagName: string
): boolean | null {
  const name = getDomPropertyName(tagName, key, value, el);
  if (name === null) return null;
  return Object.is(
    (el as Element & Record<string, unknown>)[name],
    domPropertyValue(key, value)
  );
}
