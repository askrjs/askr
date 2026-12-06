import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ActionForm, defineAction } from '@askrjs/askr/actions';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { createStaticGen } from '@askrjs/askr/ssg';
import { defineWebMcpTool, webMcpTool } from '@askrjs/askr/webmcp';
import { schema } from '@askrjs/schema';

test('should preserve declarative tool attributes in static HTML without a browser', async () => {
  const input = schema.object({ query: schema.string() });
  const tool = defineWebMcpTool({
    name: 'inventory',
    description: 'Search inventory.',
    input,
  });
  const action = defineAction({ id: 'inventory-action', input });
  function Inventory() {
    webMcpTool(tool, ({ query }) => ({ query }));
    return (
      <ActionForm
        action={action}
        toolname="inventory_form"
        tooldescription="Search & review"
        toolautosubmit
      >
        <input name="query" toolparamdescription="Search term" />
        <select name="aisle" toolparamdescription="Aisle">
          <option value="1">Aisle 1</option>
        </select>
        <textarea name="note" toolparamdescription="Notes" />
      </ActionForm>
    );
  }
  const outputDir = await mkdtemp(join(tmpdir(), 'askr-webmcp-'));
  try {
    const registry = createRouteRegistry(() => route('/inventory', Inventory));
    await createStaticGen({ registry, outputDir }).generate();
    const html = await readFile(
      join(outputDir, 'inventory', 'index.html'),
      'utf8'
    );
    expect(html).toContain('toolname="inventory_form"');
    expect(html).toContain('tooldescription="Search &amp; review"');
    expect(html).toMatch(/ toolautosubmit[ >]/);
    for (const description of ['Search term', 'Aisle', 'Notes']) {
      expect(html).toContain(`toolparamdescription="${description}"`);
    }
    expect(html).toContain('method="post"');
    expect(html).toContain('name="_askr_action" value="inventory-action"');
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
});
