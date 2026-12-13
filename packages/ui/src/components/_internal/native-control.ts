import { hasJsxIntrinsicType, isJsxElement } from './jsx';

type NativeButtonType = 'button' | 'submit' | 'reset';

/** Marks native button fallbacks without imposing presentation on them. */
export function nativeButtonProps<T extends object>(props: T): T {
  return {
    ...props,
    'data-askr-native-control': 'true',
  } as T;
}

/**
 * Retains the native button default when an asChild host is a direct native
 * button. Opaque child components own their rendered host type.
 */
export function withDefaultNativeButtonType<Props extends object>(
  children: unknown,
  props: Props,
  type?: NativeButtonType
): Props & { type?: NativeButtonType } {
  if (
    !hasJsxIntrinsicType(children, 'button') ||
    children.props?.type != null
  ) {
    return props as Props & { type?: NativeButtonType };
  }

  return { ...props, type: type ?? 'button' };
}

function isEnabledAsBoolean(value: unknown): boolean {
  const resolved = typeof value === 'function' ? value() : value;
  return resolved === true || resolved === 'true';
}

/** Resolves the disabled state, inheriting it from an asChild host when omitted. */
export function resolveCompositeDisabled(
  children: unknown,
  disabled: unknown,
  asChild: boolean
): boolean {
  if (disabled !== undefined) {
    return isEnabledAsBoolean(disabled);
  }

  if (!asChild || !isJsxElement(children)) {
    return false;
  }

  return (
    isEnabledAsBoolean(children.props?.disabled) ||
    isEnabledAsBoolean(children.props?.['aria-disabled'])
  );
}
