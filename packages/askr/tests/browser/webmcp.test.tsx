import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { page } from 'vite-plus/test/browser/context';
import { state } from '@askrjs/askr';
import { createSPA, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import { flush } from '@askrjs/askr/testing';
import { defineWebMcpTool, webMcpTool } from '@askrjs/askr/webmcp';
import { schema } from '@askrjs/schema';
import { hydrateWebMcpActionScenario } from '../../test-utils/playwright-app/src/scenarios/webmcp-action';
import { deferredPromise } from '../../test-utils/promise';
import {
  mountWebMcpInventoryScenario,
  InventoryPage,
} from '../../test-utils/playwright-app/src/scenarios/webmcp-inventory';
import { setBrowserLocation } from './_helpers';

type DiscoveredTool = {
  name: string;
  title: string;
  inputSchema: { properties?: Record<string, object> };
  outputSchema?: object;
  annotations?: { readOnlyHint?: boolean };
};

function modelContext() {
  const context = (
    document as Document & {
      modelContext?: {
        getTools(): Promise<DiscoveredTool[]>;
        executeTool(
          tool: DiscoveredTool,
          input: object,
          options?: { signal: AbortSignal }
        ): Promise<string>;
      };
    }
  ).modelContext;
  if (!context) throw new Error('Chromium WebMCP launch flags are required');
  return context;
}

async function findTool(name: string): Promise<DiscoveredTool> {
  const find = async () =>
    (await modelContext().getTools()).find((tool) => tool.name === name);
  await expect.poll(find).toBeDefined();
  return (await find())!;
}

function root(): HTMLElement {
  return document.getElementById('root')!;
}

test('should submit the inventory form through its ordinary UI', async () => {
  setBrowserLocation('/webmcp/inventory');
  await mountWebMcpInventoryScenario(root());
  await page.getByRole('textbox', { name: 'Search term' }).fill('canvas');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect
    .element(page.getByRole('list', { name: 'Search results' }))
    .toHaveTextContent('Canvas tent');
});

test.describe.skipIf(!navigator.userAgent.includes('Chrome/'))(
  'native Chromium WebMCP',
  () => {
    test('should discover and invoke inventory tools and remove both after navigation', async () => {
      setBrowserLocation('/webmcp/inventory');
      await mountWebMcpInventoryScenario(root());
      const search = await findTool('search_inventory');
      const form = await findTool('fill_inventory_search');
      expect(search.title).toBe('Search inventory');
      expect(search.annotations?.readOnlyHint).toBe(true);
      expect(search.inputSchema.properties?.query).toMatchObject({
        type: 'string',
        minLength: 1,
      });
      expect(search.outputSchema).toMatchObject({
        type: 'object',
        properties: { items: { type: 'array' } },
      });
      expect(form.inputSchema.properties?.query).toMatchObject({
        description: 'Part of an item name',
      });
      await expect(
        modelContext().executeTool(search, { query: 'compass' })
      ).resolves.toBe('{"items":["Brass compass"]}');
      const results = page.getByRole('list', { name: 'Search results' });
      await expect.element(results).toHaveTextContent('Brass compass');

      const pending = modelContext().executeTool(form, { query: 'canvas' });
      void pending.catch(() => {});
      await expect
        .element(page.getByRole('textbox', { name: 'Search term' }))
        .toHaveValue('canvas');
      await expect.element(results).toHaveTextContent('Brass compass');
      await page.getByRole('button', { name: 'Search' }).click();
      await expect(pending).resolves.toBe('{"items":["Canvas tent"]}');
      await expect.element(results).toHaveTextContent('Canvas tent');

      await page
        .getByRole('checkbox', { name: 'Automatically submit agent searches' })
        .click();
      expect(root().querySelector('form')?.getAttribute('toolautosubmit')).toBe(
        ''
      );
      await expect(
        modelContext().executeTool(await findTool(form.name), {
          query: 'stove',
        })
      ).resolves.toBe('{"items":["Camping stove"]}');
      await expect.element(results).toHaveTextContent('Camping stove');
      await page
        .getByRole('checkbox', { name: 'Automatically submit agent searches' })
        .click();
      expect(root().querySelector('form')?.hasAttribute('toolautosubmit')).toBe(
        false
      );

      await page.getByRole('link', { name: 'About this demo' }).click();
      await expect
        .element(page.getByRole('heading', { name: 'About inventory search' }))
        .toBeVisible();
      await expect
        .poll(async () =>
          (await modelContext().getTools()).filter(
            ({ name }) => name === search.name || name === form.name
          )
        )
        .toEqual([]);

      await page.getByRole('link', { name: 'Back to inventory' }).click();
      await expect(
        modelContext().executeTool(await findTool(search.name), {
          query: 'tent',
        })
      ).resolves.toBe('{"items":["Canvas tent"]}');
    });

    test('should register after hydration and keep declarative form markup and updates', async () => {
      setBrowserLocation('/webmcp/inventory');
      const registry = createRouteRegistry(() =>
        route('/webmcp/inventory', InventoryPage)
      );
      root().innerHTML = renderToString({ url: '/webmcp/inventory', registry });
      const form = root().querySelector('form');
      expect(form?.getAttribute('toolname')).toBe('fill_inventory_search');
      await findTool('fill_inventory_search');
      expect(
        (await modelContext().getTools()).some(
          ({ name }) => name === 'search_inventory'
        )
      ).toBe(false);
      await hydrateSPA({ root: root(), registry });
      expect(root().querySelector('form')).toBe(form);
      await expect(
        modelContext().executeTool(await findTool('search_inventory'), {
          query: 'compass',
        })
      ).resolves.toBe('{"items":["Brass compass"]}');
    });

    test('should keep ActionForm post data while exposing only visible control parameters', async () => {
      setBrowserLocation('/webmcp/action');
      const submissions = vi.fn();
      await hydrateWebMcpActionScenario(root(), submissions);
      const tool = await findTool('write_note');
      expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual([
        'area',
        'note',
      ]);
      expect(tool.inputSchema.properties?.note).toMatchObject({
        description: 'Inventory note text',
      });
      expect(tool.inputSchema.properties?.area).toMatchObject({
        description: 'Area of the warehouse',
      });
      const pending = modelContext().executeTool(tool, {
        note: 'Count compasses',
        area: 'west',
      });
      void pending.catch(() => {});
      await expect
        .element(page.getByRole('textbox', { name: 'Note' }))
        .toHaveValue('Count compasses');
      expect(submissions).not.toHaveBeenCalled();
      await page.getByRole('button', { name: 'Save note' }).click();
      await expect(pending).resolves.toBe('{"received":true}');
      expect(submissions).toHaveBeenCalledExactlyOnceWith('post', {
        _askr_action: 'save-inventory-note',
        _csrf: 'signed-csrf-token',
        note: 'Count compasses',
        area: 'west',
      });
    });

    test('should keep the first duplicate registration and cancel a native invocation when disabled', async () => {
      const diagnostic = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      onTestFinished(() => diagnostic.mockRestore());
      const tool = defineWebMcpTool({
        name: 'duplicate_tool',
        description: 'Wait for the inventory result.',
        input: schema.object({}),
      });
      const work = deferredPromise<string>();
      const started = deferredPromise<AbortSignal>();
      const secondExecute = vi.fn(() => 'second');
      function First() {
        const enabled = state(true);
        webMcpTool(
          tool,
          (_input, { signal }) => {
            started.resolve(signal);
            return work.promise;
          },
          { enabled: enabled() }
        );
        return <button onClick={() => enabled.set(false)}>Disable tool</button>;
      }
      function Second() {
        webMcpTool(tool, secondExecute);
        return <p>Second owner</p>;
      }
      setBrowserLocation('/webmcp/duplicate');
      const registry = createRouteRegistry(() =>
        route('/webmcp/duplicate', () => (
          <>
            <First />
            <Second />
          </>
        ))
      );
      await createSPA({ root: root(), registry });
      flush();
      await expect.poll(() => diagnostic.mock.calls.length).toBe(1);
      expect(diagnostic).toHaveBeenCalledWith(
        expect.stringContaining('duplicate_tool'),
        expect.anything()
      );
      const pending = modelContext().executeTool(await findTool(tool.name), {});
      void pending.catch(() => {});
      const signal = await started.promise;
      expect(signal.aborted).toBe(false);
      await page.getByRole('button', { name: 'Disable tool' }).click();
      await expect(pending).rejects.toBeDefined();
      expect(signal.aborted).toBe(true);
      work.resolve('late');
      expect(secondExecute).not.toHaveBeenCalled();
      await expect
        .poll(async () =>
          (await modelContext().getTools()).some(
            ({ name }) => name === tool.name
          )
        )
        .toBe(false);
    });

    test('should transfer a tool name when the incoming owner renders before the outgoing owner', async () => {
      const tool = defineWebMcpTool({
        name: 'inventory_handoff',
        description: 'Read the current inventory owner.',
        input: schema.object({}),
      });
      function Owner({ name, enabled }: { name: string; enabled: boolean }) {
        webMcpTool(tool, () => ({ owner: name }), { enabled });
        return (
          <p>
            {name}: {String(enabled)}
          </p>
        );
      }
      function App() {
        const [transferred, transfer] = state(false);
        return (
          <>
            <button onClick={() => transfer(true)}>Transfer inventory</button>
            <Owner name="new" enabled={transferred()} />
            <Owner name="old" enabled={!transferred()} />
          </>
        );
      }
      setBrowserLocation('/webmcp/handoff');
      const registry = createRouteRegistry(() => route('/webmcp/handoff', App));
      await createSPA({ root: root(), registry });
      await expect(
        modelContext().executeTool(await findTool(tool.name), {})
      ).resolves.toBe('{"owner":"old"}');

      await page.getByRole('button', { name: 'Transfer inventory' }).click();
      expect(root().textContent).toContain('new: true');
      expect(root().textContent).toContain('old: false');
      const registrations = (await modelContext().getTools()).filter(
        ({ name }) => name === tool.name
      );
      expect(registrations).toHaveLength(1);
      await expect(
        modelContext().executeTool(registrations[0]!, {})
      ).resolves.toBe('{"owner":"new"}');
    });

    test('should reject an output array whose inherited serializer changes its validated shape', async () => {
      const integers = schema.array(schema.integer());
      const tool = defineWebMcpTool({
        name: 'inventory_counts',
        description: 'Read counts by aisle.',
        input: schema.object({}),
        output: schema.raw(integers.jsonSchema, (value) => {
          const result = integers.safeParse(value);
          return result.success
            ? { success: true, data: value as number[] }
            : result;
        }),
      });
      class Counts extends Array<number> {
        toJSON() {
          return { available: this.length };
        }
      }
      function App() {
        webMcpTool(tool, () => Counts.of(16, 24));
        return null;
      }
      setBrowserLocation('/webmcp/counts');
      const registry = createRouteRegistry(() => route('/webmcp/counts', App));
      await createSPA({ root: root(), registry });
      const discovered = await findTool(tool.name);
      expect(discovered.outputSchema).toMatchObject({ type: 'array' });
      await expect(
        modelContext().executeTool(discovered, {})
      ).rejects.toHaveProperty('name', 'OperationError');
    });

    test('should return plain JSON objects created in a same-origin iframe', async () => {
      const iframe = document.body.appendChild(
        document.createElement('iframe')
      );
      onTestFinished(() => iframe.remove());
      const realm = iframe.contentWindow as Window & typeof globalThis;
      const result: unknown = realm.JSON.parse('{"stock":{"available":16}}');
      const tool = defineWebMcpTool({
        name: 'iframe_inventory',
        description: 'Read stock from the inventory iframe.',
        input: schema.object({}),
      });
      function App() {
        webMcpTool(tool, () => result);
        return null;
      }
      setBrowserLocation('/webmcp/iframe-stock');
      const registry = createRouteRegistry(() =>
        route('/webmcp/iframe-stock', App)
      );
      await createSPA({ root: root(), registry });
      await expect(
        modelContext().executeTool(await findTool(tool.name), {})
      ).resolves.toBe('{"stock":{"available":16}}');
    });
  }
);
