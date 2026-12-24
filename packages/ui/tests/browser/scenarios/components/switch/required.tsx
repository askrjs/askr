import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import { Switch } from '../../../../../src/components/switch';
import { mount, settle, spy } from '../../_mount';

type Options = { host?: 'native' | 'span' } | null;

function screen(options: Options, submit: () => void) {
  return (
    <form
      onSubmit={(event: Event) => {
        event.preventDefault();
        submit();
      }}
    >
      {options?.host === 'span' ? (
        <Switch asChild name="terms" required>
          <span>Accept</span>
        </Switch>
      ) : (
        <Switch name="terms" required>
          Accept
        </Switch>
      )}
      <button type="submit">Send</button>
    </form>
  );
}

function readInput(root: HTMLElement) {
  const input = root.querySelector('input')!;
  return {
    rendered: input.getClientRects().length > 0,
    opacity: getComputedStyle(input).opacity,
    message: input.validationMessage,
  };
}

export function requiredSwitch(root: HTMLElement, options: Options) {
  const submit = spy();
  mount(screen(options, submit), root);
  return {
    submits: () => submit.count(),
    input: () => readInput(root),
    focusRing: () => document.activeElement!.matches(':focus-visible'),
  };
}

/** Server markup without the collected stylesheet; the spec hydrates it. */
export function serverRendered(root: HTMLElement) {
  const registry = createRouteRegistry(() =>
    route(window.location.pathname, () => screen(null, () => {}))
  );
  const container = document.createElement('div');
  root.append(container);
  container.innerHTML = renderToString({
    url: window.location.href,
    registry,
  });

  return {
    input: () => readInput(container),
    hydrate: async () => {
      await hydrateSPA({
        root: container,
        registry,
        hydrate: { verifyMarkup: true },
      });
      await settle();
    },
    dispose: () => cleanupApp(container),
  };
}
