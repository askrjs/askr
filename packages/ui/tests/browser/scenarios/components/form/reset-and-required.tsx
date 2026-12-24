import { state } from '@askrjs/askr';
import { Checkbox } from '../../../../../src/components/checkbox';
import {
  RadioGroup,
  RadioGroupItem,
} from '../../../../../src/components/radio-group';
import { Switch } from '../../../../../src/components/switch';
import { mount, spy } from '../../_mount';

export function cancelledReset(root: HTMLElement) {
  let cancel = true;
  mount(
    <form onReset={(event: Event) => cancel && event.preventDefault()}>
      <Checkbox name="c" aria-label="Check" />
      <Switch name="w">Switch</Switch>
      <RadioGroup name="r" defaultValue="a" aria-label="Radios">
        <RadioGroupItem value="a">A</RadioGroupItem>
        <RadioGroupItem value="b">B</RadioGroupItem>
      </RadioGroup>
      <button type="reset">Reset</button>
    </form>,
    root
  );
  return {
    allow: () => {
      cancel = false;
    },
  };
}

export function refusingRadios(root: HTMLElement) {
  const changes = spy<[string]>();
  function Fixture() {
    const value = state('a');
    return (
      <RadioGroup value={value()} onValueChange={changes} aria-label="Radios">
        <RadioGroupItem value="a">A</RadioGroupItem>
        <RadioGroupItem value="b">B</RadioGroupItem>
        <RadioGroupItem value="c">C</RadioGroupItem>
      </RadioGroup>
    );
  }
  mount(<Fixture />, root);
  return { changes: () => changes.calls.map(([value]) => value) };
}

export function rtlRadios(root: HTMLElement) {
  mount(
    <RadioGroup dir="rtl" orientation="horizontal" aria-label="Radios">
      <RadioGroupItem value="a">A</RadioGroupItem>
      <RadioGroupItem value="b">B</RadioGroupItem>
      <RadioGroupItem value="c">C</RadioGroupItem>
    </RadioGroup>,
    root
  );
}

export function shadowReset(root: HTMLElement) {
  const host = document.createElement('div');
  root.append(host);
  const container = document.createElement('div');
  host.attachShadow({ mode: 'open' }).append(container);
  mount(
    <form>
      <Switch name="w">Switch</Switch>
      <button type="reset">Reset</button>
    </form>,
    container
  );
}
