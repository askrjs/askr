import { expectAssignable, expectError, expectType } from 'tsd';
import { schema } from '@askrjs/schema';
import { ActionForm, defineAction } from '@askrjs/askr/actions';
import {
  webMcpBrowser,
  type WebMcpBrowserTest,
  type WebMcpFormInspection,
  type WebMcpTestPage,
  type WebMcpTestTool,
} from '@askrjs/askr/testing';
import {
  defineWebMcpTool,
  waitForWebMcpToolsUntil,
  webMcpSubmit,
  webMcpTool,
  type WebMcpSubmitEvent,
  type WebMcpTool,
  type WebMcpToolAnnotations,
  type WebMcpToolContext,
  type WebMcpToolOptions,
  type WebMcpToolStatus,
} from '@askrjs/askr/webmcp';

expectType<boolean>(waitForWebMcpToolsUntil(Promise.resolve(), document));
expectError(waitForWebMcpToolsUntil('ready'));
declare const browserPage: WebMcpTestPage;
const browser = webMcpBrowser(browserPage);
expectType<WebMcpBrowserTest>(browser);
expectType<Promise<readonly WebMcpTestTool[]>>(browser.list());
expectType<Promise<WebMcpFormInspection>>(browser.inspectForm('#search'));
expectType<Promise<unknown>>(
  browser.invoke(
    'search',
    { query: 'compass' },
    { signal: new AbortController().signal }
  )
);
expectError(
  browser.invoke('search', { query: 'compass' }, { signal: 'abort' })
);

const input = schema.object({
  name: schema.string(),
  limit: schema.optional(schema.integer()),
});
const annotations: WebMcpToolAnnotations = { readOnlyHint: true };
const tool = defineWebMcpTool({
  name: 'search',
  description: 'Search inventory.',
  input,
  output: schema.integer(),
  annotations,
});
expectAssignable<WebMcpTool<{ name: string; limit?: number }, number>>(tool);
webMcpTool(tool, ({ name, limit }, context) => {
  expectType<string>(name);
  expectType<number | undefined>(limit);
  expectType<WebMcpToolContext>(context);
  expectType<AbortSignal>(context.signal);
  return name.length;
});
expectError(webMcpTool(tool, () => 'invalid'));
expectError(webMcpTool(tool, async () => 'invalid'));
expectError(webMcpTool(tool, () => 1, { enabled: 'false' }));
const diagnostics: WebMcpToolOptions<number> = {
  onStatusChange(status) {
    expectType<WebMcpToolStatus>(status);
    if (status.status === 'failed') expectType<unknown>(status.error);
  },
  onInvalidInput(issues, { signal }) {
    expectType<string>(issues[0]!.message);
    expectType<AbortSignal>(signal);
    return 0;
  },
};
webMcpTool({
  ...tool,
  ...diagnostics,
  execute({ name }) {
    expectType<string>(name);
    return name.length;
  },
});
expectError(webMcpTool({ ...tool, execute: () => 'invalid' }));
expectError(webMcpTool(tool, () => 1, { onInvalidInput: () => 'invalid' }));
expectError(
  defineWebMcpTool({
    name: 'scalar',
    description: 'Invalid input.',
    input: schema.string(),
  })
);

const withoutOutput = defineWebMcpTool({
  name: 'search_other',
  description: 'Search other inventory.',
  input,
});
webMcpTool(withoutOutput, ({ name }) => ({ name }));

const action = defineAction({ id: 'search-action', input });
<form
  toolname="search_form"
  tooldescription="Prefill a search."
  toolautosubmit={() => false}
  onSubmit={(event) => {
    expectType<WebMcpSubmitEvent>(event);
    expectType<boolean | undefined>(event.agentInvoked);
    event.respondWith?.(Promise.resolve({ found: true }));
  }}
>
  <input toolparamdescription={() => 'Item name'} />
  <select toolparamdescription="Category" />
  <textarea toolparamdescription="Notes" />
</form>;
<ActionForm
  action={action}
  toolname="search_action"
  tooldescription="Prefill a search."
  toolautosubmit
  onSubmit={webMcpSubmit(async (event) => {
    expectType<WebMcpSubmitEvent>(event);
    return { saved: true };
  })}
  onSubmitCapture={(event) => {
    expectType<WebMcpSubmitEvent>(event);
  }}
/>;
expectError(<ActionForm action={action} toolautosubmit="false" />);
expectError(<form toolname={12} />);
expectError(<input toolparamdescription={12} />);
