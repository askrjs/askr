import type { Ref } from '@askrjs/askr/foundations/utilities';
import type { BoxProps, BoxAsChildProps } from '../_internal/types';
import { Slot } from '@askrjs/askr/foundations/structures';
import { resolveAsChildRef } from '../_internal/slot-ref';
import { motionSurface } from './lifecycle';

export type MotionPresenceProps = (
  | BoxProps<'div', HTMLDivElement>
  | BoxAsChildProps
) & {
  present: boolean | (() => boolean);
  forceMount?: boolean;
};

export function MotionPresence(props: MotionPresenceProps) {
  const { present, forceMount, asChild, children, ref, ...rest } = props;
  const open = typeof present === 'function' ? present() : present;
  const motion = motionSurface(open, forceMount);
  if (!motion.mounted) return null;
  const attrs = {
    ...rest,
    ref: asChild
      ? resolveAsChildRef(children, ref as Ref<Element> | undefined)
      : ref,
    'data-state': open ? 'open' : 'closed',
  };
  motion.bind(attrs);
  return asChild ? (
    <Slot asChild {...attrs} children={children} />
  ) : (
    <div {...attrs} ref={attrs.ref as Ref<HTMLDivElement>}>
      {children}
    </div>
  );
}
