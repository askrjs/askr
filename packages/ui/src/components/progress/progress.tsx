import type { JSX } from '@askrjs/askr/jsx-runtime';
import { cspNonce, defineScope, readScope } from '@askrjs/askr';
import { Slot } from '@askrjs/askr/foundations/structures';
import {
  composeRefs,
  mergeProps,
  type Ref,
} from '@askrjs/askr/foundations/utilities';
import { nativeRef } from '../_internal/native-ref';
import {
  dynamicAttributeSelector,
  removeDynamicStyleRuleWhenUnused,
  setCommittedDynamicStyleRule,
} from '../_internal/dynamic-style';
import { setInlineStyle } from '../_internal/inline-style';
import { resolveCompoundId, resolvePartId } from '../_internal/id';
import {
  defaultProgressValueLabel,
  normalizeProgressMax,
  normalizeProgressValue,
  progressPercentage,
} from '../_internal/progress';
import type {
  ProgressIndicatorAsChildProps,
  ProgressIndicatorProps,
  ProgressProps,
} from './progress.types';

type ProgressRootContextValue = {
  progressId: string;
  value: number | null;
  max: number;
  valueLabel: string;
  percentage: number | null;
};

const ProgressRootContext = defineScope<ProgressRootContextValue | null>(null);

function readProgressIndicatorChildRef(
  children: unknown
): Ref<Element> | undefined {
  if (typeof children !== 'object' || children === null) return undefined;
  return (children as { props?: { ref?: Ref<Element> } }).props?.ref;
}

function omitProgressStateAriaProps<T extends object>(props: T): T {
  let result: T | undefined;
  for (const attribute of [
    'role',
    'aria-valuemin',
    'aria-valuemax',
    'aria-valuenow',
    'aria-valuetext',
  ]) {
    if (!Object.prototype.hasOwnProperty.call(props, attribute)) continue;
    result ??= { ...props };
    delete (result as Record<string, unknown>)[attribute];
  }
  return result ?? props;
}

function readProgressRootContext(): ProgressRootContextValue {
  const context = readScope(ProgressRootContext);

  if (!context) {
    throw new Error('ProgressIndicator must be used within <Progress>');
  }

  return context;
}

/**
 * Renders the `progress` part of `progress` with `role="progressbar"`.
 */
export function Progress(props: ProgressProps) {
  const nonce = cspNonce();
  const { children, getValueLabel, id, max, ref, value, ...rest } = props;
  const progressId = resolveCompoundId('progress', id, children);
  const normalizedMax = normalizeProgressMax(max);
  const normalizedValue = normalizeProgressValue(value, normalizedMax);
  const valueLabel =
    getValueLabel?.(normalizedValue, normalizedMax) ??
    defaultProgressValueLabel(normalizedValue, normalizedMax);
  const percentage = progressPercentage(normalizedValue, normalizedMax);
  const progressRuleKey = `progress:${progressId}`;
  const progressSelector = dynamicAttributeSelector('id', progressId);
  const progressPercentageValue =
    percentage === null ? '100%' : `${percentage}%`;
  const styleDeclarations = {
    '--ak-progress-percentage': progressPercentageValue,
  };
  setCommittedDynamicStyleRule(
    progressRuleKey,
    progressSelector,
    styleDeclarations,
    nonce
  );
  const finalProps = mergeProps(omitProgressStateAriaProps(rest), {
    ref: composeRefs(
      ref as
        | ((value: HTMLElement | null) => void)
        | { current: HTMLElement | null }
        | null
        | undefined,
      (node: HTMLElement | null) => {
        if (node) setInlineStyle(node, styleDeclarations);
        if (!node) {
          removeDynamicStyleRuleWhenUnused(progressRuleKey, progressSelector);
        }
      }
    ),
    id: progressId,
    role: 'progressbar',
    'aria-valuemin': '0',
    'aria-valuemax': String(normalizedMax),
    'aria-valuenow':
      normalizedValue === null ? undefined : String(normalizedValue),
    'aria-valuetext': valueLabel,
    'data-slot': 'progress',
    'data-progress': 'true',
    'data-state': normalizedValue === null ? 'indeterminate' : 'determinate',
  });
  const rootContext: ProgressRootContextValue = {
    progressId,
    value: normalizedValue,
    max: normalizedMax,
    valueLabel,
    percentage,
  };

  return (
    <ProgressRootContext value={rootContext}>
      <div {...(finalProps as Record<string, unknown>)}>{children}</div>
    </ProgressRootContext>
  );
}

/**
 * Renders the `progress-indicator` part of `progress`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function ProgressIndicator(props: ProgressIndicatorProps): JSX.Element;
export function ProgressIndicator(
  props: ProgressIndicatorAsChildProps
): JSX.Element;
export function ProgressIndicator(
  props: ProgressIndicatorProps | ProgressIndicatorAsChildProps
) {
  const { asChild, children, ref, ...rest } = props;
  const root = readProgressRootContext();
  const childRef = asChild
    ? readProgressIndicatorChildRef(children)
    : undefined;
  const finalProps = mergeProps(rest, {
    ref: asChild ? composeRefs(ref as Ref<Element> | undefined, childRef) : ref,
    id: resolvePartId(root.progressId, 'indicator'),
    'data-slot': 'progress-indicator',
    'data-progress-indicator': 'true',
    'data-state': root.value === null ? 'indeterminate' : 'determinate',
    'data-value': root.value === null ? undefined : String(root.value),
    'data-max': String(root.max),
    'data-percentage':
      root.percentage === null ? undefined : String(root.percentage),
  });

  if (asChild) {
    return <Slot asChild {...finalProps} children={children} />;
  }

  return (
    <div {...finalProps} ref={nativeRef<HTMLDivElement>(props)}>
      {children}
    </div>
  );
}
