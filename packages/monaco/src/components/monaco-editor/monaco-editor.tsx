import { state } from '@askrjs/askr';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import { task } from '@askrjs/askr/resources';
import { setRef, type Ref } from '@askrjs/askr/foundations/utilities';
import type * as Monaco from 'monaco-editor';
import type {
  MonacoBeforeMount,
  MonacoEditorInstance,
  MonacoEditorOptions,
  MonacoEditorProps,
  MonacoErrorHandler,
  MonacoLoader,
  MonacoMountHandler,
  MonacoNamespace,
  MonacoTextModel,
  MonacoUri,
} from './monaco-editor.types';
import { updateImperativeHost } from './imperative-host';
import {
  createOwnedModels,
  markPlaceholder,
  releaseAll,
  releaseShown,
  saveShownViewState,
  showOwnedModel,
  shownViewState,
  writeValue,
  type OwnedModels,
} from './owned-models';

/** The props a load or an editor creation depends on. */
type Attempt = {
  monaco: MonacoNamespace | undefined;
  loader: MonacoLoader;
  path: string | undefined;
  model: MonacoTextModel | null | undefined;
  value: string | undefined;
  defaultValue: string | undefined;
  language: string | undefined;
};

type MonacoController = {
  host: HTMLDivElement | null;
  editor: MonacoEditorInstance | null;
  monaco: MonacoNamespace | null;
  models: OwnedModels;
  /** The `value` last given to a kept model; `null` before the first one. */
  lastValue: { value: MonacoEditorProps['value'] } | null;
  currentProps: MonacoEditorProps;
  ref: (node: HTMLDivElement | null) => void;
  scheduled: boolean;
  disposed: boolean;
  applyGeneration: number;
  loadGeneration: number;
  loadingPromise: Promise<void> | null;
  loadingLoader: MonacoLoader;
  /** `beforeMount` calls that no editor has been created after yet. */
  beforeMounts: WeakMap<MonacoNamespace, Promise<void>>;
  /** What last failed. It is not tried again until one of these changes. */
  failed: Attempt | null;
  fallbackLoader: NonNullable<MonacoLoader>;
  monacoSource: 'provided' | 'loaded' | null;
  lastHostRef: Ref<HTMLDivElement>;
  lastEditorRef: Ref<MonacoEditorInstance>;
  lastMonacoRef: Ref<MonacoNamespace>;
  lastOverrideServices: MonacoEditorProps['overrideServices'] | undefined;
  lastOverflowWidgetsDomNode: HTMLElement | undefined;
  lastAriaContainerElement: HTMLElement | undefined;
  lastOptions: MonacoEditorOptions | undefined;
  lastTheme: string | undefined;
};

function createController(
  initialProps: MonacoEditorProps,
  fallbackLoader: NonNullable<MonacoLoader>
): MonacoController {
  const controller: MonacoController = {
    host: null,
    editor: null,
    monaco: null,
    models: createOwnedModels(),
    lastValue: null,
    currentProps: initialProps,
    ref: (node) => {
      const attached = updateImperativeHost(controller, node, () => {
        controller.applyGeneration += 1;
        controller.failed = null;
        disposeEditor(controller, true);
        syncHostRef(controller);
        syncEditorRef(controller);
        syncMonacoRef(controller);
      });

      if (!attached) {
        return;
      }

      scheduleApply(controller);
    },
    scheduled: false,
    disposed: false,
    applyGeneration: 0,
    loadGeneration: 0,
    loadingPromise: null,
    loadingLoader: undefined,
    beforeMounts: new WeakMap(),
    failed: null,
    fallbackLoader,
    monacoSource: null,
    lastHostRef: undefined,
    lastEditorRef: undefined,
    lastMonacoRef: undefined,
    lastOverrideServices: undefined,
    lastOverflowWidgetsDomNode: undefined,
    lastAriaContainerElement: undefined,
    lastOptions: undefined,
    lastTheme: undefined,
  };

  return controller;
}

function scheduleApply(controller: MonacoController) {
  if (
    controller.disposed ||
    controller.host === null ||
    typeof queueMicrotask !== 'function'
  ) {
    return;
  }

  if (controller.scheduled) {
    return;
  }

  controller.scheduled = true;
  queueMicrotask(() => {
    controller.scheduled = false;
    void applyController(controller);
  });
}

function syncHostRef(controller: MonacoController) {
  const nextRef = controller.currentProps.ref;

  if (controller.lastHostRef !== nextRef) {
    setRef(controller.lastHostRef, null);
    controller.lastHostRef = nextRef;
  }

  setRef(controller.lastHostRef, controller.host);
}

function syncEditorRef(controller: MonacoController) {
  const nextRef = controller.currentProps.editorRef;

  if (controller.lastEditorRef !== nextRef) {
    setRef(controller.lastEditorRef, null);
    controller.lastEditorRef = nextRef;
  }

  setRef(controller.lastEditorRef, controller.editor);
}

function syncMonacoRef(controller: MonacoController) {
  const nextRef = controller.currentProps.monacoRef;

  if (controller.lastMonacoRef !== nextRef) {
    setRef(controller.lastMonacoRef, null);
    controller.lastMonacoRef = nextRef;
  }

  setRef(controller.lastMonacoRef, controller.monaco);
}

function resolveUri(
  monaco: MonacoNamespace,
  path: MonacoEditorProps['path']
): MonacoUri | undefined {
  if (typeof path === 'string') {
    return monaco.Uri.parse(path);
  }

  return path ?? undefined;
}

/** The model the props ask for, and whether this call created it. */
function resolveModel(
  controller: MonacoController,
  monaco: MonacoNamespace
): { model: MonacoTextModel | null; created: boolean } {
  const { model, value, defaultValue, language, path } =
    controller.currentProps;

  saveShownViewState(controller.models, controller.editor);

  if (model !== undefined) {
    controller.models.shown = null;
    return { model, created: false };
  }

  const uri = resolveUri(monaco, path);
  const created = showOwnedModel(controller.models, monaco, uri, () =>
    monaco.editor.createModel(value ?? defaultValue ?? '', language, uri)
  );
  const owned = controller.models.shown!;

  // `value` is written only when it changes. A path change alone must not
  // replace text, as the value may still be the one of the file just left.
  const previous = controller.lastValue;
  controller.lastValue = { value };
  const changed = previous !== null && previous.value !== value;

  if (created) {
    const carried = previous !== null && !changed && typeof value === 'string';
    if (carried || (value ?? defaultValue) === undefined) {
      markPlaceholder(owned);
    }
    return { model: owned, created };
  }

  if (language && owned.getLanguageId() !== language) {
    monaco.editor.setModelLanguage(owned, language);
  }

  // A model that is not attached yet takes its value before it is, so editor
  // change listeners never report one file's text for another.
  if (changed && typeof value === 'string') {
    const viewState =
      controller.editor?.getModel() === owned
        ? controller.editor.saveViewState()
        : null;
    writeValue(owned, value);
    if (viewState) {
      controller.editor?.restoreViewState(viewState);
    }
  }

  return { model: owned, created };
}

function getCreateOnlyNodes(options: MonacoEditorOptions | undefined) {
  return {
    overflowWidgetsDomNode: options?.overflowWidgetsDomNode,
    ariaContainerElement: options?.ariaContainerElement,
  };
}

function buildCreateOptions(
  controller: MonacoController,
  model: MonacoTextModel | null
): Monaco.editor.IStandaloneEditorConstructionOptions {
  return {
    ...controller.currentProps.options,
    model,
  };
}

function buildUpdateOptions(
  options: MonacoEditorOptions | undefined
): Monaco.editor.IEditorOptions & Monaco.editor.IGlobalEditorOptions {
  if (!options) {
    return {};
  }

  const {
    ariaContainerElement: _ariaContainerElement,
    dimension: _dimension,
    overflowWidgetsDomNode: _overflowWidgetsDomNode,
    ...rest
  } = options;

  return rest;
}

function notifyError(handler: MonacoErrorHandler, error: unknown) {
  if (handler) {
    handler(error);
    return;
  }

  Promise.resolve().then(() => {
    throw error;
  });
}

/** Renders that happen while `beforeMount` is pending wait for the same call. */
function runBeforeMount(
  controller: MonacoController,
  monaco: MonacoNamespace
): Promise<void> | undefined {
  const beforeMount: MonacoBeforeMount = controller.currentProps.beforeMount;
  if (!beforeMount) return;

  let pending = controller.beforeMounts.get(monaco);
  if (!pending) {
    pending = (async () => {
      await beforeMount(monaco);
    })();
    controller.beforeMounts.set(monaco, pending);
    pending.catch(() => controller.beforeMounts.delete(monaco));
  }
  return pending;
}

function runMountHandler(
  handler: MonacoMountHandler,
  controller: MonacoController
) {
  if (!handler || controller.editor === null || controller.monaco === null) {
    return;
  }

  handler(controller.editor, controller.monaco);
}

function isApplyCurrent(
  controller: MonacoController,
  monaco: MonacoNamespace,
  generation: number
) {
  return (
    !controller.disposed &&
    controller.host !== null &&
    controller.monaco === monaco &&
    controller.applyGeneration === generation
  );
}

function disposeEditor(
  controller: MonacoController,
  clearMonaco: boolean,
  preserveOwnedModels = false
) {
  if (controller.editor !== null) {
    saveShownViewState(controller.models, controller.editor);
    runMountHandler(controller.currentProps.onUnmount, controller);
    controller.editor.dispose();
    controller.editor = null;
  }

  syncEditorRef(controller);
  if (!preserveOwnedModels) {
    releaseAll(controller.models);
    controller.lastValue = null;
  }
  controller.lastOverrideServices = undefined;
  controller.lastOverflowWidgetsDomNode = undefined;
  controller.lastAriaContainerElement = undefined;
  controller.lastOptions = undefined;
  controller.lastTheme = undefined;

  if (clearMonaco) {
    controller.monaco = null;
    controller.monacoSource = null;
    syncMonacoRef(controller);
  }
}

function needsEditorRecreate(controller: MonacoController) {
  const { options, overrideServices } = controller.currentProps;
  const { overflowWidgetsDomNode, ariaContainerElement } =
    getCreateOnlyNodes(options);

  return (
    controller.editor === null ||
    controller.lastOverrideServices !== overrideServices ||
    controller.lastOverflowWidgetsDomNode !== overflowWidgetsDomNode ||
    controller.lastAriaContainerElement !== ariaContainerElement
  );
}

function restoreShownViewState(
  controller: MonacoController,
  model: MonacoTextModel | null
) {
  if (model !== controller.models.shown) return;
  const viewState = shownViewState(controller.models);
  if (viewState) controller.editor?.restoreViewState(viewState);
}

async function ensureEditor(
  controller: MonacoController,
  monaco: MonacoNamespace,
  generation: number
) {
  const shouldRecreate = needsEditorRecreate(controller);

  if (!shouldRecreate && controller.editor !== null) {
    let model: MonacoTextModel | null;
    try {
      model = resolveModel(controller, monaco).model;
    } catch (error) {
      // The previous file must not pass for the one that was asked for.
      controller.editor.setModel(null);
      throw error;
    }

    if (controller.editor.getModel() !== model) {
      controller.editor.setModel(model);
      restoreShownViewState(controller, model);
    }

    return;
  }

  disposeEditor(controller, false, true);

  await runBeforeMount(controller, monaco);

  if (!isApplyCurrent(controller, monaco, generation)) {
    return;
  }

  // The next editor gets its own `beforeMount` call.
  controller.beforeMounts.delete(monaco);

  const { model, created } = resolveModel(controller, monaco);

  if (controller.currentProps.theme) {
    monaco.editor.setTheme(controller.currentProps.theme);
  }

  let nextEditor: MonacoEditorInstance;
  try {
    nextEditor = monaco.editor.create(
      controller.host as HTMLDivElement,
      buildCreateOptions(controller, model),
      controller.currentProps.overrideServices
    );
  } catch (error) {
    // A model kept from before may hold unsaved text.
    if (created) releaseShown(controller.models);
    throw error;
  }

  controller.editor = nextEditor;
  controller.lastOverrideServices = controller.currentProps.overrideServices;
  controller.lastOverflowWidgetsDomNode =
    controller.currentProps.options?.overflowWidgetsDomNode;
  controller.lastAriaContainerElement =
    controller.currentProps.options?.ariaContainerElement;
  controller.lastOptions = controller.currentProps.options;
  controller.lastTheme = controller.currentProps.theme;
  restoreShownViewState(controller, model);
  syncEditorRef(controller);
  runMountHandler(controller.currentProps.onMount, controller);
}

function applyEditorUpdates(
  controller: MonacoController,
  monaco: MonacoNamespace
) {
  if (controller.editor === null) {
    return;
  }

  const { options, theme } = controller.currentProps;

  if (controller.lastOptions !== options) {
    controller.editor.updateOptions(buildUpdateOptions(options));
    controller.lastOptions = options;
  }

  if (options?.dimension) {
    controller.editor.layout(options.dimension);
  }

  if (theme && controller.lastTheme !== theme) {
    monaco.editor.setTheme(theme);
    controller.lastTheme = theme;
  }
}

/**
 * An inline `loadMonaco` is a new function on every render, so loaders with the
 * same source are one loader.
 */
function isSameLoader(first: MonacoLoader, second: MonacoLoader) {
  return first === second || String(first) === String(second);
}

function readAttempt(props: MonacoEditorProps): Attempt {
  return {
    monaco: props.monaco,
    loader: props.loadMonaco,
    path: props.path?.toString(),
    model: props.model,
    value: props.value,
    defaultValue: props.defaultValue,
    language: props.language,
  };
}

function hasFailed(controller: MonacoController, next: Attempt) {
  const failed = controller.failed;
  return (
    failed !== null &&
    failed.monaco === next.monaco &&
    isSameLoader(failed.loader, next.loader) &&
    failed.path === next.path &&
    failed.model === next.model &&
    failed.value === next.value &&
    failed.defaultValue === next.defaultValue &&
    failed.language === next.language
  );
}

function startLoadingMonaco(
  controller: MonacoController,
  loader: MonacoLoader
) {
  const load = loader ?? controller.fallbackLoader;

  if (
    controller.loadingPromise &&
    isSameLoader(controller.loadingLoader, load)
  ) {
    return;
  }

  if (hasFailed(controller, readAttempt(controller.currentProps))) {
    return;
  }

  const generation = ++controller.loadGeneration;
  controller.loadingLoader = load;
  controller.loadingPromise = Promise.resolve()
    .then(load)
    .then(
      (monaco) => {
        if (
          controller.disposed ||
          controller.loadGeneration !== generation ||
          controller.currentProps.monaco !== undefined
        ) {
          return;
        }

        controller.loadingPromise = null;
        controller.failed = null;
        controller.monaco = monaco;
        controller.monacoSource = 'loaded';
        syncMonacoRef(controller);
        scheduleApply(controller);
      },
      (error) => {
        if (!controller.disposed && controller.loadGeneration === generation) {
          controller.loadingPromise = null;
          controller.failed = readAttempt(controller.currentProps);
          notifyError(controller.currentProps.onError, error);
        }
      }
    );
}

async function applyController(controller: MonacoController) {
  if (controller.disposed || controller.host === null) {
    return;
  }

  const generation = ++controller.applyGeneration;

  syncHostRef(controller);

  if (controller.currentProps.monaco) {
    if (
      controller.monaco !== controller.currentProps.monaco ||
      controller.monacoSource !== 'provided'
    ) {
      controller.loadGeneration += 1;
      controller.loadingPromise = null;
      disposeEditor(controller, true);
      controller.monaco = controller.currentProps.monaco;
      controller.monacoSource = 'provided';
      syncMonacoRef(controller);
    }
  } else if (controller.monacoSource === 'provided') {
    disposeEditor(controller, true);
    startLoadingMonaco(controller, controller.currentProps.loadMonaco);
    return;
  } else if (controller.monaco === null) {
    startLoadingMonaco(controller, controller.currentProps.loadMonaco);
    return;
  }

  const monaco = controller.monaco;

  if (monaco === null) {
    return;
  }

  const attempt = readAttempt(controller.currentProps);

  try {
    if (!hasFailed(controller, attempt)) {
      try {
        await ensureEditor(controller, monaco, generation);
      } catch (error) {
        if (isApplyCurrent(controller, monaco, generation)) {
          controller.failed = attempt;
        }
        throw error;
      }
      if (isApplyCurrent(controller, monaco, generation)) {
        controller.failed = null;
      }
    }

    if (!isApplyCurrent(controller, monaco, generation)) {
      return;
    }

    applyEditorUpdates(controller, monaco);
  } catch (error) {
    if (isApplyCurrent(controller, monaco, generation)) {
      notifyError(controller.currentProps.onError, error);
    }
  }
}

/**
 * Monaco wrapper that keeps the Askr surface thin and forwards real Monaco
 * models, options, and lifecycle access instead of recreating Monaco's API.
 */
export function renderMonacoEditor(
  props: MonacoEditorProps,
  fallbackLoader: NonNullable<MonacoLoader>
): JSX.Element {
  const controllerState = state(createController(props, fallbackLoader));
  const controller = controllerState();
  controller.currentProps = props;
  controller.disposed = false;

  task(() => {
    return () => {
      controller.disposed = true;
      controller.host = null;
      controller.applyGeneration += 1;
      controller.loadGeneration += 1;
      controller.loadingPromise = null;
      disposeEditor(controller, true);
      syncHostRef(controller);
      syncEditorRef(controller);
      syncMonacoRef(controller);
    };
  });

  scheduleApply(controller);

  const hasAccessibleLabel =
    typeof props['aria-label'] === 'string' || props['aria-labelledby'] != null;

  const {
    beforeMount: _beforeMount,
    defaultValue: _defaultValue,
    editorRef: _editorRef,
    language: _language,
    loadMonaco: _loadMonaco,
    model: _model,
    monaco: _monaco,
    monacoRef: _monacoRef,
    onError: _onError,
    onMount: _onMount,
    onUnmount: _onUnmount,
    options: _options,
    overrideServices: _overrideServices,
    path: _path,
    ref: _ref,
    theme: _theme,
    value: _value,
    ...hostProps
  } = props;

  return (
    <div
      {...hostProps}
      ref={controller.ref}
      role={props.role ?? (hasAccessibleLabel ? 'region' : undefined)}
      imperativeChildren
      data-askr-monaco-editor
    />
  );
}
