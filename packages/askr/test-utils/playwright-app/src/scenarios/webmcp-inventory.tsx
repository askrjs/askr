import { state } from '@askrjs/askr';
import { createSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, Link, route } from '@askrjs/askr/router';
import { defineWebMcpTool, webMcpTool } from '@askrjs/askr/webmcp';
import { schema } from '@askrjs/schema';

const inventory = ['Brass compass', 'Canvas tent', 'Camping stove'];
const searchInventory = defineWebMcpTool({
  name: 'search_inventory',
  title: 'Search inventory',
  description: 'Find inventory items whose names contain a search term.',
  input: schema.object({ query: schema.string({ minLength: 1 }) }),
  output: schema.object({ items: schema.array(schema.string()) }),
  annotations: { readOnlyHint: true },
});

export function InventoryPage() {
  const [items, setItems] = state<string[]>([]);
  const [autoSubmit, setAutoSubmit] = state(false);

  function search(query: string) {
    const term = query.trim().toLowerCase();
    const matches = inventory.filter((item) =>
      item.toLowerCase().includes(term)
    );
    setItems(matches);
    return { items: matches };
  }

  webMcpTool(searchInventory, ({ query }) => search(query));

  return (
    <main>
      <h1>Inventory</h1>
      <form
        toolname="fill_inventory_search"
        tooldescription="Fill in the inventory search form."
        toolautosubmit={autoSubmit}
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget as HTMLFormElement);
          const result = search(String(data.get('query') ?? ''));
          if (event.agentInvoked) event.respondWith?.(Promise.resolve(result));
        }}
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
      <label>
        <input
          type="checkbox"
          checked={autoSubmit}
          onChange={() => setAutoSubmit(!autoSubmit())}
        />
        Automatically submit agent searches
      </label>
      <ul aria-label="Search results">
        {items().map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <Link href="/webmcp/about">About this demo</Link>
    </main>
  );
}

export function mountWebMcpInventoryScenario(root: Element) {
  const registry = createRouteRegistry(() => {
    route('/webmcp/inventory', InventoryPage);
    route('/webmcp/about', () => (
      <main>
        <h1>About inventory search</h1>
        <Link href="/webmcp/inventory">Back to inventory</Link>
      </main>
    ));
  });
  return createSPA({ root, registry });
}
