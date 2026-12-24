import { describe, expect, it } from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../../../../src/components/tooltip';
import { flushUpdates } from '../../test-utils';

describe('tooltip hydration', () => {
  it('should leave one of two default-open tooltips open', async () => {
    const registry = createRouteRegistry(() =>
      route('/', () => (
        <>
          {['one', 'two'].map((name) => (
            <Tooltip key={name} defaultOpen>
              <TooltipTrigger id={name}>{name}</TooltipTrigger>
              <TooltipContent>About {name}</TooltipContent>
            </Tooltip>
          ))}
        </>
      ))
    );
    const root = document.createElement('div');
    document.body.append(root);
    root.innerHTML = renderToString({ url: window.location.href, registry });

    await hydrateSPA({ root, registry });
    for (let index = 0; index < 20; index += 1) await flushUpdates();

    expect(
      [
        ...root.querySelectorAll(
          '[data-slot="tooltip-trigger"][data-state="open"]'
        ),
      ].map((node) => node.id)
    ).toEqual(['two']);

    cleanupApp(root);
    root.remove();
  });
});
