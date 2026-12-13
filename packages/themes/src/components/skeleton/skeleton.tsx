import type { JSX } from "@askrjs/askr/jsx-runtime";
import { Slot } from "@askrjs/askr/foundations";
import { mergeLayoutStyles } from "../_internal/block-layout";
import { classes } from "../_internal/classes";
import { mergeProps } from "../_internal/merge-props";
import { intrinsicElement } from "../_internal/jsx";
import { generatedStyleBinding } from "../_internal/style";
import { slotClass, slotRef } from "../_internal/slot";
import type { SkeletonAsChildProps, SkeletonProps } from "./skeleton.types";

function resolveSkeletonDimension(value: string | number | undefined): string | undefined {
  if (typeof value === "number") return `${value}px`;
  return value;
}

/** Loading placeholder block with configurable `width`/`height`, hidden from assistive tech via `aria-hidden`, rendered as a `<div>` or merged onto a child via `asChild`. */
export function Skeleton(props: SkeletonProps): JSX.Element;
export function Skeleton(props: SkeletonAsChildProps): JSX.Element;
export function Skeleton(props: SkeletonProps | SkeletonAsChildProps) {
  const {
    asChild,
    children,
    class: classProp,
    className,
    height,
    ref,
    style,
    width,
    ...rest
  } = props as (SkeletonProps | SkeletonAsChildProps) & {
    class?: unknown;
    className?: unknown;
    style?: unknown;
  };
  const dimensions: Record<string, string | number> = {};
  const blockSize = resolveSkeletonDimension(height);
  const inlineSize = resolveSkeletonDimension(width);
  if (blockSize !== undefined) dimensions.blockSize = blockSize;
  if (inlineSize !== undefined) dimensions.inlineSize = inlineSize;
  const layout = generatedStyleBinding(
    mergeLayoutStyles(dimensions, style),
    asChild ? slotRef(children, ref) : ref,
  );
  const finalProps = mergeProps(rest, {
    ref: layout.ref,
    class: classes(classProp, className, layout.className),
    "data-slot": "skeleton",
    "data-skeleton": "true",
    "aria-hidden": "true",
  });

  if (asChild) {
    return (
      <Slot
        asChild
        {...finalProps}
        class={slotClass(children, finalProps.class)}
        children={children}
      />
    );
  }

  return intrinsicElement("div", finalProps, children);
}
