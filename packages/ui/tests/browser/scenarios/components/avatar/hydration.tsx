import { state } from '@askrjs/askr';
import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from '../../../../../src/components/avatar';
import { mount, settle } from '../../_mount';

type Options = { src?: string; srcset?: string; lazy?: boolean };

function screen(options: Options, statuses: string[]) {
  let change!: (src: string) => void;
  let rerender!: () => void;
  let remove!: () => void;
  function Screen() {
    const src = state(options.src);
    const turn = state(0);
    const shown = state(true);
    change = (next) => src.set(next);
    rerender = () => turn.set(turn() + 1);
    remove = () => shown.set(false);
    return (
      <Avatar id="person">
        {shown() ? (
          <AvatarImage
            alt="Person"
            src={src()}
            srcset={options.srcset}
            loading={options.lazy ? 'lazy' : undefined}
            data-turn={turn() || undefined}
            onLoadingStatusChange={(next) => statuses.push(next)}
          />
        ) : null}
        <AvatarFallback>PP</AvatarFallback>
      </Avatar>
    );
  }
  return {
    Screen,
    change: (next: string) => change(next),
    rerender: () => rerender(),
    remove: () => remove(),
  };
}

/** Writes real server markup first; the spec decides when to hydrate it. */
export function serverRendered(root: HTMLElement, options: Options) {
  const statuses: string[] = [];
  const view = screen(options, statuses);
  const registry = createRouteRegistry(() =>
    route(window.location.pathname, () => <view.Screen />)
  );
  const container = document.createElement('div');
  root.append(container);
  container.innerHTML = renderToString({
    url: window.location.href,
    registry,
  });

  return {
    completed: () => container.querySelector('img')!.complete,
    hydrate: async () => {
      await hydrateSPA({
        root: container,
        registry,
        hydrate: { verifyMarkup: true },
      });
      await settle();
    },
    statuses: () => statuses,
    change: async (next: string) => {
      view.change(next);
      await settle();
    },
    rerender: async () => {
      view.rerender();
      await settle();
    },
    remove: async () => {
      view.remove();
      await settle();
    },
    dispose: () => cleanupApp(container),
  };
}

export function clientRendered(root: HTMLElement, options: Options) {
  const statuses: string[] = [];
  const view = screen(options, statuses);
  return {
    preload: async () => {
      const image = new Image();
      image.src = options.src!;
      await image.decode();
    },
    mount: async () => {
      mount(<view.Screen />, root);
      await settle();
    },
    statuses: () => statuses,
    rerender: async () => {
      view.rerender();
      await settle();
    },
  };
}

/** A lazy avatar far below the fold. */
export function belowTheFold(root: HTMLElement) {
  const spacer = document.createElement('div');
  spacer.style.height = '5000px';
  root.append(spacer);
  const view = screen({ src: '/review/far.png', lazy: true }, []);
  mount(<view.Screen />, root);
  return {
    reveal: () => root.querySelector('[data-slot="avatar"]')!.scrollIntoView(),
  };
}
