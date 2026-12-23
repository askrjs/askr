import { afterEach, describe, expect, it } from 'vite-plus/test';
import {
  Accordion,
  AccordionContent,
  AccordionHeader,
  AccordionItem,
  AccordionTrigger,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../../../src';
import { flushUpdates, mount, unmount } from '../../test-utils';

// Compound roots keep their open state and share it through a scope; parts
// placed inside the caller's own elements must still follow it.
describe('compound parts inside plain elements', () => {
  let container: HTMLElement | undefined;

  afterEach(() => {
    unmount(container);
    container = undefined;
  });

  const trigger = () => container!.querySelector('button')!;

  async function press() {
    trigger().click();
    await flushUpdates();
  }

  it('should open and close a Collapsible', async () => {
    container = mount(
      <Collapsible>
        <div>
          <CollapsibleTrigger>Details</CollapsibleTrigger>
          <CollapsibleContent>Hidden text</CollapsibleContent>
        </div>
      </Collapsible>
    );
    expect(container.textContent).not.toContain('Hidden text');

    await press();
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('Hidden text');

    await press();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('Hidden text');
  });

  it('should open and close an Accordion item', async () => {
    container = mount(
      <Accordion collapsible>
        <section>
          <AccordionItem value="one">
            <AccordionHeader>
              <AccordionTrigger>One</AccordionTrigger>
            </AccordionHeader>
            <AccordionContent>First panel</AccordionContent>
          </AccordionItem>
        </section>
      </Accordion>
    );
    await flushUpdates();
    expect(container.textContent).not.toContain('First panel');

    await press();
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('First panel');

    await press();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('First panel');
  });
});
