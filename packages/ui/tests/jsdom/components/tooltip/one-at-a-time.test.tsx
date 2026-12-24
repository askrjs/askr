import { afterEach, describe, expect, it } from 'vite-plus/test';
import { state } from '@askrjs/askr';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../../../../src/components/tooltip';
import { flushUpdates, mount, unmount } from '../../test-utils';

let container: HTMLElement | undefined;

afterEach(() => {
  unmount(container);
  container = undefined;
});

async function settle() {
  for (let index = 0; index < 10; index += 1) await flushUpdates();
}

const trigger = (name: string) =>
  document.querySelector<HTMLElement>(`#${name}`)!;
const openNames = () =>
  [...document.querySelectorAll('[data-slot="tooltip-trigger"]')]
    .filter((node) => node.getAttribute('data-state') === 'open')
    .map((node) => node.id);

async function focus(name: string) {
  trigger(name).focus();
  await settle();
}

async function hover(name: string) {
  trigger(name).dispatchEvent(new Event('pointerenter'));
  await settle();
}

function Tip(props: { name: string; defaultOpen?: boolean }) {
  return (
    <Tooltip defaultOpen={props.defaultOpen}>
      <TooltipTrigger id={props.name}>{props.name}</TooltipTrigger>
      <TooltipContent>About {props.name}</TooltipContent>
    </Tooltip>
  );
}

describe('one open Tooltip', () => {
  it('should close the focused tooltip when the pointer opens another', async () => {
    container = mount(
      <>
        <Tip name="one" />
        <Tip name="two" />
      </>
    );
    await settle();
    await focus('one');
    expect(openNames()).toEqual(['one']);

    await hover('two');

    expect(openNames()).toEqual(['two']);
  });

  it('should close the hovered tooltip when focus opens another', async () => {
    container = mount(
      <>
        <Tip name="one" />
        <Tip name="two" />
      </>
    );
    await settle();
    await hover('one');

    await focus('two');

    expect(openNames()).toEqual(['two']);
  });

  it('should ask the owner of a controlled tooltip to close it', async () => {
    const asked: boolean[] = [];
    const Controlled = () => {
      const open = state(true);
      return (
        <Tooltip
          open={open()}
          onOpenChange={(next) => {
            asked.push(next);
            open.set(next);
          }}
        >
          <TooltipTrigger id="held">held</TooltipTrigger>
          <TooltipContent>About held</TooltipContent>
        </Tooltip>
      );
    };
    container = mount(
      <>
        <Controlled />
        <Tip name="two" />
      </>
    );
    await settle();

    await hover('two');

    expect(asked).toEqual([false]);
    expect(openNames()).toEqual(['two']);
  });

  it('should keep the open tooltip when a controlled one refuses to open', async () => {
    container = mount(
      <>
        <Tip name="one" />
        <Tooltip open={false}>
          <TooltipTrigger id="never">never</TooltipTrigger>
          <TooltipContent>About never</TooltipContent>
        </Tooltip>
      </>
    );
    await settle();
    await hover('one');

    await hover('never');

    expect(openNames()).toEqual(['one']);
  });

  it('should keep a tooltip open for a tooltip inside its content', async () => {
    container = mount(
      <Tooltip>
        <TooltipTrigger id="outer">outer</TooltipTrigger>
        <TooltipContent>
          <Tip name="inner" />
        </TooltipContent>
      </Tooltip>
    );
    await settle();
    await hover('outer');

    await hover('inner');

    expect(openNames().sort()).toEqual(['inner', 'outer']);
  });

  it('should close the others when a controlled owner opens later', async () => {
    let answer!: () => void;
    const Later = () => {
      const open = state(false);
      return (
        <Tooltip
          open={open()}
          onOpenChange={(next) => {
            answer = () => open.set(next);
          }}
        >
          <TooltipTrigger id="later">later</TooltipTrigger>
          <TooltipContent>About later</TooltipContent>
        </Tooltip>
      );
    };
    container = mount(
      <>
        <Tip name="one" />
        <Later />
      </>
    );
    await settle();
    await hover('later');
    await focus('one');
    expect(openNames()).toEqual(['one']);

    answer();
    await settle();

    expect(openNames()).toEqual(['later']);
  });

  it('should close the others when opened from code', async () => {
    let open!: () => void;
    const FromCode = () => {
      const shown = state(false);
      open = () => shown.set(true);
      return (
        <Tooltip open={shown()}>
          <TooltipTrigger id="code">code</TooltipTrigger>
          <TooltipContent>About code</TooltipContent>
        </Tooltip>
      );
    };
    container = mount(
      <>
        <Tip name="one" />
        <FromCode />
      </>
    );
    await settle();
    await hover('one');

    open();
    await settle();

    expect(openNames()).toEqual(['code']);
  });

  it('should settle when two controlled tooltips insist on being open', async () => {
    const asked: string[] = [];
    const Insisting = (props: { name: string }) => (
      <Tooltip open onOpenChange={() => asked.push(props.name)}>
        <TooltipTrigger id={props.name}>{props.name}</TooltipTrigger>
        <TooltipContent>About {props.name}</TooltipContent>
      </Tooltip>
    );
    container = mount(
      <>
        <Insisting name="one" />
        <Insisting name="two" />
      </>
    );
    await settle();
    await settle();

    expect(openNames()).toEqual(['one', 'two']);
    expect(asked.length).toBeLessThanOrEqual(2);
  });

  it('should leave the last of two default-open tooltips open', async () => {
    container = mount(
      <>
        <Tip name="one" defaultOpen />
        <Tip name="two" defaultOpen />
      </>
    );
    await settle();

    expect(openNames()).toEqual(['two']);
  });

  it('should leave one of two controlled tooltips opened together', async () => {
    let openBoth!: () => void;
    const Both = () => {
      const one = state(false);
      const two = state(false);
      openBoth = () => {
        one.set(true);
        two.set(true);
      };
      return (
        <>
          {[['one', one] as const, ['two', two] as const].map(
            ([name, open]) => (
              <Tooltip key={name} open={open()} onOpenChange={open.set}>
                <TooltipTrigger id={name}>{name}</TooltipTrigger>
                <TooltipContent>About {name}</TooltipContent>
              </Tooltip>
            )
          )}
        </>
      );
    };
    container = mount(<Both />);
    await settle();

    openBoth();
    await settle();

    expect(openNames()).toEqual(['two']);
  });
});
