import type { JSX } from '@askrjs/askr/jsx-runtime';
import { cspNonce, getSignal, state } from '@askrjs/askr';
import { watch } from '@askrjs/askr/resources';
import { controllableState } from '@askrjs/askr/foundations/state';
import { formResetRef } from '../_internal/form-reset';
import { resolveCompoundId, resolvePartId } from '../_internal/id';
import {
  controlledPartId,
  dropUnrenderedPart,
  syncControlsAssociation,
} from '../_internal/id-association';
import {
  createSsrIdRegistration,
  ssrAttributeRootProps,
} from '../_internal/ssr-id-association';
import { collectJsxElements } from '../_internal/jsx';
import {
  captureOverlayNonce,
  createOverlayIdentity,
  getOverlayNodes,
  getPersistentPortal,
  syncOverlayStackActive,
} from '../_internal/overlay';
import {
  focusCollectionItemWithRestore,
  restorePendingCollectionItemFocus,
  type PendingCollectionFocus,
} from '../_internal/focus';
import { VirtualCompositeOwnerContext } from '../_internal/virtual-composite';
import { OverlayPortalHost } from '../_internal/overlay-portal-host';
import {
  observeMenuCollectionCount,
  resolveMenuItemText,
} from '../_internal/menu';
import {
  handleTypeaheadKeyDown,
  handleTypeaheadKeyUp,
  registerTypeaheadCleanup,
  resetTypeahead,
} from '../_internal/typeahead';
import { SelectItem } from './select-item';
import {
  createSelectRenderContext,
  SelectRenderContext,
  SelectRootContext,
  resolveSelectDisabled,
  resolveSelectState,
  type SelectRootContextValue,
} from './select.shared';
import type { SelectProps } from './select.types';

/**
 * Renders a part of `select`.
 */
export function Select(props: SelectProps) {
  const {
    children,
    id,
    value,
    defaultValue = '',
    onValueChange,
    open,
    defaultOpen = false,
    onOpenChange,
    name,
    disabled = false,
  } = props;
  const selectId = resolveCompoundId('select', id, children);
  const overlayIdentity = state(createOverlayIdentity())();
  const automaticIds = state({ controls: true })();
  const ssrContentId = state(createSsrIdRegistration())();
  const contentId = resolvePartId(selectId, 'content');
  const verifyContent = () => {
    const { trigger, content } = getOverlayNodes(overlayIdentity);
    dropUnrenderedPart(
      trigger,
      content,
      automaticIds.controls,
      ssrContentId.cell
    );
  };
  ssrContentId.verify = verifyContent;
  const syncPartIds = (detached?: boolean) => {
    const nodes = getOverlayNodes(overlayIdentity);
    syncControlsAssociation(
      nodes.trigger,
      nodes.content,
      automaticIds.controls,
      detached,
      verifyContent
    );
  };
  const cleanupSignal = getSignal();
  captureOverlayNonce(overlayIdentity, cspNonce());
  registerTypeaheadCleanup(overlayIdentity, cleanupSignal);
  const valueState = controllableState({
    value,
    defaultValue,
    onChange: onValueChange,
  });
  const openState = controllableState({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  });
  const resetRef = formResetRef<Element>(() => {
    if (value === undefined && valueState() !== defaultValue) {
      valueState.set(defaultValue);
    }
  });
  syncOverlayStackActive(overlayIdentity, openState(), cleanupSignal);
  const declaredItems = collectJsxElements(
    children,
    (element) => element.type === SelectItem
  ).map((element, index) => ({
    index,
    disabled: resolveSelectDisabled(
      element.props?.children,
      element.props?.disabled,
      element.props?.asChild === true
    ),
    value:
      typeof element.props?.value === 'string'
        ? element.props.value
        : undefined,
    text: resolveMenuItemText(
      element.props?.children,
      element.props?.textValue as string | undefined
    ),
  }));
  const declaredSelectedIndex = declaredItems.findIndex(
    (item) => item.value === valueState()
  );
  const currentIndexState = state(
    declaredSelectedIndex >= 0 ? declaredSelectedIndex : 0
  );
  const pendingFocus = state<PendingCollectionFocus>({ index: null })();
  const setCurrentIndex = (index: number) => {
    if (currentIndexState() !== index) {
      currentIndexState.set(index);
    }
  };
  const rootContextBase = {
    selectId,
    overlayIdentity,
    idAssociation: { automatic: automaticIds, sync: syncPartIds, ssrContentId },
    value: valueState(),
    open: openState(),
    currentIndexCandidate: currentIndexState(),
    disabled,
    bindFormReset: resetRef,
    declaredItems,
  };
  const collection = observeMenuCollectionCount(selectId);
  const observedLabels = state(new Map<string, string>())();
  const resolvedState = resolveSelectState(rootContextBase);
  if (
    !openState() &&
    !resolvedState.items.some((item) => item.value === valueState())
  ) {
    resolvedState.selectedText = observedLabels.get(valueState()) ?? '';
  }
  watch(
    () => resolvedState.items,
    (committedItems) => {
      if (!openState()) {
        // Only options still registered after closing supply live labels.
        // Preserve cached text for options inside unmounted components.
        for (const { metadata } of collection.items()) {
          if (metadata.value !== undefined)
            observedLabels.delete(metadata.value);
        }
        return;
      }
      for (const item of committedItems) {
        if (item.value === undefined) continue;
        // Literal options keep following current JSX props. Only labels that
        // require mounted descendants need a fallback when the popup closes.
        if (declaredItems.some((declared) => declared.value === item.value)) {
          observedLabels.delete(item.value);
        } else {
          observedLabels.set(item.value, item.text);
        }
      }
    }
  );
  const focusItem = (index: number) => {
    const itemValue = resolvedState.items.find(
      (item) => item.index === index
    )?.value;
    const resolveNode =
      itemValue === undefined
        ? undefined
        : () =>
            document.getElementById(
              resolvePartId(selectId, `item-${itemValue}`)
            );
    const focus = () => {
      focusCollectionItemWithRestore(
        pendingFocus,
        collection,
        index,
        resolveNode
      );
    };
    const mounted =
      resolveNode?.() ??
      collection.items().find((item) => item.metadata.index === index)?.node;
    if (mounted) focus();
    else queueMicrotask(focus);
  };
  const repairRemovedItemFocus = (
    removedNode: HTMLElement,
    removedIndex: number
  ) => {
    queueMicrotask(() => {
      const content = getOverlayNodes(overlayIdentity).content;
      if (
        cleanupSignal.aborted ||
        removedNode.isConnected ||
        !content?.isConnected ||
        content.dataset.state !== 'open'
      )
        return;
      const active = content.ownerDocument.activeElement;
      if (active !== content.ownerDocument.body && active !== removedNode)
        return;

      pendingFocus.index = null;
      resetTypeahead(overlayIdentity);
      const enabled = collection
        .items()
        .filter((item) => !item.metadata.disabled && item.node.isConnected)
        .sort((left, right) => left.metadata.index - right.metadata.index);
      const target =
        enabled.find((item) => item.metadata.index >= removedIndex) ??
        enabled[enabled.length - 1];
      if (target) {
        setCurrentIndex(target.metadata.index);
        target.node.focus({ preventScroll: true });
      } else {
        const host = content.hasAttribute('tabindex')
          ? content
          : content.closest<HTMLElement>('[data-focus-scope="true"]');
        host?.focus({ preventScroll: true });
      }
    });
  };
  const setOpen = (nextOpen: boolean) => {
    resetTypeahead(overlayIdentity);

    if (nextOpen && !openState()) {
      const liveClosedState = resolveSelectState({
        ...rootContextBase,
        value: valueState(),
        open: false,
        currentIndexCandidate: currentIndexState(),
      });
      setCurrentIndex(liveClosedState.currentIndex);
    }

    openState.set(nextOpen);
  };
  const rootContext: SelectRootContextValue = {
    ...rootContextBase,
    get open() {
      return openState();
    },
    setOpen,
    contentId,
    controlledContentId: () =>
      controlledPartId(
        getOverlayNodes(overlayIdentity).content,
        ssrContentId.cell
      ),
    portal: getPersistentPortal(overlayIdentity),
    setValue: valueState.set,
    setCurrentIndex,
    focusItem,
    repairRemovedItemFocus,
    restoreItemFocus: (index, node) => {
      restorePendingCollectionItemFocus(pendingFocus, index, node);
    },
    resolvedState,
    handleTypeaheadKeyDown: (event) =>
      handleTypeaheadKeyDown(overlayIdentity, event, () => ({
        // Start from the actual selection while closed so an empty value
        // can still match the first item on the first keystroke.
        currentIndex: resolvedState.items.findIndex((item) =>
          openState()
            ? item.index === resolvedState.currentIndex
            : item.value === valueState()
        ),
        items: resolvedState.items,
        onMatch: (matchIndex) => {
          const item = resolvedState.items[matchIndex];
          const index = item?.index;
          if (index === undefined) return;
          setCurrentIndex(index);

          if (openState()) {
            focusItem(index);
          } else if (item?.value !== undefined) {
            const trigger = getOverlayNodes(overlayIdentity).trigger;
            const restoreTriggerFocus = trigger === document.activeElement;
            valueState.set(item.value);

            if (restoreTriggerFocus) {
              queueMicrotask(() => {
                queueMicrotask(() => {
                  getOverlayNodes(overlayIdentity).trigger?.focus();
                });
              });
            }
          }
        },
      })),
    handleTypeaheadKeyUp: (event) =>
      handleTypeaheadKeyUp(overlayIdentity, event),
  };
  const runtimeRenderContext = createSelectRenderContext();
  const PortalHost = rootContext.portal;

  // Keep the persistent portal host synchronized before rendering the root surface.
  PortalHost.render({ children: null });

  return (
    <SelectRootContext {...ssrAttributeRootProps} value={rootContext}>
      <SelectRenderContext value={runtimeRenderContext}>
        <VirtualCompositeOwnerContext value>
          <>
            {children as JSX.Element}
            <OverlayPortalHost portal={PortalHost} />
            {name ? (
              <input
                type="hidden"
                name={name}
                value={rootContext.value}
                disabled={disabled}
              />
            ) : null}
          </>
        </VirtualCompositeOwnerContext>
      </SelectRenderContext>
    </SelectRootContext>
  );
}
