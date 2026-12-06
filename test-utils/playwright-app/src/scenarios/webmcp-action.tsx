import { ActionForm, defineAction } from '@askrjs/askr/actions';
import { hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToStringSync } from '@askrjs/askr/ssr';
import { webMcpSubmit } from '@askrjs/askr/webmcp';
import { schema } from '@askrjs/schema';
import { createPageRenderEnvelope } from '../../../../src/common/page-render-envelope';

const save = defineAction({
  id: 'save-inventory-note',
  input: schema.object({ note: schema.string() }),
});

export function hydrateWebMcpActionScenario(
  root: HTMLElement,
  onSubmit: (method: string, data: Record<string, FormDataEntryValue>) => void
) {
  function Form() {
    return (
      <ActionForm
        action={save}
        toolname="write_note"
        tooldescription="Prefill an inventory note."
        onSubmit={webMcpSubmit((event) => {
          const form = event.currentTarget as HTMLFormElement;
          onSubmit(form.method, Object.fromEntries(new FormData(form)));
          return { received: true };
        })}
      >
        <label>
          Note
          <textarea
            name="note"
            required
            toolparamdescription="Inventory note text"
          />
        </label>
        <label>
          Area
          <select name="area" toolparamdescription="Area of the warehouse">
            <option value="west">West</option>
          </select>
        </label>
        <button type="submit">Save note</button>
      </ActionForm>
    );
  }
  root.innerHTML = renderToStringSync(
    Form,
    {},
    {
      envelope: createPageRenderEnvelope({
        framework: { csrf: 'signed-csrf-token' },
      }),
    }
  );
  const registry = createRouteRegistry(() =>
    route('/webmcp/action', Form, { actions: [save] })
  );
  return hydrateSPA({ root, registry });
}
