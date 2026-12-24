import {
  Dialog,
  DialogContent,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from '../../../../../src/components/dialog';
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownPortal,
  DropdownTrigger,
} from '../../../../../src/components/dropdown';
import {
  Popover,
  PopoverContent,
  PopoverPortal,
  PopoverTrigger,
} from '../../../../../src/components/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectPortal,
  SelectTrigger,
} from '../../../../../src/components/select';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import { mount, spy } from '../../_mount';

function mountInShadow(root: HTMLElement, element: JSX.Element) {
  const host = document.createElement('div');
  const target = document.createElement('div');
  host.attachShadow({ mode: 'open' }).append(target);
  root.append(host);
  mount(element, target);
}

export function popoverInShadow(root: HTMLElement) {
  const press = spy();
  mountInShadow(
    root,
    <Popover>
      <PopoverTrigger>Open popover</PopoverTrigger>
      <PopoverPortal>
        <PopoverContent>
          <button type="button" onClick={press}>
            Inside
          </button>
        </PopoverContent>
      </PopoverPortal>
    </Popover>
  );
  return { presses: () => press.count() };
}

export function dialogInShadow(root: HTMLElement) {
  mountInShadow(
    root,
    <Dialog>
      <DialogTrigger>Open dialog</DialogTrigger>
      <DialogPortal>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <button type="button">One</button>
          <button type="button">Two</button>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}

export function menusInShadow(root: HTMLElement) {
  mountInShadow(
    root,
    <div>
      <Dropdown>
        <DropdownTrigger>Open dropdown</DropdownTrigger>
        <DropdownPortal>
          <DropdownContent>
            <DropdownItem>Item</DropdownItem>
          </DropdownContent>
        </DropdownPortal>
      </Dropdown>
      <Select>
        <SelectTrigger>Open select</SelectTrigger>
        <SelectPortal>
          <SelectContent>
            <SelectItem value="a">A</SelectItem>
          </SelectContent>
        </SelectPortal>
      </Select>
    </div>
  );
}
