/** Form value writers synchronize live state and reflected attributes. */
import { holdsWrite } from '../../common/composition';
import { tagNamesEqualIgnoreCase } from './element-attributes';

/** Props whose live DOM property must be synced alongside the attribute. */
export function isFormControlProp(key: string): boolean {
  return key === 'value' || key === 'checked' || key === 'selected';
}

/**
 * Elements whose `value` is live user state: removing the prop resets the
 * control to `''`. Other elements (`option`, `button`, `li`, `progress`) use
 * `value` as a plain attribute, and removing the prop removes the attribute.
 */
export function isTextValueControl(tagName: string): boolean {
  return (
    tagNamesEqualIgnoreCase(tagName, 'input') ||
    tagNamesEqualIgnoreCase(tagName, 'textarea') ||
    tagNamesEqualIgnoreCase(tagName, 'select')
  );
}

interface SelectChoice {
  /** The options the user chose, with the values they had then. */
  readonly picked: ReadonlyArray<readonly [HTMLOptionElement, string]>;
  /** A form reset since then, which forgets the choice unless cancelled. */
  readonly reset?: Event;
}

/** Selects whose `value` is absent. A select with a value has no entry. */
const choices = new WeakMap<Element, SelectChoice>();
/** Selects a render is changing. Their choice was checked before it began. */
const changing = new WeakSet<Element>();

function wasReset({ reset }: SelectChoice): boolean {
  return reset !== undefined && !reset.defaultPrevented;
}

function choose(select: Element, options: Iterable<HTMLOptionElement>): void {
  choices.set(select, {
    picked: Array.from(options, (option) => [option, option.value] as const),
  });
}

function noteChoice(event: Event): void {
  const target = event.target as Element;
  if (event.type !== 'reset') {
    const select = target as HTMLSelectElement;
    if (choices.has(select))
      choose(
        select,
        Array.from(select.options).filter((option) => option.selected)
      );
    return;
  }
  for (const control of Array.from(
    (target as HTMLFormElement).elements ?? []
  )) {
    const choice = choices.get(control);
    if (choice && !wasReset(choice)) {
      choices.set(control, { picked: choice.picked, reset: event });
    }
  }
}

/**
 * Follow what the user does to the selects under `root`. Capturing there runs
 * before the application's own handlers can render.
 */
export function watchSelectChoices(root: Node): void {
  for (const type of ['input', 'change', 'reset']) {
    root.addEventListener(type, noteChoice, true);
  }
}

/**
 * A selection the user changed before hydration claimed the select: anything
 * other than what the browser selects in a fresh parse of the same markup.
 * Which option a parser picks differs between browsers, so none is predicted.
 */
export function findHydrationChoice(
  select: HTMLSelectElement
): HTMLOptionElement[] {
  // A customizable select: WebKit's parse of its markup on its own can differ
  // from the page's, so no choice is looked for.
  if (select.querySelector(':scope > button')) return [];
  const options = Array.from(select.options);
  const picked = options.filter((option) => option.selected);
  if (
    picked.length === 0 ||
    options.every((option) => option.selected === option.defaultSelected)
  ) {
    return [];
  }
  let parsed: HTMLSelectElement | null;
  try {
    parsed = new DOMParser()
      .parseFromString(select.outerHTML, 'text/html')
      .querySelector('select');
  } catch {
    // A Trusted Types policy refuses the string. A lost choice is safer than
    // one nobody made.
    return [];
  }
  if (parsed?.options.length !== options.length) return [];
  return options.every(
    (option, index) => option.selected === parsed.options[index].selected
  )
    ? []
    : picked;
}

export function adoptSelectChoice(
  select: HTMLSelectElement,
  picked: HTMLOptionElement[]
): void {
  if (picked.length > 0) choose(select, picked);
}

/**
 * Forget a choice that no longer is what the select shows, so that a script's
 * selection is not undone. Only valid while the options are as the value was
 * last applied to them: adding or removing one moves the selection by itself.
 */
function checkChoice(select: HTMLSelectElement): void {
  const choice = choices.get(select);
  if (!choice || choice.picked.length === 0) return;
  const options = new Set(Array.from(select.options));
  const present = new Set<HTMLOptionElement>();
  for (const [option, value] of choice.picked) {
    if (!options.has(option) || option.value !== value) continue;
    if (!option.selected) return choose(select, []);
    present.add(option);
  }
  // With a chosen option gone, the browser may have selected another.
  if (present.size < choice.picked.length) return;
  for (const option of options) {
    if (option.selected && !present.has(option)) return choose(select, []);
  }
}

/**
 * Check the choice before a render changes the select or its options. A render
 * may apply the value several times, between writes that move the selection,
 * so none of those checks again. Call the result when the render ends.
 */
export function checkChoiceBeforeChange(select: HTMLSelectElement): () => void {
  if (!changing.has(select)) {
    checkChoice(select);
    changing.add(select);
  }
  return () => changing.delete(select);
}

/** Capture a select's choice so an aborted commit can put it back. */
export function captureSelectChoice(select: HTMLSelectElement): () => void {
  const choice = choices.get(select);
  return () => {
    if (choice) choices.set(select, choice);
    else choices.delete(select);
  };
}

/**
 * Apply an absent `value` to a select. Until the user chooses, nothing is
 * selected. Their choice then stays while its option, or one with the same
 * value, exists. The `selected` attributes, which a form reset returns to,
 * never follow the choice.
 */
export function applyAbsentSelectValue(select: HTMLSelectElement): void {
  if (!changing.has(select)) checkChoice(select);
  const choice = choices.get(select);
  const kept = new Set<HTMLOptionElement>();
  // An option with an empty value is the placeholder for "nothing chosen".
  const placeholder = new Set<HTMLOptionElement>();
  const options = new Set(Array.from(select.options));
  const byValue = new Map<string, HTMLOptionElement>();
  for (const option of options) {
    const value = option.value;
    if (!byValue.has(value)) byValue.set(value, option);
    if (value === '' && (select.multiple || placeholder.size === 0)) {
      placeholder.add(option);
    }
  }
  if (choice && !wasReset(choice)) {
    for (const [option, value] of choice.picked) {
      const match =
        options.has(option) && option.value === value
          ? option
          : byValue.get(value);
      if (match) kept.add(match);
    }
  }
  writeSelection(select, placeholder, kept.size > 0 ? kept : placeholder);
  if (select.getAttribute('value') !== '') select.setAttribute('value', '');
  choose(select, kept);
}

/** Put `selected` attributes on `marked` options and select `live` ones. */
function writeSelection(
  select: HTMLSelectElement,
  marked: Set<HTMLOptionElement>,
  live = marked
): void {
  let firstLive = -1;
  for (let index = 0; index < select.options.length; index++) {
    const option = select.options[index];
    const selected = live.has(option);
    if (selected && firstLive < 0) firstLive = index;
    const attribute = marked.has(option);
    if (option.hasAttribute('selected') !== attribute) {
      if (attribute) option.setAttribute('selected', '');
      else option.removeAttribute('selected');
    }
    if (select.multiple && option.selected !== selected) {
      option.selected = selected;
    }
  }
  if (!select.multiple && select.selectedIndex !== firstLive) {
    select.selectedIndex = firstLive;
  }
}

/**
 * A number input's text can differ from the rendered value without disagreeing
 * with it: while the user types `1.0` or `1e1`, the value is still the number
 * the component rendered, and rewriting the text would move the caret and
 * discard what they typed.
 */
function sameNumber(
  control: HTMLInputElement | HTMLTextAreaElement,
  text: string
): boolean {
  if (
    control.localName !== 'input' ||
    (control as HTMLInputElement).type !== 'number'
  ) {
    return false;
  }
  if (control.value === '' || text === '') return false;
  const live = Number(control.value);
  return !Number.isNaN(live) && live === Number(text);
}

export function applyFormControlProp(
  el: Element,
  key: string,
  value: unknown,
  tagName: string
): void {
  if (key === 'value') {
    const stringValue = String(value);
    if (tagNamesEqualIgnoreCase(tagName, 'select')) {
      const select = el as HTMLSelectElement;
      // A value takes the selection back from the user.
      choices.delete(select);
      const selectedValues = new Set(
        select.multiple && Array.isArray(value)
          ? value.map(String)
          : [stringValue]
      );
      let firstMatch = -1;
      for (let index = 0; index < select.options.length; index++) {
        const option = select.options[index];
        const selected =
          selectedValues.has(option.value) &&
          (select.multiple || firstMatch < 0);
        if (selected && firstMatch < 0) firstMatch = index;
        if (option.hasAttribute('selected') !== selected) {
          if (selected) option.setAttribute('selected', '');
          else option.removeAttribute('selected');
        }
        if (select.multiple && option.selected !== selected) {
          option.selected = selected;
        }
      }
      if (!select.multiple && select.selectedIndex !== firstMatch) {
        select.selectedIndex = firstMatch;
      }
    } else if (
      tagNamesEqualIgnoreCase(tagName, 'input') ||
      tagNamesEqualIgnoreCase(tagName, 'textarea')
    ) {
      const control = el as HTMLInputElement | HTMLTextAreaElement;
      // Half-typed number or date text reads as empty. Unless the value to
      // show has changed, rewriting it would erase what the user is typing.
      if (
        control.validity?.badInput &&
        el.getAttribute('value') === stringValue
      ) {
        return;
      }
      const rendered = el.getAttribute('value');
      if (
        !holdsWrite(control, rendered !== null && rendered !== stringValue) &&
        control.value !== stringValue &&
        !sameNumber(control, stringValue)
      ) {
        control.value = stringValue;
      }
    }

    if (el.getAttribute('value') !== stringValue) {
      el.setAttribute('value', stringValue);
    }
    return;
  }

  if (key === 'selected') {
    // Mirrors `checked`: the property is the live selection state, the
    // attribute is what SSR emits and what hydration compares against.
    const selected = Boolean(value);
    if (tagNamesEqualIgnoreCase(tagName, 'option')) {
      const option = el as HTMLOptionElement;
      if (option.selected !== selected) {
        option.selected = selected;
      }
    }
    if (selected) {
      if (!el.hasAttribute('selected')) {
        el.setAttribute('selected', '');
      }
    } else if (el.hasAttribute('selected')) {
      el.removeAttribute('selected');
    }
    return;
  }

  if (key === 'checked') {
    if (tagNamesEqualIgnoreCase(tagName, 'input')) {
      const checked = Boolean(value);
      const input = el as HTMLInputElement;
      if (input.checked !== checked) {
        input.checked = checked;
      }
      if (checked) {
        if (!el.hasAttribute('checked')) {
          el.setAttribute('checked', '');
        }
      } else {
        if (el.hasAttribute('checked')) {
          el.removeAttribute('checked');
        }
      }
    } else if (value) {
      if (!el.hasAttribute('checked')) {
        el.setAttribute('checked', '');
      }
    } else {
      if (el.hasAttribute('checked')) {
        el.removeAttribute('checked');
      }
    }
  }
}
