import { getSignal, state } from '@askrjs/askr';
import { watch } from '@askrjs/askr/resources';

type FormResetEntry = {
  node: Element | null;
  document: Document | null;
  /** A reset event stays inside its shadow tree. */
  shadowRoot: Node | null;
  onReset: () => void;
  handleReset: ((event: Event) => void) | null;
  cleanupSignal: AbortSignal | null;
};

function detachFormReset(entry: FormResetEntry) {
  if (entry.document && entry.handleReset) {
    entry.document.removeEventListener('reset', entry.handleReset, true);
  }
  if (entry.shadowRoot && entry.handleReset) {
    entry.shadowRoot.removeEventListener('reset', entry.handleReset, true);
  }
  entry.node = null;
  entry.document = null;
  entry.shadowRoot = null;
}

function belongsToForm(node: Element, form: HTMLFormElement) {
  // Native controls can override their ancestor form with a `form` attribute.
  if ('form' in node) return node.form === form;
  return form.contains(node);
}

/** Bind a component root to its owning native form reset. */
export function formResetRef<T extends Element = HTMLElement>(
  onReset: () => void
) {
  const entry = state<FormResetEntry>({
    node: null,
    document: null,
    shadowRoot: null,
    onReset,
    handleReset: null,
    cleanupSignal: null,
  })();
  watch(
    () => onReset,
    (committedReset) => {
      entry.onReset = committedReset;
    }
  );

  if (!entry.handleReset) {
    const applyReset = (event: Event, form: EventTarget | null) => {
      const FormConstructor = entry.document?.defaultView?.HTMLFormElement;
      if (
        !event.defaultPrevented &&
        FormConstructor &&
        form instanceof FormConstructor &&
        entry.node &&
        belongsToForm(entry.node, form as HTMLFormElement)
      ) {
        entry.onReset();
      }
    };
    entry.handleReset = (event) => {
      // The DOM clears the target of an event in a shadow tree after dispatch.
      const form = event.target;
      queueMicrotask(() => {
        // For a user's click, microtasks run between the listeners, so one
        // that cancels the reset may still be to come.
        if (event.eventPhase) setTimeout(() => applyReset(event, form));
        else applyReset(event, form);
      });
    };
  }

  const signal = getSignal();
  if (entry.cleanupSignal !== signal) {
    entry.cleanupSignal = signal;
    signal.addEventListener('abort', () => detachFormReset(entry), {
      once: true,
    });
  }

  return (node: T | null) => {
    const nextDocument = node?.ownerDocument ?? null;
    if (entry.node === node && entry.document === nextDocument) {
      return;
    }

    detachFormReset(entry);
    entry.node = node;
    entry.document = nextDocument;
    if (entry.document && entry.handleReset) {
      entry.document.addEventListener('reset', entry.handleReset, true);
      // The node can still be detached from its tree while refs attach.
      queueMicrotask(() => {
        const root = node?.getRootNode();
        if (entry.node !== node || !root || !('host' in root)) return;
        entry.shadowRoot = root;
        root.addEventListener('reset', entry.handleReset!, true);
      });
    }
  };
}
