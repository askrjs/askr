import { state } from "@askrjs/askr";
import { cleanupApp, createIsland } from "@askrjs/askr/boot";

import { Block, Container, Grid } from "../../../src/core";
import { AspectRatio, Skeleton } from "../../../src/surfaces";
import { ThemeScope, ThemeToggle } from "../../../src/theme";
import { settle } from "./_spa";

export async function scopes(root: HTMLElement, kind: "iframe" | "shadow") {
  const frame = document.createElement("iframe");
  const host = document.createElement("section");
  const main = root.appendChild(document.createElement("div"));
  root.append(kind === "iframe" ? frame : host);
  const target =
    kind === "iframe" ? frame.contentDocument!.body : host.attachShadow({ mode: "open" });
  const other = target.appendChild(document.createElement("div"));
  createIsland({
    root: main,
    component: () => (
      <ThemeScope storageKey="main" defaultTheme="light">
        <ThemeToggle />
      </ThemeScope>
    ),
  });
  createIsland({
    root: other,
    component: () => (
      <ThemeScope storageKey="other" defaultTheme="dark">
        <ThemeToggle />
      </ThemeScope>
    ),
  });
  await settle();

  return {
    choices: () => [
      document.documentElement.dataset.themeChoice,
      (kind === "iframe" ? frame.contentDocument!.documentElement : host).dataset.themeChoice,
    ],
    toggle: async (name: "main" | "other") => {
      (name === "main" ? main : other).querySelector("button")!.click();
      await settle();
    },
    dispose: () => {
      cleanupApp(other);
      cleanupApp(main);
    },
  };
}

export function shadowStyles(root: HTMLElement) {
  const shadow = root.attachShadow({ mode: "open" });
  const mount = shadow.appendChild(document.createElement("div"));
  createIsland({ root: mount, component: () => <Skeleton width={87} height={28} /> });
  return { dispose: () => cleanupApp(mount) };
}

export function layout(root: HTMLElement) {
  let setActive!: (value: boolean) => void;
  createIsland({
    root,
    component: () => {
      const active = state(false);
      setActive = active.set;
      const styles = () => ({ color: active() ? "blue" : "red" });
      const classes = () => ["base", ["nested", { active: active(), unused: false }]];
      return (
        <>
          <Block class={classes} style={styles} padding="sm" />
          <Grid class={classes} style={styles} columns={2} />
          <Container class={classes} style={styles} />
          <Skeleton class={classes} style={styles} height={32} />
          <AspectRatio class={classes} style={styles} />
          <Block
            id="object"
            class={["static", { chosen: true }]}
            style={{ "--brandHue": "green", color: "var(--brandHue)" }}
          />
          <Grid id="string" style="--brandHue: green; color: var(--brandHue)" />
        </>
      );
    },
  });
  return {
    activate: async () => {
      setActive(true);
      await settle();
    },
  };
}
