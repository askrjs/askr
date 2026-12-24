import { state } from '@askrjs/askr';
import {
  Dialog,
  DialogContent,
  DialogPortal,
} from '../../../../../src/components/dialog';
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownPortal,
  DropdownTrigger,
} from '../../../../../src/components/dropdown';
import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarPortal,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from '../../../../../src/components/menubar';
import { mount } from '../../_mount';

export function dialogFromItem(root: HTMLElement) {
  function Fixture() {
    const open = state(false);
    return (
      <div>
        <Dropdown>
          <DropdownTrigger>Actions</DropdownTrigger>
          <DropdownPortal>
            <DropdownContent>
              <DropdownItem onSelect={() => open.set(true)}>
                Rename
              </DropdownItem>
            </DropdownContent>
          </DropdownPortal>
        </Dropdown>
        <Dialog open={open()} onOpenChange={open.set}>
          <DialogPortal>
            <DialogContent aria-label="Rename file">
              <input aria-label="Name" />
            </DialogContent>
          </DialogPortal>
        </Dialog>
      </div>
    );
  }
  mount(<Fixture />, root);
}

export function changingTrigger(root: HTMLElement) {
  let change: (value: string) => void = () => {};
  function Fixture() {
    const mode = state('shown');
    change = mode.set;
    return (
      <div>
        <Dropdown>
          {mode() === 'removed' ? null : (
            <DropdownTrigger
              disabled={mode() === 'disabled'}
              hidden={mode() === 'hidden'}
            >
              Actions
            </DropdownTrigger>
          )}
          <DropdownPortal>
            <DropdownContent>
              <DropdownItem>Rename</DropdownItem>
            </DropdownContent>
          </DropdownPortal>
        </Dropdown>
        <button>Next</button>
      </div>
    );
  }
  mount(<Fixture />, root);
  return { change: (value: string) => change(value) };
}

export function inShadowRoot(root: HTMLElement) {
  const host = document.createElement('div');
  root.append(host);
  const container = document.createElement('div');
  host.attachShadow({ mode: 'open' }).append(container);
  let remove: () => void = () => {};
  function Fixture() {
    const items = state(['New', 'Open']);
    remove = () => items.set(['Open']);
    return (
      <Menubar>
        <MenubarMenu value="file">
          <MenubarTrigger>File</MenubarTrigger>
          <MenubarPortal>
            <MenubarContent>
              {items().map((label) => (
                <MenubarItem key={label}>{label}</MenubarItem>
              ))}
              <MenubarSub>
                <MenubarSubTrigger>Share</MenubarSubTrigger>
                <MenubarSubContent>
                  <MenubarItem>Mail</MenubarItem>
                </MenubarSubContent>
              </MenubarSub>
            </MenubarContent>
          </MenubarPortal>
        </MenubarMenu>
        <MenubarMenu value="edit">
          <MenubarTrigger>Edit</MenubarTrigger>
          <MenubarPortal>
            <MenubarContent>
              <MenubarItem>Undo</MenubarItem>
            </MenubarContent>
          </MenubarPortal>
        </MenubarMenu>
      </Menubar>
    );
  }
  mount(<Fixture />, container);
  return { remove: () => remove() };
}
