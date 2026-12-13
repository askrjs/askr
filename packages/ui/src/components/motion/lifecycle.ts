import { getSignal, state } from '@askrjs/askr';
import { watch } from '@askrjs/askr/resources';
import { composeRefs, type Ref } from '@askrjs/askr/foundations/utilities';
import { cancelMove } from './layout';
import { readMotion } from './scope';
import { milliseconds, motionStyle, reduced } from './timing';

type Surface = {
  node: HTMLElement | null;
  active: boolean;
  stop?: (dispose: boolean) => void;
  height?: Animation;
  ref?: Ref<HTMLElement>;
  composed?: Ref<HTMLElement>;
};

function transition(surface: Surface, open: boolean, finish: () => void) {
  const node = surface.node;
  const style = node && motionStyle(node);
  if (!node || !style) {
    surface.height?.cancel();
    surface.height = undefined;
    finish();
    return;
  }
  const owned = (
    style.getPropertyValue('--ak-motion-properties').trim() || 'opacity'
  ).split(/\s+/);
  const effects = node
    .getAnimations()
    .filter(
      (animation) =>
        'transitionProperty' in animation &&
        owned.includes(String(animation.transitionProperty)) &&
        (animation.effect as KeyframeEffect)?.target === node &&
        !(animation.effect as KeyframeEffect).pseudoElement &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime)
    );
  let resize: ResizeObserver | undefined;
  let mutation: MutationObserver | undefined;
  const duration = milliseconds(
    style.getPropertyValue(open ? '--ak-duration-normal' : '--ak-duration-fast')
  );
  if (
    style.getPropertyValue('--ak-motion-collapse').trim() === '1' &&
    node.animate &&
    duration
  ) {
    const from = surface.height || !open ? parseFloat(style.height) : 0;
    surface.height?.cancel();
    const to = open ? parseFloat(style.height) : 0;
    if (Number.isFinite(from + to) && from !== to) {
      surface.height = node.animate(
        [{ height: from + 'px' }, { height: to + 'px' }],
        {
          duration,
          easing:
            style
              .getPropertyValue(open ? '--ak-ease-enter' : '--ak-ease-exit')
              .trim() || 'ease',
          fill: 'both',
        }
      );
      effects.push(surface.height);
      const view = node.ownerDocument.defaultView;
      if (open && view?.ResizeObserver && view.MutationObserver) {
        const effect = surface.height.effect as KeyframeEffect;
        let target = to;
        // Temporarily release only our height effect to read natural sizing.
        // Changing keyframes keeps the same timeline and completion promise.
        const update = () => {
          if (surface.height?.effect !== effect) return;
          effect.setKeyframes([]);
          const height = parseFloat(style.height);
          if (Number.isFinite(height)) target = height;
          effect.setKeyframes([
            { height: from + 'px' },
            { height: target + 'px' },
          ]);
        };
        resize = new view.ResizeObserver(update);
        const observe = () => {
          resize?.disconnect();
          for (const child of node.children) resize?.observe(child);
        };
        observe();
        mutation = new view.MutationObserver(() => {
          observe();
          update();
        });
        mutation.observe(node, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
    }
  }
  if (!effects.length) {
    finish();
    return;
  }
  const media = reduced(node);
  const timeout = Math.max(
    ...effects.map((a) => Number(a.effect?.getComputedTiming().endTime))
  );
  const timer = setTimeout(complete, timeout + 64);
  function stop(dispose: boolean) {
    clearTimeout(timer);
    resize?.disconnect();
    mutation?.disconnect();
    media?.removeEventListener?.('change', complete);
    surface.stop = undefined;
    if (dispose) {
      for (const animation of effects) animation.cancel();
      surface.height = undefined;
    }
  }
  function complete() {
    if (surface.stop !== stop) return;
    stop(true);
    finish();
  }
  surface.stop = stop;
  media?.addEventListener?.('change', complete);
  void Promise.allSettled(effects.map((a) => a.finished)).then(complete);
}

/** Retention is opt-in. Read the old surface before committing the closed state. */
export function motionSurface(
  open: boolean,
  forceMount = false,
  onExit?: () => void
) {
  const motion = readMotion();
  const signal = getSignal();
  const surface = state<Surface>({ node: null, active: false })();
  const revision = state(0);
  const version = revision();
  const exiting =
    !open && surface.active && !!surface.node && !!motionStyle(surface.node);
  const mounted = open || forceMount || exiting;
  watch([() => open, () => motion], ([, preset], { previous }) => {
    if (previous && previous[0] === open && preset !== 'none') return;
    if (preset === 'none' && surface.node) cancelMove(surface.node);
    surface.stop?.(preset === 'none');
    surface.active = open || exiting;
    if (!surface.active) {
      surface.height?.cancel();
      surface.height = undefined;
      return;
    }
    transition(surface, open, () => {
      if (signal.aborted) return;
      if (open) {
        if (surface.node) surface.node.dataset.motionPhase = 'open';
      } else {
        surface.active = false;
        revision.set(version + 1);
        onExit?.();
      }
    });
  });
  watch(
    () => true,
    () => () => {
      surface.stop?.(true);
      surface.node = null;
    }
  );
  function bind(props: object) {
    const target = props as Record<string, unknown>;
    const ref = target.ref as Ref<HTMLElement> | undefined;
    if (!surface.composed || surface.ref !== ref) {
      surface.ref = ref;
      surface.composed = composeRefs(ref, (node: HTMLElement | null) => {
        surface.node = node;
      });
    }
    target.ref = surface.composed;
    if (motion) target['data-ak-motion'] = motion;
    target['data-motion-phase'] = open
      ? surface.active && !surface.stop
        ? 'open'
        : 'entering'
      : exiting
        ? 'exiting'
        : 'closed';
    if (exiting && target['data-side'] && surface.node?.dataset.side) {
      target['data-side'] = surface.node.dataset.side;
    }
    if (!open) {
      target.inert = true;
      target['aria-hidden'] = 'true';
      if (!exiting) target.hidden = true;
    }
  }
  return { mounted, bind, exiting };
}
