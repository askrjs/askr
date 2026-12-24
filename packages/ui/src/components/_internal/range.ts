export function clampRangeValue(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

export function snapRangeValue(
  value: number,
  min: number,
  max: number,
  step: number
) {
  if (step <= 0) {
    return clampRangeValue(value, min, max);
  }

  const onGrid = (steps: number) => Number((steps * step + min).toFixed(10));
  let steps = Math.round((value - min) / step);
  // As a native range input does, end on the last step that `max` allows.
  if (onGrid(steps) > max) steps = Math.floor((max - min) / step);
  return clampRangeValue(onGrid(steps), min, max);
}

export function rangePercentage(value: number, min: number, max: number) {
  if (max <= min) {
    return 0;
  }

  return ((value - min) / (max - min)) * 100;
}

export function valueFromPointer(
  event: PointerEvent,
  rect: DOMRect,
  min: number,
  max: number,
  orientation: 'horizontal' | 'vertical',
  direction: 'ltr' | 'rtl' = 'ltr'
) {
  if (orientation === 'vertical') {
    const distance = rect.bottom - event.clientY;
    const ratio = rect.height <= 0 ? 0 : distance / rect.height;
    return min + ratio * (max - min);
  }

  const distance =
    direction === 'rtl'
      ? rect.right - event.clientX
      : event.clientX - rect.left;
  const ratio = rect.width <= 0 ? 0 : distance / rect.width;
  return min + ratio * (max - min);
}
