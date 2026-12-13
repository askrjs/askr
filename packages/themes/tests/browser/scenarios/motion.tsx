import {
  Dialog,
  DialogOverlay,
  DialogPortal,
  DialogTrigger,
  DialogContent,
  ThemeScope,
  SheetContent,
} from "../../../src/components";
import { mountRoute } from "./_spa";

export function overlay(root: HTMLElement, side?: "left" | "right" | "top" | "bottom") {
  return mountRoute(root, "/motion", () => (
    <ThemeScope motion="subtle">
      <ThemeScope motion="expressive">
        <Dialog>
          <DialogTrigger>Open</DialogTrigger>
          <DialogPortal>
            <DialogOverlay />
            {side ? (
              <SheetContent side={side}>
                <button>Inside</button>
              </SheetContent>
            ) : (
              <DialogContent aria-label="Example">
                <button>Inside</button>
              </DialogContent>
            )}
          </DialogPortal>
        </Dialog>
      </ThemeScope>
    </ThemeScope>
  ));
}

import { state } from "@askrjs/askr";
import { Motion, MotionList, type MotionPreset, Tab, Tabs } from "../../../src/components";
export function collection(root: HTMLElement) {
  return mountRoute(root, "/collection", () => {
    const rows = state(["a", "b", "c"]);
    const visible = state(false);
    const size = state(100);
    const preset = state<MotionPreset>("expressive");
    return (
      <ThemeScope motion={preset()}>
        <button onClick={() => rows.set(["c", "b", "d"])}>Edit</button>
        <button onClick={() => rows.set(["a", "b", "c"])}>Undo</button>
        <button onClick={() => visible.set(!visible())}>Toggle</button>
        <button onClick={() => size.set(180)}>Grow</button>
        <button onClick={() => preset.set("none")}>Disable</button>
        <button onClick={() => preset.set("default")}>Default</button>
        <MotionList each={rows} by={(item) => item} as="ul">
          {(item, index) => <input aria-label={item} placeholder={String(index())} />}
        </MotionList>
        <Motion present={visible} effect="collapse" forceMount>
          <div style={{ height: size() + "px" }}>Details</div>
        </Motion>
        <Tabs>
          <Tab href="/one" active={!visible()}>
            One
          </Tab>
          <Tab href="/two" active={visible()}>
            Two
          </Tab>
        </Tabs>
      </ThemeScope>
    );
  });
}

import {
  Toast,
  ToastHost,
  ToastTitle,
  ToastViewport,
  ToastClose,
  Popover,
  PopoverTrigger,
  PopoverContent,
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
  Skeleton,
  Spinner,
} from "../../../src/components";
export function feedback(root: HTMLElement) {
  return mountRoute(root, "/feedback", () => (
    <ThemeScope motion="expressive">
      <div dir="rtl">
        <ToastHost duration={Infinity}>
          <ToastViewport />
          <Toast id="one">
            <ToastTitle>First</ToastTitle>
          </Toast>
          <Toast id="two">
            <ToastTitle>Second</ToastTitle>
            <ToastClose>Dismiss</ToastClose>
          </Toast>
        </ToastHost>
        <Popover>
          <PopoverTrigger style={{ position: "fixed", bottom: "1px" }}>Options</PopoverTrigger>
          <PopoverContent side="bottom">
            <button>Option</button>
          </PopoverContent>
        </Popover>
        <Collapsible>
          <CollapsibleTrigger>Details</CollapsibleTrigger>
          <CollapsibleContent>
            <div style={{ height: "80px" }}>Example</div>
          </CollapsibleContent>
        </Collapsible>
        <Skeleton />
        <Spinner aria-label="Loading" />
      </div>
    </ThemeScope>
  ));
}
export function controlled(root: HTMLElement) {
  return mountRoute(root, "/owner", () => {
    const show = state(true),
      owner = state(true);
    return (
      <ThemeScope motion="expressive">
        <button onClick={() => show.set(!show())}>Change</button>
        <button onClick={() => owner.set(false)}>Remove</button>
        {owner() ? (
          <Motion present={show} asChild effect="scale">
            <article style={{ transform: "rotate(2deg)" }}>
              <button>Save</button>
            </article>
          </Motion>
        ) : null}
      </ThemeScope>
    );
  });
}

import { createSPA } from "@askrjs/askr/boot";
import { createRouteRegistry, route, Link } from "@askrjs/askr/router";

export async function navigation(root: HTMLElement, unsupported: boolean) {
  if (unsupported)
    Object.defineProperty(document, "startViewTransition", {
      value: undefined,
      configurable: true,
    });
  const registry = createRouteRegistry(() => {
    route("/from", () => (
      <ThemeScope motion="subtle">
        <Link href="/to">Continue</Link>
      </ThemeScope>
    ));
    route("/to", () => (
      <ThemeScope motion="subtle">
        <h1>Destination</h1>
      </ThemeScope>
    ));
  });
  history.replaceState({}, "", "/from");
  await createSPA({ root, registry, viewTransitions: true });
}

export function nested(root: HTMLElement) {
  return mountRoute(root, "/nested", () => (
    <ThemeScope motion="expressive">
      <Dialog>
        <DialogTrigger>Outer</DialogTrigger>
        <DialogPortal>
          <DialogOverlay />
          <DialogContent aria-label="Outer dialog">
            <Dialog>
              <DialogTrigger>Inner</DialogTrigger>
              <DialogPortal>
                <DialogOverlay />
                <DialogContent aria-label="Inner dialog">
                  <button>Inside</button>
                </DialogContent>
              </DialogPortal>
            </Dialog>
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </ThemeScope>
  ));
}
