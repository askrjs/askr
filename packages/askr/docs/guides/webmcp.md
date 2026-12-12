# WebMCP preview

Askr components and layouts can expose tools to browser agents. Forms can let
the browser fill their existing controls, with submission left to the user by
default. These are opt-in features. The rendered UI works in ordinary browsers.

## Try inventory search in Chrome

Open `chrome://flags/#enable-webmcp-testing` in Chrome 159 or later, enable
**WebMCP for testing**, and relaunch Chrome. WebMCP requires a secure context,
such as HTTPS or local loopback. Use the **Application → WebMCP** panel in Chrome
DevTools to inspect the available tools and try their inputs.

From the Askr checkout with dependencies installed, run this command and open
`/webmcp/inventory` on the local URL Vite prints.

```sh
npm run dev -- test-utils/playwright-app --host 127.0.0.1
```

Try `search_inventory` with `{"query":"compass"}`. The imperative tool returns
the matching inventory and updates the results on the page. Try
`fill_inventory_search` to prefill the search box and click **Search** to submit.
Check **Automatically submit agent searches** to try explicit autosubmit. The
**About this demo** link leaves the inventory route, removing both tools.

The [inventory scenario](../../test-utils/playwright-app/src/scenarios/webmcp-inventory.tsx)
uses the same search function for both tools and the form's ordinary submission.
See [Chrome's WebMCP API updates](https://developer.chrome.com/docs/ai/webmcp/updates)
for browser version differences.

## Register a component-owned tool

Install `@askrjs/schema` to author the tool's schemas. Call `webMcpTool()` in
the same order on each render, with the tool definition and its callback
together. The browser gets the schema projections for discovery. Askr
validates the input before invoking your callback and validates the result when
you provide an output schema. Return plain JSON data such as objects, arrays,
strings, finite numbers, booleans, and `null`. Convert values that have custom
serializers to plain data in the callback.

```tsx
import { webMcpTool } from '@askrjs/askr/webmcp';
import { schema } from '@askrjs/schema';

export function Inventory({ codes }: { codes: readonly string[] }) {
  webMcpTool({
    name: 'find_item',
    description: 'Find an item by its inventory code.',
    input: schema.object({ code: schema.string({ minLength: 1 }) }),
    output: schema.object({ found: schema.boolean() }),
    annotations: { readOnlyHint: true },
    execute({ code }, { signal }) {
      signal.throwIfAborted();
      return { found: codes.includes(code) };
    },
  });
  return <p>{codes.length} items in stock</p>;
}
```

Use `defineWebMcpTool()` with `webMcpTool(definition, execute, options)` when
several components share a contract. Give tools that are enabled at the same
time distinct names. Set `enabled: false` to remove a tool while its component
stays mounted. Rerenders update the callback and local validation when discovery
metadata is unchanged. Changing the metadata, disabling the tool, or unmounting
the component ends its registration and aborts its in-flight calls. Forward the
invocation's `signal` to `fetch()` or `command.submit(input, { signal })`.

Askr registers tools after the owning component commits, including during
hydration. Where the browser supports waiting for tool discovery, Askr signals
readiness during startup, async route changes, and registration. A superseded
route releases its readiness signal. For setup your app owns outside the
router, call `waitForWebMcpToolsUntil(ready, ownerDocument)`. Pass a promise
that settles when your setup finishes. The function returns whether the
browser accepted the signal. For local diagnostics, `onStatusChange` receives `disabled`,
`unsupported`, `registering`, `registered`, or `failed` as its `status`. A
`failed` status includes the registration error. The UI remains available in
browsers without WebMCP.

If input fails validation, Askr rejects the invocation. To help agents correct
their request, use `onInvalidInput(issues, { signal })` and return a plain JSON
result with field paths and suitable messages. Include that outcome in your
output schema when one is provided. The tool's `execute` callback runs only for
valid input.

## Expose a form for review

Add the two tool attributes and use named form controls. The browser derives the
input schema from those controls. `toolparamdescription` gives an input,
select, or textarea a description when its label needs more context.
Use a named native `<select>` for choices the agent should fill. A themed
component that renders a native select, such as `NativeSelect` in
`@askrjs/themes`, keeps that choice discoverable. Hidden inputs can still carry
server fields such as CSRF tokens and optimistic version numbers.

Askr UI's built-in Select, RadioGroup, and Slider use hidden inputs for form
submission. Use named native controls when the browser should fill those
values. For a chart, define an explicit read-only tool over the authorized
data or summary the app chooses to share. Interactive chart tools can call
the same selected-view or selection operations the app uses.

```tsx
export function InventorySearchForm() {
  return (
    <form
      action="/inventory"
      method="get"
      toolname="search_inventory_form"
      tooldescription="Find matching inventory items."
    >
      <label>
        Search term
        <input
          name="query"
          required
          toolparamdescription="Part of an item name"
        />
      </label>
      <button type="submit">Search</button>
    </form>
  );
}
```

Use `toolautosubmit` for flows that should submit immediately on agent
invocation. Wrap an existing client-side submit handler with `webMcpSubmit(save)`
and pass it to `onSubmit`. Have `save` return the result you want the agent
to receive. The helper prevents native submission and forwards the
handler's result or promise to the browser for agent-invoked submissions.
Return only fields intended for the agent. For native navigation or POST,
leave the native submit behavior in place. See the
[Chrome declarative API](https://developer.chrome.com/docs/ai/webmcp/declarative-api).

The same attributes work on `ActionForm`. Preserve user review for forms that
write data. Configure permissions on the matched route and its server action,
and keep the existing server validation and CSRF checks in the POST path. For
imperative tools that write data, call the same authorized action or endpoint
the UI uses. Tool annotations describe behavior to the browser. The server
enforces access. See [Declared page actions](./forms.md#declared-page-actions).

## Inspect and test browser discovery

Use `webMcpBrowser(page)` from `@askrjs/askr/testing` in Playwright. Add
`--enable-features=WebMCP,WebMCPTesting` to Chromium's launch arguments for the
test. The helper reads the selected page or frame's actual browser tool list and
invokes the tool using the browser API. Use `inspectForm()` to compare the
reported parameter names with the native controls in a specific form. The
report identifies missing form attributes, duplicate names on forms, and
hidden fields by name and type. Field values are omitted. When discovery
is unavailable, the report identifies the browser status and any controls it
can inspect. See [Chrome's WebMCP DevTools guide](https://developer.chrome.com/docs/devtools/application/webmcp)
for interactive inspection and invocation.

```ts
import { webMcpBrowser } from '@askrjs/askr/testing';
import type { Page } from 'playwright';

export async function reviewInventorySearch(page: Page) {
  await page.goto('/webmcp/inventory');
  const browser = webMcpBrowser(page);
  const form = 'form[toolname="fill_inventory_search"]';
  await page.locator(form).waitFor();
  const inspection = await browser.inspectForm(form);
  if (inspection.status !== 'discovered') throw new Error(inspection.status);

  const pending = browser.invoke('fill_inventory_search', { query: 'compass' });
  void pending.catch(() => undefined);
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLInputElement>('input[name="query"]')?.value ===
      'compass'
  );
  await page.getByRole('button', { name: 'Search' }).click();
  return pending;
}
```

Pass `{ signal }` as the third argument to `invoke()` to cancel the browser
call. The helper uses the actual tool registration in the selected document.
It looks up the name on each call and returns the decoded JSON result.
A tool that causes native navigation resolves with `undefined` when the
browser reports navigation as its result.
