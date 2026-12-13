import { FocusScope } from '../../../../../src/components/focus-scope';
import { mount } from '../../_mount';

export function separateRadioForms(root: HTMLElement): void {
  mount(
    <FocusScope trapped loop>
      <form>
        <input name="choice" type="radio" checked />
      </form>
      <form>
        <input name="choice" type="radio" checked />
      </form>
    </FocusScope>,
    root
  );
}

export function ancestorCanceledTab(root: HTMLElement): void {
  root.addEventListener('keydown', (event) => event.preventDefault(), {
    capture: true,
  });
  mount(
    <FocusScope autoFocus={false} loop>
      <button data-testid="first" tabIndex={0}>
        First
      </button>
      <button data-testid="last" tabIndex={0}>
        Last
      </button>
    </FocusScope>,
    root
  );
}

export function callerCanceledTab(root: HTMLElement): void {
  mount(
    <FocusScope
      autoFocus={false}
      loop
      onKeyDown={(event) => event.preventDefault()}
    >
      <button data-testid="first" tabIndex={0}>
        First
      </button>
      <button data-testid="last" tabIndex={0}>
        Last
      </button>
    </FocusScope>,
    root
  );
}

export function nativeTabLeavesScope(root: HTMLElement): void {
  mount(
    <>
      <button data-testid="before" tabIndex={0}>
        Before
      </button>
      <FocusScope autoFocus={false}>
        <button data-testid="first" tabIndex={0}>
          First
        </button>
        <button data-testid="last" tabIndex={0}>
          Last
        </button>
      </FocusScope>
      <button data-testid="after" tabIndex={0}>
        After
      </button>
    </>,
    root
  );
}

export function manualFocusInsideScope(root: HTMLElement) {
  const trigger = document.createElement('button');
  trigger.textContent = 'Before';
  document.body.appendChild(trigger);
  trigger.focus();

  const container = mount(
    <FocusScope restoreFocus>
      <button type="button">First</button>
      <button type="button">Second</button>
    </FocusScope>,
    root
  );

  const first = container.querySelector('button') as HTMLButtonElement;
  first.focus();

  const focusedFirst = document.activeElement === first;
  const focusedTrigger = document.activeElement === trigger;

  trigger.remove();

  return { focus: () => ({ focusedFirst, focusedTrigger }) };
}

export function loopWrapsFocus(root: HTMLElement) {
  const container = mount(
    <FocusScope loop>
      <button type="button">First</button>
      <button type="button">Second</button>
    </FocusScope>,
    root
  );

  const buttons = Array.from(
    container.querySelectorAll('button')
  ) as HTMLButtonElement[];
  const first = buttons[0];
  const second = buttons[1];

  second.focus();
  second.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })
  );

  const focusedFirst = document.activeElement === first;

  return { focusedFirst: () => focusedFirst };
}

export function trappedFocusOut(root: HTMLElement) {
  const outside = document.createElement('button');
  outside.textContent = 'Outside';
  document.body.appendChild(outside);

  const container = mount(
    <FocusScope trapped>
      <button type="button">Inside</button>
    </FocusScope>,
    root
  );

  const inside = container.querySelector('button') as HTMLButtonElement;
  inside.focus();

  inside.dispatchEvent(
    new FocusEvent('focusout', {
      bubbles: true,
      relatedTarget: outside,
    })
  );

  const focusedInside = document.activeElement === inside;

  outside.remove();

  return { focusedInside: () => focusedInside };
}

export async function trappedNullRelatedTarget(root: HTMLElement) {
  const outside = document.createElement('button');
  outside.textContent = 'Outside';
  document.body.appendChild(outside);
  outside.focus();
  const container = mount(
    <FocusScope trapped autoFocus={false}>
      <button type="button" data-testid="first">
        First
      </button>
      <button type="button" data-testid="second">
        Second
      </button>
    </FocusScope>,
    root
  );
  const first = container.querySelector(
    '[data-testid="first"]'
  ) as HTMLButtonElement;
  const second = container.querySelector(
    '[data-testid="second"]'
  ) as HTMLButtonElement;
  const startedOutside = document.activeElement === outside;
  first.dispatchEvent(
    new FocusEvent('focusout', { bubbles: true, relatedTarget: null })
  );
  await Promise.resolve();
  const recoveredOutside = document.activeElement === first;

  first.focus();
  first.dispatchEvent(
    new FocusEvent('focusout', { bubbles: true, relatedTarget: null })
  );
  second.focus();
  await Promise.resolve();
  const preservedInside = document.activeElement === second;
  const result = {
    startedOutside,
    recoveredOutside,
    preservedInside,
    mounted: root.contains(container),
  };
  outside.remove();
  return { result: () => result };
}

export function asChildChildRef(root: HTMLElement) {
  const childRef = { current: null as HTMLElement | null };
  const callerRef = { current: null as HTMLElement | null };
  const container = mount(
    <FocusScope asChild autoFocus={false} ref={callerRef}>
      <section ref={childRef}>Scope</section>
    </FocusScope>,
    root
  );

  return {
    refsAttached: () => {
      const host = container.querySelector('section');
      return {
        childRefAttached: childRef.current === host,
        callerRefAttached: callerRef.current === host,
      };
    },
  };
}

export function focusableAsChildHost(root: HTMLElement) {
  const container = mount(
    <FocusScope asChild autoFocus={false}>
      <button type="button">Scope</button>
    </FocusScope>,
    root
  );

  return {
    hostTabIndex: () => container.querySelector('button')?.tabIndex ?? -1,
  };
}

export function loopSkipsProgrammaticFocusTarget(root: HTMLElement): void {
  mount(
    <>
      <FocusScope autoFocus={false} loop>
        <button data-testid="first" type="button">
          First
        </button>
        <button data-testid="last" type="button">
          Last
        </button>
        <div data-testid="programmatic-only" tabIndex={-1} />
      </FocusScope>
      <button data-testid="outside" type="button">
        Outside
      </button>
    </>,
    root
  );
}

export function emptyAsChildAutoFocus(root: HTMLElement) {
  const previousFocus = document.createElement('button');
  root.appendChild(previousFocus);
  previousFocus.focus();
  const container = mount(
    <FocusScope asChild>
      <section data-testid="empty-scope" />
    </FocusScope>,
    root
  );

  return {
    hostFocused: () => {
      const host = container.querySelector('section');
      const focused = document.activeElement === host;
      previousFocus.remove();
      return focused;
    },
  };
}
