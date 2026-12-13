import { watch } from '@askrjs/askr/resources';
import { focusFirstDescendant } from './focus';

/** On a retained reopen, target the content after all hidden ancestors commit. */
export function syncPersistentOverlayFocus(
  open: boolean,
  getContentNode: () => HTMLElement | null
) {
  watch(
    () => open,
    (isOpen, { previous }) => {
      if (!isOpen || previous !== false) return;
      const content = getContentNode();
      if (content && !content.contains(content.ownerDocument.activeElement)) {
        if (!focusFirstDescendant(content)) content.focus();
      }
    }
  );
}
