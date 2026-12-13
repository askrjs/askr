import { composeRefs, type Ref } from "@askrjs/askr/foundations/utilities";
import { classes } from "./classes";
import { hasJsxIntrinsicType, isJsxElement } from "./jsx";

// The renderer treats a new callback as a ref change. Reuse the same callback
// while both owners are unchanged, including on generated-style updates.
const refPairs = new WeakMap<object, WeakMap<object, Ref<unknown>>>();

export function slotRef(child: unknown, outer: unknown): Ref<unknown> {
  const inner = (isJsxElement(child) ? child.props.ref : undefined) as Ref<unknown>;
  const ref = outer as Ref<unknown>;
  if (!inner || inner === ref) return ref;
  if (!ref) return inner;
  let pairs = refPairs.get(ref);
  if (!pairs) refPairs.set(ref, (pairs = new WeakMap()));
  let composed = pairs.get(inner);
  if (!composed) {
    composed = composeRefs(ref, inner);
    pairs.set(inner, composed);
  }
  return composed;
}

export function slotClass(child: unknown, outer: unknown) {
  const props = isJsxElement(child) ? child.props : undefined;
  return classes(props?.class, props?.className, outer);
}

/** Slot shallowly overlays child props, including explicitly undefined values. */
export function slotProps(child: unknown, props: Record<string, unknown>) {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) result[key] = value;
  }
  if (result.ref != null) result.ref = slotRef(child, result.ref);
  if (result.class != null) result.class = slotClass(child, result.class);
  return result;
}

function suppressActivation(event: Event) {
  event.preventDefault();
  event.stopPropagation();
}

function suppressActivationKey(event: KeyboardEvent) {
  if (event.key === "Enter" || event.key === " ") suppressActivation(event);
}

export function buttonSlotProps(child: unknown, props: Record<string, unknown>, type: unknown) {
  const result = slotProps(child, props);
  if (hasJsxIntrinsicType(child, "button")) {
    if (child.props.type == null) result.type = type;
    return result;
  }

  // An anchor does not honor a native button's disabled attribute.
  const disabled = typeof props.disabled === "function" ? props.disabled() : props.disabled;
  if (disabled) {
    Object.assign(result, {
      "aria-disabled": "true",
      tabIndex: -1,
      onPress: suppressActivation,
      onClick: suppressActivation,
      onAuxClick: suppressActivation,
      onKeyDown: suppressActivationKey,
      onKeyUp: suppressActivationKey,
    });
  }
  return result;
}
