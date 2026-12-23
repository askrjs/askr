import { state } from '@askrjs/askr';
import { controlledPartId, syncControlsAssociation } from './id-association';
import {
  createSsrIdRegistration,
  type SsrIdRegistration,
} from './ssr-id-association';

/** Links one disclosure trigger to its content while the content renders. */
export type ControlledPart = {
  ssrContent: SsrIdRegistration;
  controlledContentId: () => string | undefined;
  setTriggerNode: (node: Element | null, automatic: boolean) => void;
  setContentNode: (node: Element | null) => void;
};

/** Must be called by the component that owns both parts, on every render. */
export function createControlledPart(contentId: string): ControlledPart {
  const nodes = state<{
    trigger: Element | null;
    content: Element | null;
    automatic: boolean;
  }>({ trigger: null, content: null, automatic: true })();
  const ssrContent = state(createSsrIdRegistration())();
  const sync = () =>
    syncControlsAssociation(
      nodes.trigger,
      nodes.content,
      contentId,
      nodes.automatic
    );

  return {
    ssrContent,
    controlledContentId: () => controlledPartId(nodes.content, contentId),
    setTriggerNode(node, automatic) {
      nodes.trigger = node;
      nodes.automatic = automatic;
      sync();
    },
    setContentNode(node) {
      nodes.content = node;
      sync();
    },
  };
}
