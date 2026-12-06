import type { Issue, ObjectSchema, Schema } from '../peer-types.js';

export {};

/** Ask the owning browser document to wait for application-owned tool setup. */
export declare function waitForWebMcpToolsUntil(
  ready: Promise<unknown>,
  ownerDocument?: Document
): boolean;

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
export declare function defineWebMcpTool<
  TInput extends Record<string, unknown>,
  TOutput = unknown,
>(tool: WebMcpTool<TInput, TOutput>): WebMcpTool<TInput, TOutput>;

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
export declare function webMcpSubmit<TResult>(
  submit: (event: WebMcpSubmitEvent) => TResult
): (event: WebMcpSubmitEvent) => TResult;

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

/** Register an inline tool owned by the calling component. */
export declare function webMcpTool<
  TInput extends Record<string, unknown>,
  TOutput,
>(
  tool: WebMcpTool<TInput, TOutput> &
    WebMcpToolOptions<NoInfer<TOutput>> & {
      readonly execute: Execute<TInput, NoInfer<TOutput>>;
    }
): void;

/** Register a tool after its component commits, until replaced, disabled, or unmounted. */
export declare function webMcpTool<
  TInput extends Record<string, unknown>,
  TOutput,
>(
  tool: WebMcpTool<TInput, TOutput>,
  execute: Execute<TInput, NoInfer<TOutput>>,
  options?: WebMcpToolOptions<NoInfer<TOutput>>
): void;
