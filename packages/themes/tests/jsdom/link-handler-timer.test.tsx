import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { state, type State } from "@askrjs/askr";
import { cleanupApp, createIsland } from "@askrjs/askr/boot";
import { debounceEvent } from "@askrjs/askr/fx";
import { flush } from "@askrjs/askr/testing";

import { NavLink } from "../../src/core";
import { CommandPalette, CommandPaletteLink } from "../../src/components/command-palette";

let container: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  cleanupApp(container);
  container.remove();
  document.body.replaceChildren();
  vi.useRealTimers();
});

async function settle(): Promise<void> {
  for (let index = 0; index < 6; index++) {
    await Promise.resolve();
    flush();
  }
}

async function click(): Promise<void> {
  const anchor = document.querySelector("a")!;
  anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  await settle();
}

// An external link renders a plain anchor, a local one renders Link.
const destinations = [
  ["an external href", "https://example.com/docs"],
  ["a local href", "/docs"],
] as const;

it.each(
  destinations.flatMap(
    ([name, href]) =>
      [
        [name, href, "onClick"],
        [name, href, "onPress"],
      ] as const,
  ),
)("should keep a NavLink timer with %s: %s %s", async (_name, href, prop) => {
  let calls = 0;
  let tick!: State<number>;
  createIsland({
    root: container,
    component: () => {
      tick = state(0);
      return (
        <NavLink
          href={href}
          target="_blank"
          data-tick={tick()}
          {...{ [prop]: debounceEvent(100, () => calls++) }}
        >
          Docs
        </NavLink>
      );
    },
  });
  await settle();

  for (let index = 1; index <= 3; index++) {
    await click();
    tick.set(index);
    await settle();
  }
  await vi.advanceTimersByTimeAsync(200);

  expect(calls).toBe(1);
});

it("should not run an external NavLink onClick when onPress prevents default", async () => {
  const calls: string[] = [];
  createIsland({
    root: container,
    component: () => {
      const extra = {
        onPress: (event: Event) => {
          calls.push("press");
          event.preventDefault();
        },
      };
      return (
        <NavLink href="https://example.com/docs" {...extra} onClick={() => calls.push("click")}>
          Docs
        </NavLink>
      );
    },
  });
  await settle();
  await click();

  expect(calls).toEqual(["press"]);
});

it("should keep a CommandPaletteLink onPress timer across rerenders", async () => {
  let calls = 0;
  let tick!: State<number>;
  createIsland({
    root: container,
    component: () => {
      tick = state(0);
      return (
        <CommandPalette open>
          <CommandPaletteLink
            href="/docs"
            target="_blank"
            closeOnSelect={false}
            data-tick={tick()}
            onPress={debounceEvent(100, () => calls++)}
          >
            Docs
          </CommandPaletteLink>
        </CommandPalette>
      );
    },
  });
  await settle();

  for (let index = 1; index <= 3; index++) {
    await click();
    tick.set(index);
    await settle();
  }
  await vi.advanceTimersByTimeAsync(200);

  expect(calls).toBe(1);
});

/** A nested control that handles its own click and prevents the link's default. */
const nested = () => (
  <button type="button" onClick={(event: Event) => event.preventDefault()}>
    More
  </button>
);

async function clickNested(): Promise<void> {
  document
    .querySelector("a button")!
    .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  await settle();
}

it("should skip an external NavLink onClick for an already prevented event", async () => {
  const receivers: unknown[] = [];
  createIsland({
    root: container,
    component: () => (
      <NavLink
        href="https://example.com/docs"
        onClick={function (this: unknown) {
          receivers.push(this);
        }}
      >
        Docs {nested()}
      </NavLink>
    ),
  });
  await settle();
  await clickNested();
  expect(receivers).toEqual([]);

  await click();
  expect(receivers).toEqual([undefined]);
});

it.each([
  ["onPress and closeOnSelect", true, true],
  ["closeOnSelect alone", false, true],
  ["onPress alone", true, false],
] as const)(
  "should leave a CommandPaletteLink alone for a prevented event: %s",
  async (_name, hasPress, closeOnSelect) => {
    let presses = 0;
    let open!: State<boolean>;
    createIsland({
      root: container,
      component: () => {
        open = state(true);
        return (
          <CommandPalette open={open()} onOpenChange={(next: boolean) => open.set(next)}>
            <CommandPaletteLink
              href="/docs"
              target="_blank"
              closeOnSelect={closeOnSelect}
              onPress={hasPress ? () => presses++ : undefined}
            >
              Docs {nested()}
            </CommandPaletteLink>
          </CommandPalette>
        );
      },
    });
    await settle();
    await clickNested();

    expect(presses).toBe(0);
    expect(open()).toBe(true);
  },
);
