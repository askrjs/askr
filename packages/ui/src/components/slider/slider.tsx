import type { JSX } from '@askrjs/askr/jsx-runtime';
import { nativeRef } from '../_internal/native-ref';
import { mergeComponentProps } from '../_internal/component-props';
import { Slot } from '@askrjs/askr/foundations/structures';
import {
  composeRefs,
  mergeProps,
  type Ref,
} from '@askrjs/askr/foundations/utilities';
import { controllableState } from '@askrjs/askr/foundations/state';
import { watch } from '@askrjs/askr/resources';
import { cspNonce, getSignal, state } from '@askrjs/askr';
import {
  dynamicAttributeSelector,
  removeDynamicStyleRuleWhenUnused,
  setCommittedDynamicStyleRule,
  setFallbackStyleRule,
} from '../_internal/dynamic-style';
import { setInlineStyle } from '../_internal/inline-style';
import { resolveCompoundId, resolvePartId } from '../_internal/id';
import {
  rangePercentage,
  snapRangeValue,
  valueFromPointer,
} from '../_internal/range';
import type {
  SliderProps,
  SliderRangeAsChildProps,
  SliderRangeProps,
  SliderThumbAsChildProps,
  SliderThumbProps,
  SliderTrackAsChildProps,
  SliderTrackProps,
} from './slider.types';
import {
  SliderRootContext,
  readSliderRootContext,
  resolveSliderSlotRef,
  type SliderRootContextValue,
} from './slider.shared';
import { resolveTextDirection } from '../_internal/direction';
import { formResetRef } from '../_internal/form-reset';

type SliderEntry = {
  track: HTMLElement | null;
  thumb: HTMLElement | null;
  dragMove: ((event: PointerEvent) => void) | null;
  dragEnd: ((event: PointerEvent) => void) | null;
  dragWindow: Window | null;
  pointerCaptureNode: HTMLElement | null;
  pointerId: number | null;
  cleanupSignal: AbortSignal | null;
};

// A press moves focus as a native control would: without the keyboard ring.
const POINTER_FOCUS: FocusOptions & { focusVisible?: boolean } = {
  preventScroll: true,
  focusVisible: false,
};

const sliderEntries = new WeakMap<object, SliderEntry>();
const sliderContexts = new WeakMap<object, SliderRootContextValue>();

function getSliderEntry(identity: object) {
  const existing = sliderEntries.get(identity);

  if (existing) {
    return existing;
  }

  const created: SliderEntry = {
    track: null,
    thumb: null,
    dragMove: null,
    dragEnd: null,
    dragWindow: null,
    pointerCaptureNode: null,
    pointerId: null,
    cleanupSignal: null,
  };
  sliderEntries.set(identity, created);
  return created;
}

function getSliderRootContext(
  identity: object,
  sliderId: string
): SliderRootContextValue {
  const existing = sliderContexts.get(identity);

  if (existing) {
    return existing;
  }

  const created: SliderRootContextValue = {
    sliderId,
    identity,
    value: 0,
    setValue: () => {},
    min: 0,
    max: 0,
    step: 1,
    orientation: 'horizontal',
    disabled: false,
    trackId: resolvePartId(sliderId, 'track'),
    thumbId: resolvePartId(sliderId, 'thumb'),
  };
  sliderContexts.set(identity, created);
  return created;
}

function normalizeSliderConfig(props: SliderProps) {
  const min = typeof props.min === 'number' ? props.min : 0;
  const max = typeof props.max === 'number' ? props.max : 100;
  const step =
    typeof props.step === 'number' && props.step > 0 ? props.step : 1;

  return {
    min,
    max: max > min ? max : min + step,
    step,
  };
}

function updateSliderValueFromPointer(
  event: PointerEvent,
  root: SliderRootContextValue
) {
  const entry = getSliderEntry(root.identity);

  if (root.disabled || !entry.track) {
    return;
  }

  const nextValue = snapRangeValue(
    valueFromPointer(
      event,
      entry.track.getBoundingClientRect(),
      root.min,
      root.max,
      root.orientation,
      entry.track.ownerDocument.defaultView?.getComputedStyle(entry.track)
        .direction === 'rtl'
        ? 'rtl'
        : 'ltr'
    ),
    root.min,
    root.max,
    root.step
  );

  root.setValue(nextValue);
  entry.thumb?.focus?.(POINTER_FOCUS);
}

function beginSliderDrag(
  identity: object,
  sliderId: string,
  event: PointerEvent
): boolean {
  const entry = getSliderEntry(identity);

  if (event.button !== 0 || entry.dragMove || entry.dragEnd) {
    return false;
  }
  // A ring shown for a key goes with the next press.
  entry.thumb?.removeAttribute('data-focus-visible');

  const ownerWindow = entry.track?.ownerDocument.defaultView ?? window;
  const pointerId = event.pointerId;
  const captureNode = event.currentTarget as HTMLElement | null;
  entry.dragWindow = ownerWindow;
  entry.pointerId = pointerId;
  if (captureNode && typeof captureNode.setPointerCapture === 'function') {
    try {
      captureNode.setPointerCapture(pointerId);
      entry.pointerCaptureNode = captureNode;
    } catch {
      // Pointer capture is a best-effort enhancement; owner-window listeners
      // still handle movement while the pointer remains in this document.
    }
  }
  entry.dragMove = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== pointerId) return;
    updateSliderValueFromPointer(
      moveEvent,
      getSliderRootContext(identity, sliderId)
    );
  };
  entry.dragEnd = (endEvent: PointerEvent) => {
    if (endEvent.pointerId === pointerId) {
      // Safari does not focus a pressed button.
      if (endEvent.type === 'pointerup') entry.thumb?.focus?.(POINTER_FOCUS);
      endSliderDrag(identity);
    }
  };
  ownerWindow.addEventListener('pointermove', entry.dragMove);
  ownerWindow.addEventListener('pointerup', entry.dragEnd);
  ownerWindow.addEventListener('pointercancel', entry.dragEnd);
  return true;
}

function endSliderDrag(identity: object) {
  const entry = sliderEntries.get(identity);
  if (!entry?.dragWindow) {
    return;
  }
  const ownerWindow = entry.dragWindow;
  if (entry.dragMove) {
    ownerWindow.removeEventListener('pointermove', entry.dragMove);
  }
  if (entry.dragEnd) {
    ownerWindow.removeEventListener('pointerup', entry.dragEnd);
    ownerWindow.removeEventListener('pointercancel', entry.dragEnd);
  }
  if (entry.pointerCaptureNode && entry.pointerId !== null) {
    try {
      if (entry.pointerCaptureNode.hasPointerCapture(entry.pointerId)) {
        entry.pointerCaptureNode.releasePointerCapture(entry.pointerId);
      }
    } catch {
      // The pointer may already have been released by the browser.
    }
  }
  entry.dragMove = null;
  entry.dragEnd = null;
  entry.dragWindow = null;
  entry.pointerCaptureNode = null;
  entry.pointerId = null;
}

function registerSliderCleanup(identity: object) {
  const entry = getSliderEntry(identity);
  const signal = getSignal();
  if (entry.cleanupSignal === signal) {
    return;
  }
  entry.cleanupSignal = signal;
  signal.addEventListener(
    'abort',
    () => {
      endSliderDrag(identity);
      sliderEntries.delete(identity);
      sliderContexts.delete(identity);
    },
    { once: true }
  );
}

function resolveLiveSliderRoot(identity: object, sliderId: string) {
  return getSliderRootContext(identity, sliderId);
}

/**
 * Renders the `slider` part of `slider`.
 */
export function Slider(props: SliderProps) {
  const nonce = cspNonce();
  const {
    children,
    defaultValue,
    disabled = false,
    id,
    name,
    onValueChange,
    orientation = 'horizontal',
    ref,
    style: _style,
    value,
    ...rest
  } = props;
  const { max, min, step } = normalizeSliderConfig(props);
  const sliderId = resolveCompoundId('slider', id, children);
  const identity = state<object>({})();
  registerSliderCleanup(identity);
  const valueState = controllableState({
    value,
    defaultValue: snapRangeValue(defaultValue ?? min, min, max, step),
    onChange: onValueChange,
  });
  const normalizedValue = snapRangeValue(valueState(), min, max, step);
  const resetValue = snapRangeValue(defaultValue ?? min, min, max, step);
  const resetRef = formResetRef(() => {
    if (value === undefined && valueState() !== resetValue) {
      valueState.set(resetValue as never);
    }
  });
  const percentage = rangePercentage(normalizedValue, min, max);
  // A fresh value every render: the scope provider only re-renders the parts
  // when its value changes identity, so mutating one cached object in place
  // would leave SliderThumb's aria-valuenow and data-percentage stale. The
  // same object is recorded as the live root for drag and keyboard handlers.
  const rootContext: SliderRootContextValue = {
    sliderId,
    identity,
    value: normalizedValue,
    setValue: (nextValue: number) => {
      valueState.set(nextValue as never);
    },
    min,
    max,
    step,
    orientation,
    disabled,
    trackId: resolvePartId(sliderId, 'track'),
    thumbId: resolvePartId(sliderId, 'thumb'),
  };
  watch(
    () => rootContext,
    (committedRoot) => {
      sliderContexts.set(identity, committedRoot);
      if (committedRoot.disabled) {
        endSliderDrag(identity);
      }
    }
  );
  const sliderRuleKey = `slider:${sliderId}`;
  const sliderSelector = dynamicAttributeSelector(
    'data-askr-slider-id',
    sliderId
  );
  const styleDeclarations = {
    '--ak-slider-percentage': `${percentage}%`,
  };
  setCommittedDynamicStyleRule(
    sliderRuleKey,
    sliderSelector,
    styleDeclarations,
    nonce
  );
  const finalProps = mergeProps(rest, {
    ref: composeRefs(
      ref as
        | ((value: HTMLElement | null) => void)
        | { current: HTMLElement | null }
        | null
        | undefined,
      resetRef,
      (node: HTMLElement | null) => {
        if (node) setInlineStyle(node, styleDeclarations);
        if (!node) {
          removeDynamicStyleRuleWhenUnused(sliderRuleKey, sliderSelector);
        }
      }
    ),
    'data-slot': 'slider',
    'data-askr-slider-id': sliderId,
    'data-slider': 'true',
    'data-orientation': orientation,
    'data-disabled': disabled ? 'true' : undefined,
  });
  const scopeChildren = (
    <>
      {children}
      {name ? (
        <input
          type="hidden"
          name={name}
          value={String(normalizedValue)}
          disabled={disabled}
        />
      ) : null}
    </>
  ) as unknown as JSX.Element;

  return (
    <div {...finalProps}>
      <SliderRootContext value={rootContext}>{scopeChildren}</SliderRootContext>
    </div>
  );
}

/**
 * Renders the `slider-track` part of `slider`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function SliderTrack(props: SliderTrackProps): JSX.Element;
export function SliderTrack(props: SliderTrackAsChildProps): JSX.Element;
export function SliderTrack(props: SliderTrackProps | SliderTrackAsChildProps) {
  const { asChild, children, ref, ...rest } = props;
  const root = readSliderRootContext();
  const entry = getSliderEntry(root.identity);
  const percentage = rangePercentage(root.value, root.min, root.max);
  const finalProps = mergeComponentProps(rest, {
    ref: composeRefs(
      resolveSliderSlotRef(
        asChild,
        children,
        ref as Ref<Element> | undefined
      ) as Ref<HTMLElement> | undefined,
      (node: HTMLElement | null) => {
        entry.track = node;
      }
    ),
    id: root.trackId,
    'data-slot': 'slider-track',
    'data-slider-track': 'true',
    'data-orientation': root.orientation,
    'data-percentage': String(percentage),
    onPointerDown: (event: PointerEvent) => {
      if (event.defaultPrevented || root.disabled) {
        return;
      }

      const liveRoot = resolveLiveSliderRoot(root.identity, root.sliderId);

      if (liveRoot.disabled) {
        return;
      }

      if (beginSliderDrag(liveRoot.identity, liveRoot.sliderId, event)) {
        // The default mouse action would take focus off the thumb again.
        event.preventDefault();
        updateSliderValueFromPointer(event, liveRoot);
      }
    },
  });

  if (asChild) {
    return <Slot asChild {...finalProps} children={children} />;
  }

  // `finalProps.ref` already composes the caller's ref with the internal track
  // ref that pointer input reads. Do not override it with `nativeRef(props)`:
  // that is only the caller's ref, so the track would never be registered.
  return <div {...finalProps}>{children}</div>;
}

/**
 * Renders the `slider-range` part of `slider`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function SliderRange(props: SliderRangeProps): JSX.Element;
export function SliderRange(props: SliderRangeAsChildProps): JSX.Element;
export function SliderRange(props: SliderRangeProps | SliderRangeAsChildProps) {
  const { asChild, children, ref, ...rest } = props;
  const root = readSliderRootContext();
  const percentage = rangePercentage(root.value, root.min, root.max);
  const finalProps = mergeProps(rest, {
    ref: resolveSliderSlotRef(
      asChild,
      children,
      ref as Ref<Element> | undefined
    ),
    'data-slot': 'slider-range',
    'data-slider-range': 'true',
    'data-orientation': root.orientation,
    'data-percentage': String(percentage),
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

/**
 * Renders the `slider-thumb` part of `slider` with `role="slider"`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function SliderThumb(props: SliderThumbProps): JSX.Element;
export function SliderThumb(props: SliderThumbAsChildProps): JSX.Element;
export function SliderThumb(props: SliderThumbProps | SliderThumbAsChildProps) {
  const { asChild, children, ref, ...rest } = props;
  const nonce = cspNonce();
  const root = readSliderRootContext();
  const entry = getSliderEntry(root.identity);
  const percentage = rangePercentage(root.value, root.min, root.max);
  const thumbStateProps = {
    role: 'slider',
    tabIndex: root.disabled ? -1 : 0,
    'aria-valuemin': String(root.min),
    'aria-valuemax': String(root.max),
    'aria-valuenow': String(root.value),
    'aria-orientation': root.orientation,
    'aria-disabled': root.disabled ? 'true' : undefined,
    'data-slot': 'slider-thumb',
    'data-slider-thumb': 'true',
    'data-orientation': root.orientation,
    'data-percentage': String(percentage),
  };
  const finalProps = mergeComponentProps(rest, {
    ref: composeRefs(
      resolveSliderSlotRef(
        asChild,
        children,
        ref as Ref<Element> | undefined
      ) as Ref<HTMLElement> | undefined,
      (node: HTMLElement | null) => {
        entry.thumb = node;
      }
    ),
    id: root.thumbId,
    ...thumbStateProps,
    onPointerDown: (event: PointerEvent) => {
      if (event.defaultPrevented || root.disabled) {
        return;
      }

      // The default stays: the browser's own focus lets a later key show the
      // focus ring, which a script's focus does not in Chromium.
      beginSliderDrag(root.identity, root.sliderId, event);
    },
    // What preventing the press would also have stopped.
    onSelectStart: (event: Event) => event.preventDefault(),
    onDragStart: (event: Event) => event.preventDefault(),
    onBlur: (event: FocusEvent) => {
      (event.currentTarget as Element).removeAttribute('data-focus-visible');
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.defaultPrevented || root.disabled) {
        return;
      }

      const liveRoot = resolveLiveSliderRoot(root.identity, root.sliderId);

      if (liveRoot.disabled) {
        return;
      }

      const direction = resolveTextDirection(event);
      const increasesHorizontally =
        (event.key === 'ArrowRight' && direction === 'ltr') ||
        (event.key === 'ArrowLeft' && direction === 'rtl');
      const decreasesHorizontally =
        (event.key === 'ArrowLeft' && direction === 'ltr') ||
        (event.key === 'ArrowRight' && direction === 'rtl');
      const nextValue =
        increasesHorizontally || event.key === 'ArrowUp'
          ? liveRoot.value + liveRoot.step
          : decreasesHorizontally || event.key === 'ArrowDown'
            ? liveRoot.value - liveRoot.step
            : event.key === 'Home'
              ? liveRoot.min
              : event.key === 'End'
                ? liveRoot.max
                : event.key === 'PageUp'
                  ? liveRoot.value + liveRoot.step * 10
                  : event.key === 'PageDown'
                    ? liveRoot.value - liveRoot.step * 10
                    : null;

      if (nextValue === null) {
        return;
      }
      event.preventDefault();
      // A script's focus after a press keeps `:focus-visible` off for keys too.
      const thumb = event.currentTarget as HTMLElement;
      setFallbackStyleRule(
        thumb.getRootNode() as Document | ShadowRoot,
        ':where([data-slot="slider-thumb"][data-focus-visible])',
        { outline: '2px solid Highlight' },
        nonce
      );
      thumb.setAttribute('data-focus-visible', 'true');
      liveRoot.setValue(
        snapRangeValue(nextValue, liveRoot.min, liveRoot.max, liveRoot.step)
      );
    },
  });
  Object.assign(finalProps, thumbStateProps);

  if (asChild) {
    return <Slot asChild {...finalProps} children={children} />;
  }

  return <div {...finalProps}>{children}</div>;
}
