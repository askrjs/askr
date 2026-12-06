/** The browser evaluation and handle operations needed from Playwright Page or Frame. */
export interface WebMcpTestPage {
  evaluate<TResult, TArg>(
    run: (argument: TArg) => TResult | Promise<TResult>,
    argument: TArg
  ): Promise<TResult>;
  evaluateHandle<THandle, TArg>(
    run: (argument: TArg) => THandle,
    argument: TArg
  ): Promise<{
    evaluate<TResult>(
      run: (handle: THandle) => TResult | Promise<TResult>
    ): Promise<TResult>;
    dispose(): Promise<void>;
  }>;
}

/** A serializable snapshot of the metadata the browser exposed for a tool. */
export interface WebMcpTestTool {
  readonly name: string;
  readonly description: string;
  readonly title: string;
  readonly inputSchema: {
    readonly properties?: Readonly<Record<string, unknown>>;
  } | null;
  readonly outputSchema: object | null;
  readonly annotations: object | null;
}

/** Compare native form controls with the parameters the browser exposes. */
export interface WebMcpFormInspection {
  readonly name: string | null;
  readonly status:
    | 'unsupported'
    | 'missing-metadata'
    | 'ambiguous'
    | 'not-discovered'
    | 'discovered';
  readonly missingAttributes: readonly ('toolname' | 'tooldescription')[];
  readonly parameters: readonly string[];
  readonly fields: readonly {
    readonly name: string;
    readonly control: string;
    readonly status:
      | 'hidden'
      | 'disabled'
      | 'unnamed'
      | 'unverified'
      | 'exposed'
      | 'not-exposed';
  }[];
}

/** Drive genuine, document-local WebMCP discovery and invocation in browser tests. */
export interface WebMcpBrowserTest {
  list(): Promise<readonly WebMcpTestTool[]>;
  inspectForm(selector: string): Promise<WebMcpFormInspection>;
  /** Resolve with the decoded result, or undefined when the tool navigates. */
  invoke(
    name: string,
    input?: object,
    options?: { readonly signal?: AbortSignal }
  ): Promise<unknown>;
}

type NativeTool = WebMcpTestTool & {
  source?: Window | null;
  window?: Window | null;
};
type NativeDocument = Document & {
  modelContext?: {
    getTools(): Promise<NativeTool[]>;
    executeTool(
      tool: NativeTool,
      input: object,
      options: { signal: AbortSignal }
    ): Promise<string | null>;
  };
};

/** Test agent discovery, reviewed submission, and cancellation in a Playwright Page or Frame. */
export function webMcpBrowser(page: WebMcpTestPage): WebMcpBrowserTest {
  // Playwright serializes these callbacks. Keep their runtime dependencies in the page.
  const snapshot = (selector?: string) =>
    page.evaluate(async (selector) => {
      const context = (document as NativeDocument).modelContext;
      const supported = typeof context?.getTools === 'function';
      const tools = supported
        ? (await context.getTools())
            .filter((tool) => (tool.source ?? tool.window) === window)
            .map(
              ({
                name,
                description,
                title,
                inputSchema,
                outputSchema,
                annotations,
              }) => ({
                name,
                description,
                title,
                inputSchema: inputSchema ?? null,
                outputSchema: outputSchema ?? null,
                annotations: annotations ?? null,
              })
            )
        : [];
      if (selector === undefined) return { supported, tools };

      const matches = document.querySelectorAll(selector);
      const form = matches[0];
      if (matches.length !== 1 || !(form instanceof HTMLFormElement)) {
        throw new Error(
          `WebMCP form selector ${JSON.stringify(selector)} must match exactly one form.`
        );
      }
      const name = form.getAttribute('toolname')?.trim() || null;
      const description = form.getAttribute('tooldescription')?.trim();
      const missingAttributes: WebMcpFormInspection['missingAttributes'][number][] =
        [];
      if (!name) missingAttributes.push('toolname');
      if (!description) missingAttributes.push('tooldescription');
      const ambiguous =
        name !== null &&
        Array.from(document.forms).some(
          (other) =>
            other !== form &&
            other.getAttribute('toolname')?.trim() === name &&
            other.getAttribute('tooldescription')?.trim()
        );
      const tool =
        !ambiguous && !missingAttributes.length
          ? tools.find(
              (entry) =>
                entry.name === name && entry.description.trim() === description
            )
          : undefined;
      const parameters = Object.keys(
        tool?.inputSchema?.properties ?? {}
      ).sort();
      const parameterNames = new Set(parameters);
      const fields: WebMcpFormInspection['fields'][number][] = [];
      for (const field of Array.from(form.elements)) {
        if (
          !(
            field instanceof HTMLInputElement ||
            field instanceof HTMLSelectElement ||
            field instanceof HTMLTextAreaElement
          )
        )
          continue;
        if (
          field instanceof HTMLInputElement &&
          ['button', 'image', 'reset', 'submit'].includes(field.type)
        )
          continue;
        let status: WebMcpFormInspection['fields'][number]['status'];
        if (field.type === 'hidden') status = 'hidden';
        else if (field.matches(':disabled')) status = 'disabled';
        else if (!field.name) status = 'unnamed';
        else if (!tool) status = 'unverified';
        else
          status = parameterNames.has(field.name) ? 'exposed' : 'not-exposed';
        fields.push({ name: field.name, control: field.type, status });
      }
      const inspection: WebMcpFormInspection = {
        name,
        missingAttributes,
        parameters,
        fields,
        status: !supported
          ? 'unsupported'
          : missingAttributes.length
            ? 'missing-metadata'
            : ambiguous
              ? 'ambiguous'
              : tool
                ? 'discovered'
                : 'not-discovered',
      };
      return { supported, tools, inspection };
    }, selector);

  return {
    async list() {
      const { supported, tools } = await snapshot();
      if (!supported)
        throw new Error(
          'WebMCP is unavailable in this document. Use a supported Chromium build with WebMCP testing enabled on a secure origin.'
        );
      return tools;
    },
    async inspectForm(selector) {
      const { inspection } = await snapshot(selector);
      return inspection!;
    },
    async invoke(name, input = {}, { signal } = {}) {
      signal?.throwIfAborted();
      const task = await page.evaluateHandle(
        ({ name, input }) => {
          const controller = new AbortController();
          const result = (async () => {
            const context = (document as NativeDocument).modelContext;
            if (
              typeof context?.getTools !== 'function' ||
              typeof context.executeTool !== 'function'
            ) {
              throw new Error(
                'WebMCP invocation is unavailable in this document. Use a supported Chromium build with WebMCP testing enabled on a secure origin.'
              );
            }
            const tools = await context.getTools();
            controller.signal.throwIfAborted();
            const tool = tools.find(
              (entry) =>
                entry.name === name && (entry.source ?? entry.window) === window
            );
            if (!tool)
              throw new Error(
                `WebMCP tool ${JSON.stringify(name)} is not discoverable in this document.`
              );
            const reply = await context.executeTool(tool, input, {
              signal: controller.signal,
            });
            return reply === null ? undefined : (JSON.parse(reply) as unknown);
          })();
          void result.catch(() => undefined);
          return { controller, result };
        },
        { name, input }
      );
      const abort = () => {
        void task
          .evaluate(({ controller }) => controller.abort())
          .catch(() => undefined);
      };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      try {
        const result = await task.evaluate(({ result }) => result);
        signal?.throwIfAborted();
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        throw error;
      } finally {
        signal?.removeEventListener('abort', abort);
        await task.dispose().catch(() => undefined);
      }
    },
  };
}
