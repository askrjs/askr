import { afterEach, expect, test, vi } from 'vite-plus/test';
import { webMcpBrowser } from '@askrjs/askr/testing';

const agent = webMcpBrowser({
  async evaluate(run, argument) {
    return run(argument);
  },
  async evaluateHandle(run, argument) {
    const handle = run(argument);
    return {
      async evaluate(read) {
        return read(handle);
      },
      async dispose() {},
    };
  },
});

function mockTools(tools: object[]) {
  const executeTool = vi.fn().mockResolvedValue('{"saved":true}');
  Object.defineProperty(document, 'modelContext', {
    configurable: true,
    value: { getTools: async () => tools, executeTool },
  });
  return executeTool;
}

afterEach(() => {
  Reflect.deleteProperty(document, 'modelContext');
  for (const form of Array.from(document.forms)) form.remove();
});

test('should explain missing form metadata and keep field values out of diagnostics', async () => {
  const form = document.body.appendChild(document.createElement('form'));
  form.id = 'edit';
  form.setAttribute('toolname', 'edit');
  form.innerHTML =
    '<input type="hidden" name="_csrf" value="private-token"><input name="title">';
  mockTools([]);
  const report = await agent.inspectForm('#edit');
  expect(report).toEqual({
    name: 'edit',
    status: 'missing-metadata',
    missingAttributes: ['tooldescription'],
    parameters: [],
    fields: [
      { name: '_csrf', control: 'hidden', status: 'hidden' },
      { name: 'title', control: 'text', status: 'unverified' },
    ],
  });
  expect(JSON.stringify(report)).not.toContain('private-token');
});

test('should use the current document and preserve the native tool handle when invoking', async () => {
  class Tool {
    get name() {
      return 'edit';
    }
    get description() {
      return 'Edit a note.';
    }
    get title() {
      return 'Edit';
    }
    get source() {
      return window;
    }
    get inputSchema() {
      return { properties: { title: {} } };
    }
  }
  const tool = new Tool();
  const execute = mockTools([{ name: 'edit', source: {} }, tool]);
  expect(await agent.list()).toEqual([
    {
      name: 'edit',
      title: 'Edit',
      description: 'Edit a note.',
      inputSchema: { properties: { title: {} } },
      outputSchema: null,
      annotations: null,
    },
  ]);
  await expect(agent.invoke('edit', { title: 'Draft' })).resolves.toEqual({
    saved: true,
  });
  expect(execute.mock.calls[0]?.[0]).toBe(tool);
  await expect(agent.invoke('missing')).rejects.toThrow('not discoverable');
});
