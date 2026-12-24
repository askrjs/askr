import { afterEach, describe, expect, test } from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import {
  Dialog,
  DialogContent,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from '../../../../src/components/dialog';
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownPortal,
  DropdownTrigger,
} from '../../../../src/components/dropdown';
import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarPortal,
  MenubarTrigger,
} from '../../../../src/components/menubar';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectPortal,
  SelectTrigger,
  SelectValue,
} from '../../../../src/components/select';
import {
  Toast,
  ToastHost,
  ToastTitle,
  ToastViewport,
} from '../../../../src/components/toast';
import {
  Tooltip,
  TooltipContent,
  TooltipPortal,
  TooltipTrigger,
} from '../../../../src/components/tooltip';
import { flushUpdates } from '../../test-utils';

const families: Array<[string, () => unknown]> = [
  [
    'dialog',
    () => (
      <Dialog defaultOpen>
        <DialogTrigger>Open</DialogTrigger>
        <DialogPortal>
          <DialogContent>
            <DialogTitle>Title</DialogTitle>
            <input data-field="" />
          </DialogContent>
        </DialogPortal>
      </Dialog>
    ),
  ],
  [
    'dropdown menu',
    () => (
      <Dropdown defaultOpen>
        <DropdownTrigger>Menu</DropdownTrigger>
        <DropdownPortal>
          <DropdownContent>
            <DropdownItem>One</DropdownItem>
          </DropdownContent>
        </DropdownPortal>
      </Dropdown>
    ),
  ],
  [
    'menubar',
    () => (
      <Menubar defaultValue="file">
        <MenubarMenu value="file">
          <MenubarTrigger>File</MenubarTrigger>
          <MenubarPortal>
            <MenubarContent>
              <MenubarItem>New</MenubarItem>
            </MenubarContent>
          </MenubarPortal>
        </MenubarMenu>
      </Menubar>
    ),
  ],
  [
    'select',
    () => (
      <Select defaultOpen defaultValue="a">
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectPortal>
          <SelectContent>
            <SelectItem value="a">Alpha</SelectItem>
          </SelectContent>
        </SelectPortal>
      </Select>
    ),
  ],
  [
    'toast',
    () => (
      <ToastHost duration={Number.POSITIVE_INFINITY}>
        <ToastViewport />
        <Toast defaultOpen>
          <ToastTitle>Saved</ToastTitle>
          <input data-field="" />
        </Toast>
      </ToastHost>
    ),
  ],
  [
    'tooltip',
    () => (
      <Tooltip defaultOpen>
        <TooltipTrigger>t</TooltipTrigger>
        <TooltipPortal>
          <TooltipContent>Tip</TooltipContent>
        </TooltipPortal>
      </Tooltip>
    ),
  ],
];

let root: HTMLDivElement;

afterEach(() => {
  cleanupApp(root);
  root.remove();
});

describe.each(families)('%s open on the server', (_name, render) => {
  test('should keep the server elements when it hydrates', async () => {
    const Screen = () => (
      <main>
        {render() as never}
        <div data-after="">after</div>
      </main>
    );
    root = document.createElement('div');
    document.body.append(root);
    const registry = createRouteRegistry(() => route('/', Screen));
    root.innerHTML = renderToString({ url: window.location.href, registry });
    // Hydration removes the data script itself.
    const server = Array.from(root.querySelectorAll(':not(script)'));
    const field = root.querySelector<HTMLInputElement>('[data-field]');
    if (field) field.value = 'typed';
    const reports: unknown[] = [];

    await hydrateSPA({
      root,
      registry,
      hydrate: {
        verifyMarkup: false,
        onMismatch: (info) => {
          reports.push(info);
          return 'continue';
        },
      },
    });
    for (let turn = 0; turn < 6; turn += 1) await flushUpdates();

    expect(server.filter((node) => !root.contains(node))).toEqual([]);
    if (field) expect(field.value).toBe('typed');
    expect(reports).toEqual([]);
  });
});
