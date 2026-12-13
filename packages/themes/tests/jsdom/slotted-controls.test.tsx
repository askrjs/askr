import { state } from "@askrjs/askr";
import type { JSX } from "@askrjs/askr/jsx-runtime";
import { render } from "@askrjs/askr/testing";
import { expect, it } from "vite-plus/test";
import {
  AspectRatio,
  Block,
  CalendarDay,
  CalendarNextButton,
  CarouselNext,
  FieldLabel,
  InputGroupText,
  NativeSelect,
  NavigationMenuTrigger,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarRail,
  SidebarTrigger,
  Skeleton,
  TabsTrigger,
} from "../../src/components";

const buttons = [
  CalendarDay,
  CalendarNextButton,
  CarouselNext,
  NavigationMenuTrigger,
  TabsTrigger,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarRail,
  SidebarTrigger,
];

it.each(buttons.map((Part) => ({ name: Part.name, Part })))(
  "should preserve form intent for slotted $name buttons",
  ({ Part }) => {
    const submissions: string[] = [];
    const view = render(() => (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submissions.push((event as SubmitEvent).submitter!.id);
        }}
      >
        <Part asChild>
          <button id="implicit">Open</button>
        </Part>
        <Part asChild type="button">
          <button id="ordinary">Preview</button>
        </Part>
        <Part asChild type="submit">
          <button id="caller">Save</button>
        </Part>
        <Part asChild>
          <button id="child" type="submit">
            Publish
          </button>
        </Part>
        <Part asChild>
          <a href="#link">Link</a>
        </Part>
      </form>
    ));
    try {
      view.container.querySelectorAll("button").forEach((button) => button.click());
      expect(submissions).toEqual(["caller", "child"]);
      expect(view.container.querySelector("a")!.hasAttribute("type")).toBe(false);
    } finally {
      view.cleanup();
    }
  },
);

it("should submit the selected option from a single slotted NativeSelect", () => {
  const outer = { current: null as HTMLSelectElement | null };
  const inner = { current: null as HTMLSelectElement | null };
  const view = render(() => (
    <form>
      <NativeSelect asChild name="plan" ref={outer}>
        <select ref={inner}>
          <option value="pro">Pro</option>
          <option value="team">Team</option>
        </select>
      </NativeSelect>
    </form>
  ));
  try {
    const form = view.container.querySelector("form")!;
    expect(new FormData(form).get("plan")).toBe("pro");
    expect(form.querySelectorAll("select")).toHaveLength(1);
    const select = form.querySelector("select")!;
    expect(outer.current).toBe(select);
    expect(inner.current).toBe(select);
    expect(select.dataset.slot).toBe("native-select");
    select.value = "team";
    expect(new FormData(form).get("plan")).toBe("team");
  } finally {
    view.cleanup();
  }
  expect(outer.current).toBeNull();
  expect(inner.current).toBeNull();
});

it("should keep the child classes alongside caller and generated styles", () => {
  const view = render(() => (
    <main>
      <Block asChild padding="sm" className="outer">
        <span class="child">Block</span>
      </Block>
      <Skeleton asChild width={42}>
        <span class="child">Skeleton</span>
      </Skeleton>
      <AspectRatio asChild ratio={2}>
        <span class="child">Ratio</span>
      </AspectRatio>
      <InputGroupText class="outer" asChild>
        <span class="child">USD</span>
      </InputGroupText>
    </main>
  ));
  try {
    const nodes = view.container.querySelectorAll("span");
    expect(Array.from(nodes, (node) => node.classList.contains("child"))).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(nodes[0]!.classList.contains("outer")).toBe(true);
    expect(nodes[3]!.classList.contains("outer")).toBe(true);
    expect(getComputedStyle(nodes[1]!).inlineSize).toBe("42px");
    expect(getComputedStyle(nodes[2]!).aspectRatio).toMatch(/^2(?: \/ 1)?$/);
  } finally {
    view.cleanup();
  }
});

it("should honor cleanup returned by a slotted layout ref on replacement and unmount", () => {
  const events: string[] = [];
  const attach = (name: string) => (node: HTMLElement | null) => {
    events.push(node ? name : "null");
    return () => {
      events.push("release " + name);
    };
  };
  const first = attach("first");
  const second = attach("second");
  const owner = { current: null as HTMLElement | null };
  let replace!: () => void;
  const view = render(() => {
    const changed = state(false);
    replace = () => changed.set(true);
    return (
      <Block asChild ref={owner} padding="sm">
        <span ref={changed() ? second : first}>Content</span>
      </Block>
    );
  });
  try {
    replace();
    view.flush();
    expect(owner.current).toBe(view.container.querySelector("span"));
  } finally {
    view.cleanup();
  }
  expect(events).toEqual(["first", "release first", "second", "release second"]);
  expect(owner.current).toBeNull();
});

type SlotPart = (props: {
  asChild: true;
  children: JSX.Element;
  ref?: (node: unknown) => void;
}) => JSX.Element;
const slots: SlotPart[] = [
  InputGroupText,
  FieldLabel,
  CalendarDay,
  TabsTrigger,
  SidebarMenuButton,
  Block,
  Skeleton,
  AspectRatio,
];
it.each(slots.map((Part) => ({ name: Part.name, Part })))(
  "should attach and release both refs for $name",
  ({ Part }) => {
    const first = { current: null as HTMLButtonElement | null };
    const second = { current: null as HTMLButtonElement | null };
    const notifications: unknown[] = [];
    const ref = (node: unknown) => {
      notifications.push(node);
    };
    let update!: () => void;
    const view = render(() => {
      const version = state(0);
      update = () => version.set(1);
      return (
        <main>
          <Part asChild>
            <button ref={first}>Solo</button>
          </Part>
          <Part asChild ref={ref}>
            <button ref={second}>{version()}</button>
          </Part>
        </main>
      );
    });
    const [solo, shared] = Array.from(view.container.querySelectorAll("button"));
    try {
      expect(first.current).toBe(solo);
      expect(second.current).toBe(shared);
      update();
      view.flush();
      expect(shared!.textContent).toBe("1");
      expect(notifications).toEqual([shared]);
    } finally {
      view.cleanup();
    }
    expect(first.current).toBeNull();
    expect(second.current).toBeNull();
    expect(notifications).toEqual([shared, null]);
  },
);
