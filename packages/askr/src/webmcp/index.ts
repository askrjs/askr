import type { Issue, ObjectSchema, Schema } from '@askrjs/schema';
import { anyAbortSignal } from '../common/abort-signal';
import { snapshotJsonTransportValue } from '../common/json-transport';
import { logger } from '../common/logger';
import {
  currentComponent,
  hookSlot,
  onCommit,
  withOwner,
} from '../core/api/hooks';
import { containerOf, type ComponentNode } from '../core/dom/tree';
import { schedule } from '../core/reactive/scheduler';
import { raceAbort } from '../data/shared';
import { beginWebMcpReadiness } from './readiness';

export { waitForWebMcpToolsUntil } from './readiness';

/** Optional metadata forwarded to the browser's WebMCP tool registry. */
export interface WebMcpToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly untrustedContentHint?: boolean;
  readonly consequentialHint?: boolean;
  readonly debugging?: boolean;
}

/** A tool definition with executable schemas and their discovery metadata. */
export interface WebMcpTool<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TOutput = unknown,
> {
  readonly name: string;
  readonly description: string;
  readonly input: ObjectSchema<TInput>;
  readonly title?: string;
  readonly annotations?: WebMcpToolAnnotations;
  readonly output?: Schema<TOutput>;
}

/** Define a reusable tool contract for one or more components. */
export function defineWebMcpTool<
  TInput extends Record<string, unknown>,
  TOutput = unknown,
>(tool: WebMcpTool<TInput, TOutput>): WebMcpTool<TInput, TOutput> {
  if (tool.input.kind !== 'object') {
    throw new TypeError('defineWebMcpTool input must be an object schema.');
  }
  return Object.freeze({
    ...tool,
    annotations: tool.annotations && Object.freeze({ ...tool.annotations }),
  });
}

/** Context for one browser invocation of a registered tool. */
export interface WebMcpToolContext {
  /** Aborts when the browser cancels the call or the registration ends. */
  readonly signal: AbortSignal;
}

/** Preview fields supplied by browsers that support declarative WebMCP. */
export type WebMcpSubmitEvent = SubmitEvent & {
  readonly agentInvoked?: boolean;
  respondWith?(response: Promise<unknown>): void;
};

/** Enhance a submit handler and return its explicit result to a browser agent. */
export function webMcpSubmit<TResult>(
  submit: (event: WebMcpSubmitEvent) => TResult
): (event: WebMcpSubmitEvent) => TResult {
  return (event) => {
    event.preventDefault();
    const result = submit(event);
    if (event.agentInvoked) event.respondWith?.(Promise.resolve(result));
    return result;
  };
}

/** Registration state reported to an optional observer after a client commit. */
export type WebMcpToolStatus =
  | {
      readonly status:
        | 'disabled'
        | 'unsupported'
        | 'registering'
        | 'registered';
    }
  | { readonly status: 'failed'; readonly error: unknown };

/** Options for exposure, diagnostics, and actionable input errors. */
export interface WebMcpToolOptions<TOutput = unknown> {
  readonly enabled?: boolean;
  readonly onStatusChange?: (status: WebMcpToolStatus) => void;
  /** Return a result conforming to the same output schema as a successful call. */
  readonly onInvalidInput?: (
    issues: readonly Issue[],
    context: WebMcpToolContext
  ) => TOutput | PromiseLike<TOutput>;
}

type Execute<TInput, TOutput> = (
  input: TInput,
  context: WebMcpToolContext
) => TOutput | PromiseLike<TOutput>;

type ToolMetadata = Pick<
  WebMcpTool,
  'name' | 'description' | 'title' | 'annotations'
> & {
  inputSchema: object;
  outputSchema?: object;
};

interface ModelContext {
  registerTool(
    tool: ToolMetadata & {
      execute(
        input: unknown,
        options?: { signal?: AbortSignal }
      ): Promise<unknown>;
    },
    options: { signal: AbortSignal }
  ): void | PromiseLike<void>;
}

function validationFailure(
  issues: readonly Issue[],
  subject: string
): TypeError {
  const details = issues.map(({ path, message }) =>
    path.length ? `${path.join('.')}: ${message}` : message
  );
  return new TypeError(
    `[Askr] ${subject} failed validation: ${details.join(', ')}`
  );
}

function metadataKey(metadata: ToolMetadata): string {
  return JSON.stringify(metadata, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return value;
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, record[key]])
    );
  });
}

/** Register an inline tool owned by the calling component. */
export function webMcpTool<TInput extends Record<string, unknown>, TOutput>(
  tool: WebMcpTool<TInput, TOutput> &
    WebMcpToolOptions<NoInfer<TOutput>> & {
      readonly execute: Execute<TInput, NoInfer<TOutput>>;
    }
): void;
/** Register a tool after its component commits, until replaced, disabled, or unmounted. */
export function webMcpTool<TInput extends Record<string, unknown>, TOutput>(
  tool: WebMcpTool<TInput, TOutput>,
  execute: Execute<TInput, NoInfer<TOutput>>,
  options?: WebMcpToolOptions<NoInfer<TOutput>>
): void;
export function webMcpTool<TInput extends Record<string, unknown>, TOutput>(
  tool: WebMcpTool<TInput, TOutput> &
    WebMcpToolOptions<TOutput> & {
      readonly execute?: Execute<TInput, TOutput>;
    },
  execute: Execute<TInput, TOutput> = tool.execute!,
  options: WebMcpToolOptions<TOutput> = tool
): void {
  const instance = currentComponent();
  if (!instance) return;
  const { enabled = true, onInvalidInput, onStatusChange } = options;
  const binding = {
    input: tool.input,
    output: tool.output,
    execute,
    onInvalidInput,
  };
  const slot = hookSlot(instance, 'webMcpTool', () => ({
    binding,
    onStatusChange,
    status: undefined as WebMcpToolStatus['status'] | undefined,
    registration: null as {
      tool: WebMcpTool<TInput, TOutput>;
      document: Document;
      key: string;
      controller: AbortController;
    } | null,
    cleanupAttached: false,
  }));
  if (instance.server) return;

  onCommit(instance, () => {
    slot.binding = binding;
    slot.onStatusChange = onStatusChange;
    const view = instance.view as ComponentNode | null;
    const document = enabled && view ? containerOf(view).ownerDocument : null;
    const previous = slot.registration;
    if (previous?.tool === tool && previous.document === document) return;

    const report = (status: WebMcpToolStatus) => {
      if (instance.disposed || slot.status === status.status) return;
      slot.status = status.status;
      try {
        withOwner(instance, () => slot.onStatusChange?.(status));
      } catch (error) {
        logger.error(
          `[Askr] WebMCP tool "${tool.name}" status observer failed:`,
          error
        );
      }
    };
    const releasePrevious = () => {
      slot.registration = null;
      previous?.controller.abort();
    };
    const reportFailure = (error: unknown) => {
      // A retry that fails the same way is not news on every commit.
      if (slot.status !== 'failed') {
        logger.error(
          `[Askr] WebMCP tool "${tool.name}" registration failed:`,
          error
        );
      }
      report({ status: 'failed', error });
    };
    if (!document) {
      releasePrevious();
      report({ status: 'disabled' });
      return;
    }

    let modelContext: ModelContext | undefined;
    let key: string;
    let metadata: ToolMetadata;
    try {
      modelContext = (document as Document & { modelContext?: ModelContext })
        .modelContext;
      if (typeof modelContext?.registerTool !== 'function') {
        releasePrevious();
        report({ status: 'unsupported' });
        return;
      }
      metadata = {
        name: tool.name,
        description: tool.description,
        title: tool.title,
        annotations: tool.annotations,
        inputSchema: tool.input.jsonSchema,
        outputSchema: tool.output?.jsonSchema,
      };
      key = metadataKey(metadata);
    } catch (error) {
      releasePrevious();
      reportFailure(error);
      return;
    }
    if (previous?.document === document && previous.key === key) {
      previous.tool = tool;
      return;
    }
    releasePrevious();
    if (instance.disposed) return;

    const controller = new AbortController();
    const registrationSignal = controller.signal;
    slot.registration = { tool, document, key, controller };
    if (!slot.cleanupAttached) {
      slot.cleanupAttached = true;
      instance.onCleanup(() => {
        slot.registration?.controller.abort();
        slot.registration = null;
      });
    }

    const ready = beginWebMcpReadiness(document, registrationSignal);
    // A retry stays `failed` until it succeeds, so that an observer that
    // renders the status cannot start another one.
    if (slot.status !== 'failed') report({ status: 'registering' });

    const failed = (error: unknown) => {
      if (registrationSignal.aborted) return;
      controller.abort();
      // The next commit tries again.
      if (slot.registration?.controller === controller) {
        slot.registration = null;
      }
      reportFailure(error);
    };
    const register = () => {
      if (registrationSignal.aborted) return;
      try {
        const result = modelContext.registerTool(
          {
            ...metadata,
            async execute(rawInput, options) {
              let releaseSignal: (() => void) | undefined;
              const signal = options?.signal
                ? anyAbortSignal(
                    [options.signal, registrationSignal],
                    (release) => {
                      releaseSignal = release;
                    }
                  )
                : registrationSignal;
              try {
                signal.throwIfAborted();
                const binding = slot.binding;
                const subject = `WebMCP tool "${tool.name}"`;
                const input = binding.input.safeParse(rawInput);
                signal.throwIfAborted();
                const work = withOwner(instance, () => {
                  if (input.success)
                    return binding.execute(input.data, { signal });
                  if (binding.onInvalidInput)
                    return binding.onInvalidInput(input.issues, { signal });
                  throw validationFailure(input.issues, `${subject} input`);
                });
                const result = await raceAbort(Promise.resolve(work), [signal]);
                signal.throwIfAborted();
                const output = binding.output?.safeParse(result);
                if (output?.success === false) {
                  throw validationFailure(output.issues, `${subject} output`);
                }
                const value = output?.success ? output.data : result;
                const snapshot = snapshotJsonTransportValue(
                  value,
                  `${subject} output`,
                  'Return a JSON value.'
                );
                signal.throwIfAborted();
                return snapshot;
              } finally {
                releaseSignal?.();
              }
            },
          },
          { signal: registrationSignal }
        );
        void Promise.resolve(result).then(() => {
          ready?.();
          if (!registrationSignal.aborted) report({ status: 'registered' });
        }, failed);
      } catch (error) {
        failed(error);
      }
    };
    // Every committed owner releases its old registration before the queued
    // registrations claim names for the new render.
    schedule(
      {
        run: () => withOwner(instance, register),
        cancel() {
          if (
            slot.registration?.controller !== controller ||
            registrationSignal.aborted
          )
            return;
          slot.registration = null;
          failed(new Error('The scheduler dropped the pending registration.'));
        },
      },
      'post'
    );
  });
}
