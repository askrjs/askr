import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import { FocusScope } from '../../../../../src/components/focus-scope';
import { Switch } from '../../../../../src/components/switch';
import { mount, settle, spy } from '../../_mount';

type Options = {
  host?: 'native' | 'span';
  text?: 'before' | 'after';
  trapped?: boolean;
} | null;

function screen(options: Options, submit: () => void) {
  const text = <input aria-label="Name" required />;
  const form = (
    <form
      id="form"
      onSubmit={(event: Event) => {
        event.preventDefault();
        submit();
      }}
    >
      {options?.text === 'before' ? text : null}
      <input aria-label="Before" />
      {options?.host === 'span' ? (
        <label>
          <Switch asChild name="terms" required>
            <span>Accept</span>
          </Switch>
        </label>
      ) : (
        <Switch name="terms" required>
          Accept
        </Switch>
      )}
      <input aria-label="After" />
      {options?.text === 'after' ? text : null}
      <button type="submit">Send</button>
    </form>
  );
  if (!options?.trapped) return form;

  // The switch is the last thing in the trap.
  return (
    <>
      <FocusScope trapped loop>
        <form
          id="form"
          onSubmit={(event: Event) => {
            event.preventDefault();
            submit();
          }}
        >
          <input aria-label="First" />
          <button type="submit">Send</button>
          {/* WebKit's Tab passes buttons by. */}
          <input aria-label="Last" />
          <Switch name="terms" required>
            Accept
          </Switch>
        </form>
      </FocusScope>
      <button type="button">Outside</button>
    </>
  );
}

export function requiredSwitch(root: HTMLElement, options: Options) {
  const submit = spy();
  mount(screen(options, submit), root);
  const form = () => root.querySelector('form')!;
  return {
    submits: () => submit.count(),
    requestSubmit: () => form().requestSubmit(),
    reportValidity: () => form().reportValidity(),
  };
}

/** Server markup without the collected stylesheet; the spec hydrates it. */
export function serverRendered(root: HTMLElement) {
  const submit = spy();
  const registry = createRouteRegistry(() =>
    route(window.location.pathname, () => screen(null, submit))
  );
  const container = document.createElement('div');
  root.append(container);
  container.innerHTML = renderToString({
    url: window.location.href,
    registry,
  });

  return {
    submits: () => submit.count(),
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
