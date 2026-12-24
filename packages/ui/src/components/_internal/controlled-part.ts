import { state } from '@askrjs/askr';
import {
  controlledPartId,
  dropUnrenderedPart,
  syncControlsAssociation,
} from './id-association';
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
export function createControlledPart(): ControlledPart {
  const nodes = state<{
    trigger: Element | null;
    content: Element | null;
    automatic: boolean;
  }>({ trigger: null, content: null, automatic: true })();
  const ssrContent = state(createSsrIdRegistration())();
  const verify = () =>
    dropUnrenderedPart(
      nodes.trigger,
      nodes.content,
      nodes.automatic,
      ssrContent.cell
    );
  ssrContent.verify = verify;
  const sync = (detached?: boolean) =>
    syncControlsAssociation(
      nodes.trigger,
      nodes.content,
      nodes.automatic,
      detached,
      verify
    );

  return {
    ssrContent,
    controlledContentId: () => controlledPartId(nodes.content, ssrContent.cell),
    setTriggerNode(node, automatic) {
      nodes.trigger = node;
      nodes.automatic = automatic;
      sync();
    },
    setContentNode(node) {
      nodes.content = node;
      sync(node === null);
    },
  };
}
