import type { JSX } from '@askrjs/askr/jsx-runtime';
import { nativeRef } from '../_internal/native-ref';
import { state } from '@askrjs/askr';
import { Presence, Slot } from '@askrjs/askr/foundations/structures';
import { composeRefs, mergeProps } from '@askrjs/askr/foundations/utilities';
import type { Ref } from '@askrjs/askr/foundations/utilities';
import { task } from '@askrjs/askr/resources';
import { resolveCompoundId } from '../_internal/id';
import { resolveAsChildRef } from '../_internal/slot-ref';
import type {
  AvatarAsChildProps,
  AvatarFallbackAsChildProps,
  AvatarFallbackProps,
  AvatarImageProps,
  AvatarLoadingStatus,
  AvatarProps,
} from './avatar.types';
import { AvatarContext, readAvatarContext } from './avatar.shared';

type AvatarEntry = {
  /** `src` and `srcset` of the committed image; empty when it has neither. */
  source: string | null;
  status: AvatarLoadingStatus;
  /** The last status `onLoadingStatusChange` received for this source. */
  reported: AvatarLoadingStatus | null;
  image: HTMLImageElement | null;
  stopWatching: (() => void) | null;
  setStatus: (status: AvatarLoadingStatus) => void;
  onChange: ((status: AvatarLoadingStatus) => void) | undefined;
};

const avatarEntries = new WeakMap<object, AvatarEntry>();

function getAvatarEntry(identity: object) {
  const existing = avatarEntries.get(identity);

  if (existing) {
    return existing;
  }

  const created: AvatarEntry = {
    source: null,
    status: 'idle',
    reported: null,
    image: null,
    stopWatching: null,
    setStatus: () => {},
    onChange: undefined,
  };
  avatarEntries.set(identity, created);
  return created;
}

function AvatarView(props: {
  children?: unknown;
  asChild: boolean;
  finalProps: Record<string, unknown>;
}) {
  return props.asChild ? (
    <Slot
      asChild
      {...props.finalProps}
      children={props.children as JSX.Element}
    />
  ) : (
    <span {...props.finalProps}>{props.children}</span>
  );
}

function setImageStatus(entry: AvatarEntry, status: AvatarLoadingStatus) {
  entry.status = status;
  entry.setStatus(status);
}

/** Record an outcome, and tell the caller only when it changes. */
function settleImage(entry: AvatarEntry, status: 'loaded' | 'error') {
  setImageStatus(entry, status);
  entry.stopWatching?.();
  if (entry.reported === status) return;
  entry.reported = status;
  entry.onChange?.(status);
}

/**
 * Read the outcome of a request that finished before the element's listeners
 * were attached, as it does for server markup.
 */
function readCompletedImage(entry: AvatarEntry, image: HTMLImageElement) {
  if (!image.complete) return;
  if (image.naturalWidth > 0) {
    settleImage(entry, 'loaded');
    return;
  }
  // Broken, or an image such as an SVG with no intrinsic size. Only decoding
  // tells the two apart.
  if (typeof image.decode !== 'function') return;
  const { source } = entry;
  const settle = (status: 'loaded' | 'error') => {
    if (entry.image === image && entry.source === source) {
      settleImage(entry, status);
    }
  };
  image.decode().then(
    () => settle('loaded'),
    () => settle('error')
  );
}

/**
 * A browser does not fetch a `loading="lazy"` image while it is hidden, and it
 * stays hidden until it has loaded. Start the fetch once the avatar scrolls
 * into view.
 */
function loadWhenVisible(entry: AvatarEntry, image: HTMLImageElement) {
  const host = image.parentElement;
  const Observer = image.ownerDocument.defaultView?.IntersectionObserver;
  if (!host || !Observer) return;
  const observer = new Observer(
    (records) => {
      if (!records.some((record) => record.isIntersecting)) return;
      observer.disconnect();
      image.loading = 'eager';
    },
    // Start a little early, as native lazy loading does.
    { rootMargin: '200px' }
  );
  entry.stopWatching = () => {
    entry.stopWatching = null;
    observer.disconnect();
    // Restore the caller's choice for the next source.
    if (image.loading === 'eager') image.loading = 'lazy';
  };
  observer.observe(host);
}

/**
 * Renders the `avatar` part of `avatar`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function Avatar(props: AvatarProps): JSX.Element;
export function Avatar(props: AvatarAsChildProps): JSX.Element;
export function Avatar(props: AvatarProps | AvatarAsChildProps) {
  const { asChild, children, id, ref, ...rest } = props;
  const avatarId = resolveCompoundId('avatar', id, children);
  const identity = state<object>({})();
  const entry = getAvatarEntry(identity);
  const statusState = state<AvatarLoadingStatus>(entry.status);
  const status = statusState();
  const slotRef = asChild
    ? resolveAsChildRef(children, ref as Ref<Element> | undefined)
    : undefined;

  const finalProps = mergeProps(rest, {
    ...(asChild
      ? slotRef === undefined
        ? {}
        : { ref: slotRef }
      : ref === undefined
        ? {}
        : { ref }),
    'data-slot': 'avatar',
    'data-avatar': 'true',
    'data-state': status,
  });
  const context = {
    avatarId,
    identity,
    get status() {
      return statusState();
    },
    setStatus: (status: AvatarLoadingStatus) => {
      entry.status = status;
      statusState.set(status);
    },
  };

  return (
    <AvatarContext value={context}>
      <AvatarView asChild={asChild === true} finalProps={finalProps}>
        {children}
      </AvatarView>
    </AvatarContext>
  );
}

/**
 * Renders the `avatar-image` part of `avatar`.
 */
export function AvatarImage(props: AvatarImageProps): JSX.Element {
  const { alt, onLoadingStatusChange, ref, src, ...rest } = props;
  const { identity, status, setStatus } = readAvatarContext();
  const entry = getAvatarEntry(identity);
  const { srcset, loading } = rest as { srcset?: unknown; loading?: unknown };
  const source = [src, srcset]
    .map((value) => (typeof value === 'string' ? value : ''))
    .join('\n')
    .trim();

  task(() => () => {
    entry.stopWatching?.();
    entry.image = null;
    entry.source = null;
    entry.reported = null;
    entry.onChange = undefined;
    setImageStatus(entry, 'idle');
  });

  // Refs run only once a render commits, so a rejected render cannot swallow
  // the loading reset on the next accepted one.
  const commit = (image: HTMLImageElement | null) => {
    if (!image) return;
    entry.setStatus = setStatus;
    entry.onChange = onLoadingStatusChange;
    const attached = entry.image !== image;
    const changed = entry.source !== source;
    if (!attached && !changed) return;
    entry.stopWatching?.();
    entry.image = image;
    if (changed) {
      entry.source = source;
      entry.reported = null;
      if (!source) {
        settleImage(entry, 'error');
        return;
      }
      setImageStatus(entry, 'loading');
    }
    if (!source) return;
    // A later source change on the same element always fires `load` or
    // `error`, and `complete` can still describe the previous source here.
    if (attached) readCompletedImage(entry, image);
    if (loading === 'lazy' && entry.status === 'loading') {
      loadWhenVisible(entry, image);
    }
  };

  const finalProps = mergeProps(rest, {
    ref: composeRefs(
      ref as
        | ((value: HTMLImageElement | null) => void)
        | { current: HTMLImageElement | null }
        | null
        | undefined,
      commit
    ),
    alt,
    // WebKit fetches at once when `src` is written before `loading`.
    ...(loading === undefined ? {} : { loading: loading as 'lazy' | 'eager' }),
    src,
    hidden: status !== 'loaded',
    'data-slot': 'avatar-image',
    'data-avatar-image': 'true',
    'data-state': status,
    onLoad: () => {
      settleImage(entry, 'loaded');
    },
    onError: () => {
      settleImage(entry, 'error');
    },
  });

  return <img {...finalProps} />;
}

/**
 * Renders the `avatar-fallback` part of `avatar`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function AvatarFallback(props: AvatarFallbackProps): JSX.Element | null;
export function AvatarFallback(
  props: AvatarFallbackAsChildProps
): JSX.Element | null;
export function AvatarFallback(
  props: AvatarFallbackProps | AvatarFallbackAsChildProps
) {
  const { asChild, children, ref, ...rest } = props;
  const context = readAvatarContext();
  const status = context.status;
  const slotRef = asChild
    ? resolveAsChildRef(children, ref as Ref<Element> | undefined)
    : undefined;
  const finalProps = mergeProps(rest, {
    ...(asChild
      ? slotRef === undefined
        ? {}
        : { ref: slotRef }
      : ref === undefined
        ? {}
        : { ref }),
    'data-slot': 'avatar-fallback',
    'data-avatar-fallback': 'true',
    'data-state': status,
  });

  return (
    <Presence present={() => context.status !== 'loaded'}>
      {asChild ? (
        <Slot asChild {...finalProps} children={children} />
      ) : (
        <span {...finalProps} ref={nativeRef<HTMLSpanElement>(props)}>
          {children}
        </span>
      )}
    </Presence>
  );
}
