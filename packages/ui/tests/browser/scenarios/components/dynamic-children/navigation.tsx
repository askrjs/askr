import { state } from '@askrjs/askr';
import { For } from '@askrjs/askr/control';
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownPortal,
  DropdownTrigger,
  Menu,
  MenuContent,
  MenuItem,
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarPortal,
  MenubarTrigger,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectPortal,
  SelectTrigger,
  SelectValue,
  ToggleGroup,
  ToggleGroupItem,
} from '../../../../../src';
import { mount, settle } from '../../_mount';

const fruit = ['Apple', 'Berry', 'Cherry'];

export function collection(
  root: HTMLElement,
  options: { family: string; disabled?: boolean }
) {
  let order!: ReturnType<typeof state<string[]>>;
  const selected: string[] = [];
  function Group() {
    order = state(fruit);
    const item = (name: string) => ({
      asChild: true as const,
      children: (
        <button disabled={options.disabled && name === 'Berry'}>{name}</button>
      ),
    });
    switch (options.family) {
      case 'MenuLoop':
        return (
          <Menu>
            <MenuContent>
              <For each={order} by={(name) => name}>
                {(name) => <MenuItem>{name}</MenuItem>}
              </For>
            </MenuContent>
          </Menu>
        );
      case 'Menu':
        return (
          <Menu>
            <MenuContent>
              {order().map((name) => (
                <MenuItem key={name} {...item(name)} />
              ))}
            </MenuContent>
          </Menu>
        );
      case 'Dropdown':
        return (
          <Dropdown>
            <DropdownTrigger>Open</DropdownTrigger>
            <DropdownPortal>
              <DropdownContent>
                {order().map((name) => (
                  <DropdownItem
                    key={name}
                    onSelect={() => selected.push(name)}
                    {...item(name)}
                  />
                ))}
              </DropdownContent>
            </DropdownPortal>
          </Dropdown>
        );
      case 'MenubarTrigger':
        return (
          <Menubar>
            {order().map((name) => (
              <MenubarMenu key={name} value={name}>
                <MenubarTrigger {...item(name)} />
              </MenubarMenu>
            ))}
          </Menubar>
        );
      case 'Menubar':
        return (
          <Menubar>
            <MenubarMenu value="fruit">
              <MenubarTrigger>Open</MenubarTrigger>
              <MenubarPortal>
                <MenubarContent>
                  {order().map((name) => (
                    <MenubarItem key={name} {...item(name)} />
                  ))}
                </MenubarContent>
              </MenubarPortal>
            </MenubarMenu>
          </Menubar>
        );
      case 'Select':
        return (
          <Select>
            <SelectTrigger>Open</SelectTrigger>
            <SelectPortal>
              <SelectContent>
                {order().map((name) => (
                  <SelectItem key={name} value={name} {...item(name)} />
                ))}
              </SelectContent>
            </SelectPortal>
          </Select>
        );
      case 'RadioGroup':
        return (
          <form>
            <RadioGroup name="fruit" defaultValue="Apple">
              {order().map((name) => (
                <RadioGroupItem key={name} value={name} {...item(name)} />
              ))}
            </RadioGroup>
          </form>
        );
      case 'ToggleGroup':
        return (
          <ToggleGroup orientation="vertical" defaultValue="Apple">
            {order().map((name) => (
              <ToggleGroupItem key={name} value={name} {...item(name)} />
            ))}
          </ToggleGroup>
        );
      default:
        return (
          <Accordion>
            {order().map((name) => (
              <AccordionItem key={name} value={name}>
                <AccordionTrigger>{name}</AccordionTrigger>
              </AccordionItem>
            ))}
          </Accordion>
        );
    }
  }
  mount(<Group />, root);
  return {
    async update(next: string[]) {
      order.set(next);
      await settle();
    },
    selected: () => selected,
  };
}

export function closedSelect(root: HTMLElement, options: { loop: boolean }) {
  const selected: string[] = [];
  const option = (name: string) => (
    <SelectItem value={name} key={name}>
      {name}
    </SelectItem>
  );
  mount(
    <form>
      <Select
        name="fruit"
        defaultValue={options.loop ? 'Berry' : undefined}
        onValueChange={(value) => selected.push(value)}
      >
        <SelectTrigger>
          <SelectValue placeholder="Choose" />
        </SelectTrigger>
        <SelectPortal>
          <SelectContent>
            {options.loop ? (
              <For each={fruit} by={(name) => name}>
                {option}
              </For>
            ) : (
              fruit.map(option)
            )}
          </SelectContent>
        </SelectPortal>
      </Select>
    </form>,
    root
  );
  return { selected: () => selected };
}
