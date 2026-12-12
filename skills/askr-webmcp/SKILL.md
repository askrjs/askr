---
license: Apache-2.0
name: askr-webmcp
description: Expose Askr page capabilities to browser agents through @askrjs/askr/webmcp or declarative form tools. Use for tool discovery, lifecycle, cancellation and agent form filling. Excludes standalone MCP servers.
---

# Askr WebMCP

Start with the operation already used by the page. Keep ordinary interaction
available in browsers without WebMCP. Choose the narrowest owning component
or layout so navigation removes tools that no longer apply.

## Bad

Expose an inventory search as a form tool, but store the only warehouse
field in `<input type="hidden" name="warehouse" />` behind a custom menu.
The form can submit that value. The agent cannot discover which warehouses
are available or select one through the hidden field.

## Good

Use a named native select or a themed `NativeSelect`. The browser can
discover the choices and the user can review the selected warehouse.

```tsx
export function InventorySearch() {
  return (
    <form action="/inventory" method="get" toolname="search_inventory"
      tooldescription="Find items in one warehouse.">
      <label>Warehouse
        <select name="warehouse" required>
          <option value="">Choose a warehouse</option>
          <option value="east">East</option>
          <option value="west">West</option>
        </select>
      </label>
      <button type="submit">Search</button>
    </form>
  );
}
```

The same tool attributes work on `ActionForm`. Add `toolparamdescription`
when a label needs context. Leave submission to the user unless the
workflow explicitly calls for `toolautosubmit`. In a supporting browser,
use `webMcpBrowser(page)` from `@askrjs/askr/testing` and call
`inspectForm('form[toolname="search_inventory"]')` on the returned helper.
Verify that filling West leaves a draft and Search submits `warehouse=west`.

## Return a structured result

For a question that needs a structured answer, call `webMcpTool` in stable
render order. Give it only the inventory the user can already access.

```tsx
import { webMcpTool } from "@askrjs/askr/webmcp";
import { schema } from "@askrjs/schema";

export function Inventory({ codes }: { codes: string[] }) {
  webMcpTool({
    name: "has_inventory_code",
    description: "Check whether a code appears in the current inventory.",
    input: schema.object({ code: schema.string({ minLength: 1 }) }),
    output: schema.object({ found: schema.boolean() }),
    annotations: { readOnlyHint: true },
    execute({ code }) {
      return { found: codes.includes(code) };
    },
  });
  return <p>{codes.length} inventory codes</p>;
}
```

Use unique names across simultaneously mounted tools. Toggle availability
with `enabled`. Forward the invocation's `signal` to fetch or
`command.submit(input, { signal })`. Return plain JSON. If using
`onInvalidInput`, include its result in the output schema.

For missing tools, check secure context, browser support, and
`onStatusChange` after commit or hydration. Verify that rerendered callbacks
see fresh state, invalid input skips execution, and leaving the route removes
the registration and aborts pending work.
