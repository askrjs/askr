export function reduced(node: HTMLElement) {
  return node.ownerDocument.defaultView?.matchMedia?.(
    '(prefers-reduced-motion: reduce)'
  );
}

export function milliseconds(value: string) {
  return (parseFloat(value) || 0) * (value.trim().endsWith('ms') ? 1 : 1000);
}

export function motionStyle(node: HTMLElement) {
  if (!node.isConnected || !node.getAnimations || reduced(node)?.matches)
    return;
  const style = node.ownerDocument.defaultView?.getComputedStyle(node);
  if (style?.getPropertyValue('--ak-motion-presence').trim() === '1')
    return style;
}
