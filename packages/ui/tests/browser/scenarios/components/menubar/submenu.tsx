import { state } from '@askrjs/askr';
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownPortal,
  DropdownTrigger,
} from '../../../../../src/components/dropdown';
import {
  Menu,
  MenuContent,
  MenuItem,
} from '../../../../../src/components/menu';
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

const block = { display: 'block', width: '160px', height: '32px' };

export function menus(root: HTMLElement, options: { dir?: string } | null) {
  mount(
    <div dir={options?.dir ?? 'ltr'} style={{ padding: '40px 300px' }}>
      <Menubar>
        <MenubarMenu value="file">
          <MenubarTrigger>File</MenubarTrigger>
          <MenubarPortal>
            <MenubarContent>
              <MenubarItem style={block}>New</MenubarItem>
              <MenubarSub>
                <MenubarSubTrigger style={block}>Share</MenubarSubTrigger>
                <MenubarSubContent>
                  {['1', '2', '3', '4', '5'].map((n) => (
                    <MenubarItem key={n} style={block}>
                      {`Mail ${n}`}
                    </MenubarItem>
                  ))}
                </MenubarSubContent>
              </MenubarSub>
              <MenubarSub>
                <MenubarSubTrigger style={block}>Export</MenubarSubTrigger>
                <MenubarSubContent>
                  <MenubarItem style={block}>PDF</MenubarItem>
                </MenubarSubContent>
              </MenubarSub>
              <MenubarItem style={block}>Quit</MenubarItem>
            </MenubarContent>
          </MenubarPortal>
        </MenubarMenu>
        <MenubarMenu value="edit">
          <MenubarTrigger>Edit</MenubarTrigger>
          <MenubarPortal>
            <MenubarContent>
              <MenubarItem style={block}>Undo</MenubarItem>
            </MenubarContent>
          </MenubarPortal>
        </MenubarMenu>
      </Menubar>
    </div>,
    root
  );
}

export function removal(root: HTMLElement) {
  let remove: () => void = () => {};
  function Fixture(props: { kind: string }) {
    const items = state(['a', 'b', 'c']);
    remove = () => items.set(items().filter((item) => item !== 'b'));
    const list = items();
    if (props.kind === 'menu') {
      return (
        <Menu>
          <MenuContent>
            {list.map((item) => (
              <MenuItem key={item}>{item}</MenuItem>
            ))}
          </MenuContent>
        </Menu>
      );
    }
    if (props.kind === 'dropdown') {
      return (
        <Dropdown defaultOpen>
          <DropdownTrigger>Open</DropdownTrigger>
          <DropdownPortal>
            <DropdownContent>
              {list.map((item) => (
                <DropdownItem key={item}>{item}</DropdownItem>
              ))}
            </DropdownContent>
          </DropdownPortal>
        </Dropdown>
      );
    }
    return (
      <Menubar>
        <MenubarMenu value="file">
          <MenubarTrigger>File</MenubarTrigger>
          <MenubarPortal>
            <MenubarContent>
              {list.map((item) => (
                <MenubarItem key={item}>{item}</MenubarItem>
              ))}
            </MenubarContent>
          </MenubarPortal>
        </MenubarMenu>
      </Menubar>
    );
  }
  return {
    show: (kind: string) => {
      mount(
        <div>
          <input data-testid="elsewhere" />
          <Fixture kind={kind} />
        </div>,
        root
      );
    },
    remove: () => remove(),
  };
}
