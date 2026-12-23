import { state } from '@askrjs/askr';
import { For } from '@askrjs/askr/control';
import {
  Accordion,
  AccordionContent,
  AccordionHeader,
  AccordionItem,
  AccordionTrigger,
} from '../../../../../src/components/accordion';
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
  MenubarTrigger,
} from '../../../../../src/components/menubar';
import {
  RadioGroup,
  RadioGroupItem,
} from '../../../../../src/components/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectPortal,
  SelectTrigger,
} from '../../../../../src/components/select';
import {
  ToggleGroup,
  ToggleGroupItem,
} from '../../../../../src/components/toggle-group';
import { mount } from '../../_mount';

export type Family =
  | 'menu'
  | 'dropdown'
  | 'select'
  | 'menubar'
  | 'menubarContent'
  | 'accordion'
  | 'radioGroup'
  | 'toggleGroup';

type Options = {
  family: Family;
  /** Keys whose item is wrapped in a plain element. */
  wrap?: string[];
  keys?: string[];
  /** Render the items through `<For>` instead of `Array.map`. */
  useFor?: boolean;
};

export function items(root: HTMLElement, options: Options) {
  const { family, wrap = [], useFor = false } = options;
  let setKeys: (keys: string[]) => void = () => {};

  const Fixture = () => {
    const keys = state(options.keys ?? ['ka', 'kb', 'kc', 'kd']);
    setKeys = (next) => keys.set(next);

    const item = (key: string) => {
      switch (family) {
        case 'menu':
          return <MenuItem key={key}>{key}</MenuItem>;
        case 'dropdown':
          return <DropdownItem key={key}>{key}</DropdownItem>;
        case 'select':
          return (
            <SelectItem key={key} value={key}>
              {key}
            </SelectItem>
          );
        case 'menubar':
          return (
            <MenubarMenu key={key} value={key}>
              <MenubarTrigger>{key}</MenubarTrigger>
            </MenubarMenu>
          );
        case 'menubarContent':
          return <MenubarItem key={key}>{key}</MenubarItem>;
        case 'accordion':
          return (
            <AccordionItem key={key} value={key}>
              <AccordionHeader>
                <AccordionTrigger>{key}</AccordionTrigger>
              </AccordionHeader>
            </AccordionItem>
          );
        case 'radioGroup':
          return (
            <RadioGroupItem key={key} value={key}>
              {key}
            </RadioGroupItem>
          );
        case 'toggleGroup':
          return (
            <ToggleGroupItem key={key} value={key}>
              {key}
            </ToggleGroupItem>
          );
      }
    };
    const place = (key: string) =>
      wrap.includes(key) ? (
        <div key={`wrap-${key}`}>{item(key)}</div>
      ) : (
        item(key)
      );
    const children = useFor ? (
      <For each={() => keys()} by={(key: string) => key}>
        {(key: string) => place(key)}
      </For>
    ) : (
      keys().map(place)
    );

    switch (family) {
      case 'menu':
        return (
          <Menu>
            <MenuContent>{children}</MenuContent>
          </Menu>
        );
      case 'dropdown':
        return (
          <Dropdown>
            <DropdownTrigger>open</DropdownTrigger>
            <DropdownPortal>
              <DropdownContent>{children}</DropdownContent>
            </DropdownPortal>
          </Dropdown>
        );
      case 'select':
        return (
          <Select>
            <SelectTrigger>open</SelectTrigger>
            <SelectPortal>
              <SelectContent>{children}</SelectContent>
            </SelectPortal>
          </Select>
        );
      case 'menubar':
        return <Menubar>{children}</Menubar>;
      case 'menubarContent':
        return (
          <Menubar>
            <MenubarMenu value="file">
              <MenubarTrigger>open</MenubarTrigger>
              <MenubarPortal>
                <MenubarContent>{children}</MenubarContent>
              </MenubarPortal>
            </MenubarMenu>
          </Menubar>
        );
      case 'accordion':
        return <Accordion>{children}</Accordion>;
      case 'radioGroup':
        return <RadioGroup defaultValue="ka">{children}</RadioGroup>;
      case 'toggleGroup':
        return <ToggleGroup>{children}</ToggleGroup>;
    }
  };

  mount(<Fixture />, root);

  return {
    setKeys: (next: string[]) => setKeys(next),
  };
}

export function radiosInDisabledFieldset(root: HTMLElement) {
  let setDisabled: (value: boolean) => void = () => {};
  const Fixture = () => {
    const disabled = state(true);
    setDisabled = (value) => disabled.set(value);
    return (
      <RadioGroup defaultValue="ka">
        <RadioGroupItem value="ka">ka</RadioGroupItem>
        <fieldset disabled={disabled()}>
          <RadioGroupItem value="kb">kb</RadioGroupItem>
        </fieldset>
        <RadioGroupItem value="kc">kc</RadioGroupItem>
      </RadioGroup>
    );
  };
  mount(<Fixture />, root);
  return { setDisabled: (value: boolean) => setDisabled(value) };
}

export function radiosInAccordion(root: HTMLElement) {
  mount(
    <Accordion defaultValue="outer">
      <AccordionItem value="outer">
        <AccordionHeader>
          <AccordionTrigger>outer</AccordionTrigger>
        </AccordionHeader>
        <AccordionContent>
          <RadioGroup defaultValue="ka">
            <RadioGroupItem value="ka">ka</RadioGroupItem>
            <div>
              <RadioGroupItem value="kb">kb</RadioGroupItem>
            </div>
            <RadioGroupItem value="kc">kc</RadioGroupItem>
          </RadioGroup>
        </AccordionContent>
      </AccordionItem>
      <AccordionItem value="other">
        <AccordionHeader>
          <AccordionTrigger>other</AccordionTrigger>
        </AccordionHeader>
      </AccordionItem>
    </Accordion>,
    root
  );
}

export function rightToLeft(root: HTMLElement) {
  mount(
    <div dir="rtl">
      <RadioGroup orientation="horizontal" defaultValue="ra">
        <RadioGroupItem value="ra">ra</RadioGroupItem>
        <div>
          <RadioGroupItem value="rb">rb</RadioGroupItem>
        </div>
        <RadioGroupItem value="rc">rc</RadioGroupItem>
      </RadioGroup>
      <ToggleGroup>
        <ToggleGroupItem value="ta">ta</ToggleGroupItem>
        <div>
          <ToggleGroupItem value="tb">tb</ToggleGroupItem>
        </div>
        <ToggleGroupItem value="tc">tc</ToggleGroupItem>
      </ToggleGroup>
      <Menubar>
        {['ma', 'mb', 'mc'].map((key) => {
          const menu = (
            <MenubarMenu key={key} value={key}>
              <MenubarTrigger>{key}</MenubarTrigger>
            </MenubarMenu>
          );
          return key === 'mb' ? <div key="wrap">{menu}</div> : menu;
        })}
      </Menubar>
    </div>,
    root
  );
}
