import { createTestRegistry, resetTestRoutes, testRoute, testGroup } from "../router-test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { state } from "@askrjs/askr";
import { cleanupApp, createSPA, hydrateSPA } from "@askrjs/askr/boot";
import { renderToStringSync } from "@askrjs/askr/ssr";
import type { JSX } from "@askrjs/askr/jsx-runtime";

import {
  CAT_THEME_NAMES,
  CAT_THEME_OPTIONS,
  DEFAULT_THEME_OPTIONS,
  type ThemeName,
  type ThemeToggleRenderContext,
  ThemePicker,
  ThemeScope,
  ThemeToggle,
  theme,
} from "../../src/theme";

const THEME_STORAGE_KEYS = [
  "",
  "askr-theme",
  "askr-theme-custom",
  "askr-theme-empty",
  "askr-theme-nested",
  "askr-theme-blocked",
  "askr-theme-cross-root-a",
  "askr-theme-cross-root-b",
  "askr-theme-remount-first",
  "askr-theme-remount-second",
] as const;

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function installMediaPreference(initialMatches: boolean) {
  const originalMatchMedia = window.matchMedia;
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const media = {
    get matches() {
      return matches;
    },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener(_type: string, listener: EventListenerOrEventListenerObject) {
      listeners.add(listener as (event: MediaQueryListEvent) => void);
    },
    removeEventListener(_type: string, listener: EventListenerOrEventListenerObject) {
      listeners.delete(listener as (event: MediaQueryListEvent) => void);
    },
    dispatchEvent() {
      return true;
    },
  } as unknown as MediaQueryList;
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => media });
  return {
    listeners,
    setMatches(nextMatches: boolean) {
      matches = nextMatches;
    },
    dispatch() {
      for (const listener of listeners) listener({ matches } as MediaQueryListEvent);
      return listeners.size;
    },
    restore() {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: originalMatchMedia,
      });
    },
  };
}

function clearStoredThemes(): void {
  const storage = window.localStorage;

  if (!storage) {
    return;
  }

  if (typeof storage.removeItem === "function") {
    for (const key of THEME_STORAGE_KEYS) {
      storage.removeItem(key);
    }
    return;
  }

  for (const key of THEME_STORAGE_KEYS) {
    delete storage[key];
  }
}

function changePicker(
  picker: HTMLSelectElement | null,
  value: ThemeName,
  eventInit?: { source?: "option" },
): void {
  expect(picker).not.toBeNull();
  picker!.value = value;

  if (eventInit?.source === "option") {
    const option = Array.from(picker!.options).find((item) => item.value === value);
    expect(option).not.toBeNull();
    option!.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }

  picker!.dispatchEvent(new Event("change", { bubbles: true }));
}

function replaceLocalStorage(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">): void {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: storage,
  });
}

function themeIcon(name: string): JSX.Element {
  return <svg aria-hidden="true" data-icon={name} viewBox="0 0 16 16" />;
}

function ThemeIconToggle(props: { label: string }): JSX.Element {
  return (
    <ThemeToggle
      aria-label={props.label}
      lightIcon={themeIcon("sun")}
      darkIcon={themeIcon("moon")}
    />
  );
}

function ThemeSetButton(props: { label: string; theme: ThemeName }): JSX.Element {
  const activeTheme = theme();

  return (
    <button
      aria-label={props.label}
      onClick={() => {
        activeTheme.setTheme(props.theme);
      }}
    />
  );
}

function ThemeProbe(props: { id?: string } = {}): JSX.Element {
  const activeTheme = theme();

  return (
    <div
      data-slot="theme-probe"
      data-probe-id={props.id}
      data-storage-key={activeTheme.storageKey}
      data-theme={activeTheme.theme()}
      data-themes={activeTheme.themes.map((option) => option.value).join(",")}
    />
  );
}

function getThemeIcon(label: string): string | null {
  const toggle = document.querySelector(`[aria-label="${label}"]`);
  const icon =
    toggle?.querySelector('[data-slot="theme-toggle-icon"]:not([hidden]) svg') ??
    toggle?.querySelector("svg");

  return icon?.getAttribute("data-icon") ?? null;
}

function getSelectedValues(picker: HTMLSelectElement | null): string[] {
  return Array.from(picker?.options ?? [])
    .filter((option) => option.selected)
    .map((option) => option.value);
}

describe("theme contracts", () => {
  let container: HTMLDivElement | undefined;
  let restoreLocalStorage: (() => void) | undefined;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    window.history.replaceState({}, "", "/theme");
    clearStoredThemes();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-theme-choice");
    resetTestRoutes();
  });

  afterEach(() => {
    if (container) {
      cleanupApp(container);
      container.remove();
      container = undefined;
    }

    resetTestRoutes();
    restoreLocalStorage?.();
    restoreLocalStorage = undefined;
    clearStoredThemes();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-theme-choice");
  });

  it("should synchronize the committed root theme within microtask settlement", async () => {
    testRoute("/theme", () => (
      <ThemeScope defaultTheme="dark" storageKey="askr-theme">
        <ThemeProbe />
      </ThemeScope>
    ));

    await createSPA({ root: container!, registry: createTestRegistry() });
    await Promise.resolve();
    await Promise.resolve();

    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("should preserve a custom theme name and its declared token values", async () => {
    const styles = document.createElement("style");
    styles.textContent = `
      :root[data-theme="brand-fixture"] { --fixture-theme-token: royalblue; }
      :root[data-theme="dark"] { --fixture-theme-token: midnightblue; }
    `;
    document.head.appendChild(styles);
    testRoute("/theme", () => (
      <ThemeScope defaultTheme="brand-fixture" storageKey="askr-theme-custom">
        <ThemeProbe />
        <ThemeToggle themes={["brand-fixture", "dark"]} />
      </ThemeScope>
    ));

    try {
      await createSPA({ root: container!, registry: createTestRegistry() });
      await settle();
      expect(document.documentElement.getAttribute("data-theme")).toBe("brand-fixture");
      expect(
        container!.querySelector('[data-slot="theme-probe"]')?.getAttribute("data-theme"),
      ).toBe("brand-fixture");
      expect(
        window
          .getComputedStyle(document.documentElement)
          .getPropertyValue("--fixture-theme-token")
          .trim(),
      ).toBe("royalblue");

      (container!.querySelector('[data-theme-control="toggle"]') as HTMLButtonElement).click();
      await settle();
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(window.localStorage.getItem("askr-theme-custom")).toBe("dark");
      expect(
        window
          .getComputedStyle(document.documentElement)
          .getPropertyValue("--fixture-theme-token")
          .trim(),
      ).toBe("midnightblue");
    } finally {
      styles.remove();
    }
  });

  it("should hydrate deterministic markup given a persisted theme when adopting SSR", async () => {
    const App = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme">
        <ThemeIconToggle label="Theme" />
        <ThemeProbe />
      </ThemeScope>
    );
    container!.innerHTML = renderToStringSync(() => <App />);
    window.localStorage.setItem("askr-theme", "dark");
    testRoute("/theme", App);

    await expect(
      hydrateSPA({
        root: container!,
        registry: createTestRegistry(),
        hydrate: { verifyMarkup: true },
      }),
    ).resolves.toBeUndefined();
    await settle();

    expect(container?.querySelector('[data-slot="theme-probe"]')?.getAttribute("data-theme")).toBe(
      "dark",
    );
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("should resolve system theme after hydration and follow media changes", async () => {
    const originalMatchMedia = window.matchMedia;
    const originalLocalStorage = window.localStorage;
    replaceLocalStorage({
      getItem() {
        throw new Error("blocked read");
      },
      setItem() {
        throw new Error("blocked write");
      },
      removeItem() {
        throw new Error("blocked remove");
      },
    });
    restoreLocalStorage = () => replaceLocalStorage(originalLocalStorage);
    let matches = true;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    const media = {
      get matches() {
        return matches;
      },
      media: "(prefers-color-scheme: dark)",
      onchange: null,
      addEventListener(_type: string, listener: EventListenerOrEventListenerObject) {
        listeners.add(listener as (event: MediaQueryListEvent) => void);
      },
      removeEventListener(_type: string, listener: EventListenerOrEventListenerObject) {
        listeners.delete(listener as (event: MediaQueryListEvent) => void);
      },
      dispatchEvent() {
        return true;
      },
    } as unknown as MediaQueryList;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => media,
    });

    try {
      const App = () => (
        <ThemeScope defaultTheme="system" storageKey="askr-theme">
          <ThemeToggle themes={["light", "dark"]} />
        </ThemeScope>
      );
      container!.innerHTML = renderToStringSync(() => <App />);
      const serverToggle = container!.querySelector('[data-theme-control="toggle"]');
      expect(serverToggle?.getAttribute("data-next-theme")).toBe("dark");
      testRoute("/theme", App);

      await hydrateSPA({
        root: container!,
        registry: createTestRegistry(),
        hydrate: { verifyMarkup: true },
      });
      await settle();

      const hydratedToggle = container!.querySelector('[data-theme-control="toggle"]');
      expect(hydratedToggle?.getAttribute("data-next-theme")).toBe("light");

      matches = false;
      for (const listener of listeners) listener({ matches } as MediaQueryListEvent);
      await settle();

      expect(
        container!.querySelector('[data-theme-control="toggle"]')?.getAttribute("data-next-theme"),
      ).toBe("dark");
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });

  it("should read a media preference changed before the committed hydration scope ref", async () => {
    const media = installMediaPreference(false);
    let committedBoundaries = 0;
    let serverToggle: Element | null = null;
    const beforeScopeRef = (element: HTMLElement | null) => {
      if (!element) return;
      committedBoundaries += 1;
      expect(media.listeners.size).toBe(0);
      expect(container!.querySelector('[data-theme-control="toggle"]')).toBe(serverToggle);
      expect(serverToggle?.getAttribute("data-next-theme")).toBe("dark");
      media.setMatches(true);
    };
    const App = () => (
      <div>
        <span ref={beforeScopeRef} />
        <ThemeScope defaultTheme="system" storageKey="askr-theme">
          <ThemeToggle themes={["light", "dark"]} />
        </ThemeScope>
      </div>
    );

    try {
      container!.innerHTML = renderToStringSync(() => <App />);
      serverToggle = container!.querySelector('[data-theme-control="toggle"]');
      expect(committedBoundaries).toBe(0);
      expect(serverToggle?.getAttribute("data-next-theme")).toBe("dark");
      testRoute("/theme", App);
      await hydrateSPA({
        root: container!,
        registry: createTestRegistry(),
        hydrate: { verifyMarkup: true },
      });
      await settle();

      expect(committedBoundaries).toBe(1);
      expect(media.listeners.size).toBe(1);
      expect(container!.querySelector('[data-theme-control="toggle"]')).toBe(serverToggle);
      expect(serverToggle?.getAttribute("data-next-theme")).toBe("light");
    } finally {
      cleanupApp(container!);
      expect(media.listeners.size).toBe(0);
      media.restore();
    }
  });

  it("should discard queued media work on unmount and preserve a surviving root", async () => {
    const media = installMediaPreference(false);
    const survivor = document.createElement("div");
    document.body.appendChild(survivor);
    const renderedNextThemes: string[] = [];
    const Survivor = () => (
      <ThemeScope defaultTheme="tuxedo" storageKey="askr-theme-cross-root-a">
        <ThemeProbe />
      </ThemeScope>
    );
    const System = () => (
      <ThemeScope defaultTheme="system" storageKey="askr-theme-cross-root-b">
        <ThemeToggle themes={["light", "dark"]}>
          {({ nextTheme }: ThemeToggleRenderContext) => {
            renderedNextThemes.push(nextTheme);
            return nextTheme;
          }}
        </ThemeToggle>
      </ThemeScope>
    );

    try {
      testRoute("/theme", System);
      await createSPA({ root: container!, registry: createTestRegistry() });
      await settle();
      resetTestRoutes();
      testRoute("/theme", Survivor);
      await createSPA({ root: survivor, registry: createTestRegistry() });
      await settle();
      expect(media.listeners.size).toBe(2);
      expect(document.documentElement.getAttribute("data-theme-choice")).toBe("system");

      const detachedToggle = container!.querySelector('[data-theme-control="toggle"]')!;
      const toggleMarkup = detachedToggle.outerHTML;
      const renderCount = renderedNextThemes.length;
      media.setMatches(true);
      media.dispatch();
      expect(renderedNextThemes).toHaveLength(renderCount);
      let lateDeliveries = 0;
      queueMicrotask(() => {
        lateDeliveries = media.dispatch();
      });
      cleanupApp(container!);
      container!.remove();
      const detachedHtml = container!.innerHTML;
      expect(media.listeners.size).toBe(1);
      media.setMatches(false);
      await settle();

      expect(lateDeliveries).toBe(1);
      expect(renderedNextThemes).toHaveLength(renderCount);
      expect(detachedToggle.isConnected).toBe(false);
      expect(detachedToggle.outerHTML).toBe(toggleMarkup);
      expect(container!.innerHTML).toBe(detachedHtml);
      expect(document.documentElement.getAttribute("data-theme-choice")).toBe("tuxedo");
      expect(document.documentElement.getAttribute("data-theme")).toBe("tuxedo");
      expect(survivor.querySelector('[data-slot="theme-probe"]')?.getAttribute("data-theme")).toBe(
        "tuxedo",
      );
      expect(media.listeners.size).toBe(1);
    } finally {
      cleanupApp(container!);
      cleanupApp(survivor);
      survivor.remove();
      expect(media.listeners.size).toBe(0);
      media.restore();
    }
  });

  it("should arbitrate document theme ownership across independent roots", async () => {
    const first = document.createElement("div");
    const second = document.createElement("div");
    document.body.append(first, second);
    let defaultTheme: ThemeName = "light";
    const App = () => (
      <ThemeScope defaultTheme={defaultTheme}>
        {theme().theme() === "dark" ? "dark" : "light"}
      </ThemeScope>
    );
    testRoute("/theme", App);

    try {
      await createSPA({ root: first, registry: createTestRegistry() });
      await settle();
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");

      defaultTheme = "dark";
      await createSPA({ root: second, registry: createTestRegistry() });
      await settle();
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

      cleanupApp(second);
      second.remove();
      await settle();
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    } finally {
      cleanupApp(first);
      first.remove();
      cleanupApp(second);
      second.remove();
    }
  });

  it("should synchronize theme state across independent roots given one shared document", async () => {
    const first = document.createElement("div");
    const second = document.createElement("div");
    document.body.append(first, second);
    const App = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme-cross-root">
        <ThemeToggle aria-label="Toggle theme" />
        <ThemeProbe />
      </ThemeScope>
    );
    testRoute("/theme", App);

    try {
      await createSPA({ root: first, registry: createTestRegistry() });
      await createSPA({ root: second, registry: createTestRegistry() });
      await settle();

      (first.querySelector('[data-theme-control="toggle"]') as HTMLButtonElement).click();
      await settle();

      expect(first.querySelector('[data-slot="theme-probe"]')?.getAttribute("data-theme")).toBe(
        "dark",
      );
      expect(second.querySelector('[data-slot="theme-probe"]')?.getAttribute("data-theme")).toBe(
        "dark",
      );
    } finally {
      cleanupApp(first);
      cleanupApp(second);
      first.remove();
      second.remove();
    }
  });

  it("should isolate same-depth independent roots given distinct theme storage identities", async () => {
    const first = document.createElement("div");
    const second = document.createElement("div");
    document.body.append(first, second);
    const FirstApp = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme-cross-root-a">
        <ThemeToggle aria-label="Toggle first theme" />
        <ThemeProbe />
      </ThemeScope>
    );
    const SecondApp = () => (
      <ThemeScope defaultTheme="dark" storageKey="askr-theme-cross-root-b">
        <ThemeToggle aria-label="Toggle second theme" />
        <ThemeProbe />
      </ThemeScope>
    );
    testRoute("/theme", FirstApp);
    const firstRegistry = createTestRegistry();
    resetTestRoutes();
    testRoute("/theme", SecondApp);
    const secondRegistry = createTestRegistry();

    const probeTheme = (root: HTMLElement) =>
      root.querySelector('[data-slot="theme-probe"]')?.getAttribute("data-theme");

    try {
      await createSPA({ root: first, registry: firstRegistry });
      await createSPA({ root: second, registry: secondRegistry });
      await settle();

      expect(probeTheme(first)).toBe("light");
      expect(probeTheme(second)).toBe("dark");
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");

      (first.querySelector('[data-theme-control="toggle"]') as HTMLButtonElement).click();
      await settle();

      expect(probeTheme(first)).toBe("dark");
      expect(probeTheme(second)).toBe("dark");
      expect(window.localStorage.getItem("askr-theme-cross-root-a")).toBe("dark");
      expect(window.localStorage.getItem("askr-theme-cross-root-b")).toBeNull();
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

      (second.querySelector('[data-theme-control="toggle"]') as HTMLButtonElement).click();
      await settle();
      (first.querySelector('[data-theme-control="toggle"]') as HTMLButtonElement).click();
      await settle();

      expect(probeTheme(first)).toBe("light");
      expect(probeTheme(second)).toBe("light");
      expect(window.localStorage.getItem("askr-theme-cross-root-a")).toBe("light");
      expect(window.localStorage.getItem("askr-theme-cross-root-b")).toBe("light");
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    } finally {
      cleanupApp(first);
      cleanupApp(second);
      first.remove();
      second.remove();
    }
  });

  it("should remove empty generated-style registries after the last themed root unmounts", async () => {
    const first = document.createElement("div");
    const second = document.createElement("div");
    const styleRegistry = document.createElement("style");
    styleRegistry.setAttribute("data-askr-style-registry", "true");
    const populatedRegistry = document.createElement("style");
    populatedRegistry.setAttribute("data-askr-style-registry", "true");
    populatedRegistry.textContent = ".ak-style-retained{color:green}";
    document.head.append(styleRegistry, populatedRegistry);
    document.body.append(first, second);
    const App = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme-registry-cleanup">
        <ThemeProbe />
      </ThemeScope>
    );
    testRoute("/theme", App);

    try {
      await createSPA({ root: first, registry: createTestRegistry() });
      await createSPA({ root: second, registry: createTestRegistry() });
      await settle();

      cleanupApp(first);
      await settle();
      expect(styleRegistry.isConnected).toBe(true);

      cleanupApp(second);
      await settle();
      expect(styleRegistry.isConnected).toBe(false);
      expect(populatedRegistry.isConnected).toBe(true);
    } finally {
      cleanupApp(first);
      cleanupApp(second);
      first.remove();
      second.remove();
      styleRegistry.remove();
      populatedRegistry.remove();
    }
  });

  it("should apply cross-tab storage updates to the active theme scope", async () => {
    const App = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme-storage-event">
        <ThemeProbe />
      </ThemeScope>
    );
    testRoute("/theme", App);
    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "askr-theme-storage-event",
        newValue: "dark",
      }),
    );
    await settle();

    expect(container?.querySelector('[data-slot="theme-probe"]')?.getAttribute("data-theme")).toBe(
      "dark",
    );
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("should adopt and receive storage updates for a nested scope identity", async () => {
    window.localStorage.setItem("askr-theme-nested", "calico");
    const App = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme">
        <ThemeProbe id="outer" />
        <ThemeScope defaultTheme="tabby" storageKey="askr-theme-nested">
          <ThemeProbe id="inner" />
        </ThemeScope>
      </ThemeScope>
    );
    testRoute("/theme", App);
    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const probeTheme = (id: string) =>
      container?.querySelector(`[data-probe-id="${id}"]`)?.getAttribute("data-theme");
    expect(probeTheme("outer")).toBe("light");
    expect(probeTheme("inner")).toBe("calico");
    expect(document.documentElement.getAttribute("data-theme")).toBe("calico");

    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "askr-theme-nested",
        newValue: "torty",
      }),
    );
    await settle();

    expect(probeTheme("outer")).toBe("light");
    expect(probeTheme("inner")).toBe("torty");
    expect(document.documentElement.getAttribute("data-theme")).toBe("torty");
  });

  it("should keep a theme selected by a child ref before the scope attaches", async () => {
    let selected = false;
    function SelectOnMount() {
      const { setTheme } = theme();
      return (
        <span
          ref={(node) => {
            if (!node || selected) return;
            selected = true;
            setTheme("dark");
          }}
        />
      );
    }
    window.localStorage.setItem("askr-theme", "light");
    testRoute("/theme", () => (
      <ThemeScope defaultTheme="light">
        <ThemePicker />
        <SelectOnMount />
      </ThemeScope>
    ));
    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();
    expect(window.localStorage.getItem("askr-theme")).toBe("dark");
    expect(container!.querySelector("select")!.value).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("should adopt each storage key's own preference or default when the key changes", async () => {
    const first = "askr-theme";
    const second = "askr-theme-custom";
    window.localStorage.setItem(first, "dark");
    window.localStorage.setItem(second, "light");
    let changeKey!: (key: string) => void;
    testRoute("/theme", () => {
      const key = state<string>(first);
      changeKey = key.set;
      return (
        <ThemeScope storageKey={key()}>
          <ThemePicker />
        </ThemeScope>
      );
    });
    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();
    const picker = container!.querySelector("select")!;
    expect(picker.value).toBe("dark");
    changeKey(second);
    await settle();
    expect(picker.value).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    changePicker(picker, "system");
    await settle();
    expect(window.localStorage.getItem(second)).toBe("system");
    expect(window.localStorage.getItem(first)).toBe("dark");
    changeKey(first);
    await settle();
    expect(picker.value).toBe("dark");
    changeKey("askr-theme-empty");
    await settle();
    expect(picker.value).toBe("system");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(window.localStorage.getItem("askr-theme-empty")).toBeNull();
  });

  it("should honor a nested persisted choice even when it equals the nested default", async () => {
    window.localStorage.setItem("askr-theme", "dark");
    window.localStorage.setItem("askr-theme-nested", "light");
    testRoute("/theme", () => (
      <ThemeScope defaultTheme="light">
        <ThemeScope defaultTheme="light" storageKey="askr-theme-nested">
          <ThemePicker />
        </ThemeScope>
      </ThemeScope>
    ));
    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();
    expect(container!.querySelector("select")!.value).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("should follow the accessible name supplied to a theme toggle", async () => {
    let rename!: (label: string) => void;
    testRoute("/theme", () => {
      const name = state("Appearance");
      rename = name.set;
      return (
        <ThemeScope>
          <ThemeToggle aria-label={name} />
        </ThemeScope>
      );
    });
    await createSPA({ root: container!, registry: createTestRegistry() });
    const toggle = container!.querySelector("button")!;
    expect(toggle.getAttribute("aria-label")).toBe("Appearance");
    rename("Color");
    await settle();
    expect(toggle.getAttribute("aria-label")).toBe("Color");
  });

  it("should let the deepest scope own the document when every depth adopts storage", async () => {
    window.localStorage.setItem("askr-theme", "dark");
    window.localStorage.setItem("askr-theme-nested", "calico");
    const App = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme">
        <ThemeProbe id="outer" />
        <ThemeScope defaultTheme="tabby" storageKey="askr-theme-nested">
          <ThemeProbe id="inner" />
        </ThemeScope>
      </ThemeScope>
    );
    testRoute("/theme", App);
    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const probeTheme = (id: string) =>
      container?.querySelector(`[data-probe-id="${id}"]`)?.getAttribute("data-theme");
    expect(probeTheme("outer")).toBe("dark");
    expect(probeTheme("inner")).toBe("calico");
    expect(document.documentElement.getAttribute("data-theme")).toBe("calico");
  });

  it("should retain the deepest document owner when a shallower scope activates later", async () => {
    const App = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme">
        <ThemeProbe id="outer" />
        <ThemeSetButton label="Set outer dark" theme="dark" />
        <ThemeScope defaultTheme="tabby" storageKey="askr-theme-nested">
          <ThemeProbe id="inner" />
          <ThemeSetButton label="Set inner calico" theme="calico" />
        </ThemeScope>
      </ThemeScope>
    );
    testRoute("/theme", App);
    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const click = (label: string) =>
      (container?.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement | null)?.click();
    const probeTheme = (id: string) =>
      container?.querySelector(`[data-probe-id="${id}"]`)?.getAttribute("data-theme");

    click("Set inner calico");
    await settle();
    click("Set outer dark");
    await settle();

    expect(probeTheme("outer")).toBe("dark");
    expect(probeTheme("inner")).toBe("calico");
    expect(document.documentElement.getAttribute("data-theme")).toBe("calico");
  });

  it("should expose the default theme options and scoped state", async () => {
    expect(DEFAULT_THEME_OPTIONS).toEqual([
      { value: "system", label: "System" },
      { value: "light", label: "Light" },
      { value: "dark", label: "Dark" },
    ]);

    const AppLayout = ({ children }: { children?: unknown }) => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme">
        <header>
          <ThemePicker />
          <ThemeToggle />
          <ThemeProbe />
        </header>
        <main>{children}</main>
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Theme</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const probe = container?.querySelector('[data-slot="theme-probe"]') as HTMLElement | null;
    const picker = container?.querySelector(
      '[data-slot="theme-picker"]',
    ) as HTMLSelectElement | null;
    const toggle = container?.querySelector(
      '[data-theme-control="toggle"]',
    ) as HTMLButtonElement | null;

    expect(probe?.getAttribute("data-theme")).toBe("light");
    expect(probe?.getAttribute("data-storage-key")).toBe("askr-theme");
    expect(probe?.getAttribute("data-themes")).toBe("system,light,dark");
    expect(picker?.options).toHaveLength(3);
    expect(Array.from(picker?.options ?? []).map((option) => option.value)).toEqual([
      "system",
      "light",
      "dark",
    ]);
    expect(Array.from(picker?.options ?? []).map((option) => option.text)).toEqual([
      "System",
      "Light",
      "Dark",
    ]);
    expect(toggle?.getAttribute("data-theme-choice")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("light");

    toggle?.click();
    await settle();

    const probeAfter = container?.querySelector('[data-slot="theme-probe"]') as HTMLElement | null;
    const toggleAfter = container?.querySelector(
      '[data-theme-control="toggle"]',
    ) as HTMLButtonElement | null;

    expect(probeAfter?.getAttribute("data-theme")).toBe("dark");
    expect(toggleAfter?.getAttribute("data-theme-choice")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("dark");
  });

  it("should expose cat preset options for scope and picker composition", async () => {
    expect(CAT_THEME_NAMES).toEqual(["tabby", "ginger", "tuxedo", "calico", "torty"]);
    expect(CAT_THEME_OPTIONS).toEqual([
      { value: "tabby", label: "Tabby" },
      { value: "ginger", label: "Ginger" },
      { value: "tuxedo", label: "Tuxedo" },
      { value: "calico", label: "Calico" },
      { value: "torty", label: "Torty" },
    ]);

    const AppLayout = ({ children }: { children?: unknown }) => (
      <ThemeScope
        defaultTheme="tabby"
        storageKey="askr-theme"
        themes={[...DEFAULT_THEME_OPTIONS, ...CAT_THEME_OPTIONS]}
      >
        <ThemePicker />
        <ThemeToggle themes={CAT_THEME_NAMES} />
        <ThemeProbe />
        {children}
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Cat themes</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const probe = container?.querySelector('[data-slot="theme-probe"]') as HTMLElement | null;
    const picker = container?.querySelector(
      '[data-slot="theme-picker"]',
    ) as HTMLSelectElement | null;
    const toggle = container?.querySelector(
      '[data-theme-control="toggle"]',
    ) as HTMLButtonElement | null;

    expect(probe?.getAttribute("data-theme")).toBe("tabby");
    expect(probe?.getAttribute("data-themes")).toBe(
      "system,light,dark,tabby,ginger,tuxedo,calico,torty",
    );
    expect(Array.from(picker?.options ?? []).map((option) => option.value)).toEqual([
      "system",
      "light",
      "dark",
      "tabby",
      "ginger",
      "tuxedo",
      "calico",
      "torty",
    ]);
    expect(document.documentElement.getAttribute("data-theme")).toBe("tabby");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("tabby");
    expect(toggle?.getAttribute("data-next-theme")).toBe("ginger");

    toggle?.click();
    await settle();

    expect(document.documentElement.getAttribute("data-theme")).toBe("ginger");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("ginger");
  });

  it("should prefer stored themes and let the picker switch back to system mode", async () => {
    window.localStorage.setItem("askr-theme", "dark");

    const AppLayout = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme">
        <ThemePicker />
        <ThemeToggle />
        <ThemeProbe />
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Stored theme</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const probe = container?.querySelector('[data-slot="theme-probe"]') as HTMLElement | null;
    const picker = container?.querySelector(
      '[data-slot="theme-picker"]',
    ) as HTMLSelectElement | null;
    const toggle = container?.querySelector(
      '[data-theme-control="toggle"]',
    ) as HTMLButtonElement | null;

    expect(probe?.getAttribute("data-theme")).toBe("dark");
    expect(picker?.value).toBe("dark");
    expect(toggle?.getAttribute("data-theme-choice")).toBe("dark");
    expect(toggle?.getAttribute("data-next-theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("dark");

    changePicker(picker, "system");
    await settle();

    const probeAfter = container?.querySelector('[data-slot="theme-probe"]') as HTMLElement | null;
    const toggleAfter = container?.querySelector(
      '[data-theme-control="toggle"]',
    ) as HTMLButtonElement | null;

    expect(probeAfter?.getAttribute("data-theme")).toBe("system");
    expect(picker?.value).toBe("system");
    expect(toggleAfter?.getAttribute("data-theme-choice")).toBe("system");
    expect(toggleAfter?.getAttribute("data-next-theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("system");
    expect(window.localStorage.getItem("askr-theme")).toBe("system");

    toggleAfter?.click();
    await settle();

    const toggleAfterSystemPress = container?.querySelector(
      '[data-theme-control="toggle"]',
    ) as HTMLButtonElement | null;

    expect(toggleAfterSystemPress?.getAttribute("data-theme-choice")).toBe("dark");
    expect(toggleAfterSystemPress?.getAttribute("data-next-theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("dark");
    expect(window.localStorage.getItem("askr-theme")).toBe("dark");
  });

  it("should default an omitted theme choice to system when no stored choice exists", async () => {
    const App = () => (
      <ThemeScope>
        <ThemeProbe />
      </ThemeScope>
    );
    testRoute("/theme", App);

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    expect(container?.querySelector('[data-slot="theme-probe"]')?.getAttribute("data-theme")).toBe(
      "system",
    );
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("system");
  });

  it("should ignore an empty persisted theme and keep the configured default", async () => {
    window.localStorage.setItem("askr-theme-empty", "");
    const App = () => (
      <ThemeScope defaultTheme="dark" storageKey="askr-theme-empty">
        <ThemeProbe />
      </ThemeScope>
    );
    testRoute("/theme", App);

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    expect(container?.querySelector('[data-slot="theme-probe"]')?.getAttribute("data-theme")).toBe(
      "dark",
    );
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("dark");
    expect(window.localStorage.getItem("askr-theme-empty")).toBe("");
  });

  it("should preserve a persisted custom theme name outside the built-in options", async () => {
    window.localStorage.setItem("askr-theme", "brand-fixture");
    const App = () => (
      <ThemeScope defaultTheme="light">
        <ThemeProbe />
      </ThemeScope>
    );
    testRoute("/theme", App);

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    expect(container?.querySelector('[data-slot="theme-probe"]')?.getAttribute("data-theme")).toBe(
      "brand-fixture",
    );
    expect(document.documentElement.getAttribute("data-theme")).toBe("brand-fixture");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("brand-fixture");
  });

  it("should isolate custom storage keys from the default theme key", async () => {
    window.localStorage.setItem("askr-theme", "dark");

    const AppLayout = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme-custom">
        <ThemeToggle />
        <ThemeProbe />
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Custom storage</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const probe = container?.querySelector('[data-slot="theme-probe"]') as HTMLElement | null;
    const toggle = container?.querySelector(
      '[data-theme-control="toggle"]',
    ) as HTMLButtonElement | null;

    expect(probe?.getAttribute("data-storage-key")).toBe("askr-theme-custom");
    expect(probe?.getAttribute("data-theme")).toBe("light");
    expect(window.localStorage.getItem("askr-theme")).toBe("dark");
    expect(window.localStorage.getItem("askr-theme-custom")).toBeNull();

    toggle?.click();
    await settle();

    expect(window.localStorage.getItem("askr-theme")).toBe("dark");
    expect(window.localStorage.getItem("askr-theme-custom")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("dark");
  });

  it("should keep scoped state usable when storage reads and writes fail", async () => {
    const originalLocalStorage = window.localStorage;
    replaceLocalStorage({
      getItem() {
        throw new Error("blocked read");
      },
      setItem() {
        throw new Error("blocked write");
      },
      removeItem() {
        throw new Error("blocked remove");
      },
    });
    restoreLocalStorage = () => replaceLocalStorage(originalLocalStorage);

    const AppLayout = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme-blocked">
        <ThemeToggle />
        <ThemeProbe />
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Blocked storage</div>);
    });

    await expect(
      createSPA({ root: container!, registry: createTestRegistry() }),
    ).resolves.toBeUndefined();
    await settle();

    const getProbe = () =>
      container?.querySelector('[data-slot="theme-probe"]') as HTMLElement | null;
    const getToggle = () =>
      container?.querySelector('[data-theme-control="toggle"]') as HTMLButtonElement | null;

    expect(getProbe()?.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("light");

    getToggle()?.click();
    await settle();

    expect(getProbe()?.getAttribute("data-theme")).toBe("dark");
    expect(getToggle()?.getAttribute("data-theme-choice")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("dark");
  });

  it("should isolate nested scope context while root theme follows the latest change", async () => {
    const AppLayout = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme">
        <ThemePicker label="Outer theme" />
        <ThemeToggle aria-label="Outer toggle" />
        <ThemeProbe id="outer" />
        <ThemeScope defaultTheme="tabby" storageKey="askr-theme-nested" themes={CAT_THEME_OPTIONS}>
          <ThemePicker label="Inner theme" />
          <ThemeToggle aria-label="Inner toggle" themes={CAT_THEME_NAMES} />
          <ThemeProbe id="inner" />
        </ThemeScope>
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Nested themes</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const getOuterProbe = () =>
      container?.querySelector('[data-probe-id="outer"]') as HTMLElement | null;
    const getInnerProbe = () =>
      container?.querySelector('[data-probe-id="inner"]') as HTMLElement | null;
    const outerToggle = container?.querySelector(
      '[aria-label="Outer toggle"]',
    ) as HTMLButtonElement | null;
    const innerPicker = container?.querySelector(
      '[aria-label="Inner theme"]',
    ) as HTMLSelectElement | null;

    expect(getOuterProbe()?.getAttribute("data-theme")).toBe("light");
    expect(getInnerProbe()?.getAttribute("data-theme")).toBe("tabby");
    expect(document.documentElement.getAttribute("data-theme")).toBe("tabby");

    outerToggle?.click();
    await settle();

    expect(getOuterProbe()?.getAttribute("data-theme")).toBe("dark");
    expect(getInnerProbe()?.getAttribute("data-theme")).toBe("tabby");
    expect(window.localStorage.getItem("askr-theme")).toBe("dark");
    expect(window.localStorage.getItem("askr-theme-nested")).toBeNull();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("dark");
    expect(innerPicker?.isConnected).toBe(true);

    changePicker(innerPicker, "calico");
    await settle();

    expect(getOuterProbe()?.getAttribute("data-theme")).toBe("dark");
    expect(getInnerProbe()?.getAttribute("data-theme")).toBe("calico");
    expect(window.localStorage.getItem("askr-theme")).toBe("dark");
    expect(window.localStorage.getItem("askr-theme-nested")).toBe("calico");
    expect(document.documentElement.getAttribute("data-theme")).toBe("calico");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("calico");
  });

  it("should keep toggle icons synchronized with stored and picker-driven theme changes", async () => {
    window.localStorage.setItem("askr-theme", "dark");

    const AppLayout = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme">
        <ThemePicker />
        <ThemeIconToggle label="Icon toggle" />
        <ThemeProbe />
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Icon theme</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const picker = container?.querySelector(
      '[data-slot="theme-picker"]',
    ) as HTMLSelectElement | null;

    expect(getThemeIcon("Icon toggle")).toBe("moon");
    expect(picker?.value).toBe("dark");
    expect(getSelectedValues(picker)).toEqual(["dark"]);

    changePicker(picker, "light");
    await settle();

    expect(getThemeIcon("Icon toggle")).toBe("sun");
    expect(picker?.value).toBe("light");
    expect(getSelectedValues(picker)).toEqual(["light"]);

    changePicker(picker, "dark");
    await settle();

    expect(getThemeIcon("Icon toggle")).toBe("moon");
    expect(picker?.value).toBe("dark");
    expect(getSelectedValues(picker)).toEqual(["dark"]);

    changePicker(picker, "system");
    await settle();

    expect(getThemeIcon("Icon toggle")).toBe("moon");
    expect(picker?.value).toBe("system");
    expect(getSelectedValues(picker)).toEqual(["system"]);
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("system");
  });

  it("should keep toggle icons synchronized with direct scoped state updates", async () => {
    const AppLayout = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme">
        <ThemeIconToggle label="Icon toggle" />
        <ThemeSetButton label="Set dark" theme="dark" />
        <ThemeSetButton label="Set system" theme="system" />
        <ThemeSetButton label="Set light" theme="light" />
        <ThemeProbe />
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Direct theme</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const click = (label: string) => {
      const button = container?.querySelector(
        `[aria-label="${label}"]`,
      ) as HTMLButtonElement | null;
      expect(button).not.toBeNull();
      button!.click();
    };

    expect(getThemeIcon("Icon toggle")).toBe("sun");

    click("Set dark");
    await settle();

    expect(getThemeIcon("Icon toggle")).toBe("moon");
    expect(window.localStorage.getItem("askr-theme")).toBe("dark");

    click("Set system");
    await settle();

    expect(getThemeIcon("Icon toggle")).toBe("moon");
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("system");

    click("Set light");
    await settle();

    expect(getThemeIcon("Icon toggle")).toBe("sun");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("should isolate nested scope toggle icons when an inner picker changes", async () => {
    const AppLayout = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme">
        <ThemeIconToggle label="Outer icon toggle" />
        <ThemeScope defaultTheme="light" storageKey="askr-theme-nested">
          <ThemePicker label="Inner theme" />
          <ThemeIconToggle label="Inner icon toggle" />
        </ThemeScope>
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Nested icons</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const innerPicker = container?.querySelector(
      '[aria-label="Inner theme"]',
    ) as HTMLSelectElement | null;

    expect(getThemeIcon("Outer icon toggle")).toBe("sun");
    expect(getThemeIcon("Inner icon toggle")).toBe("sun");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    changePicker(innerPicker, "dark");
    await settle();

    expect(getThemeIcon("Outer icon toggle")).toBe("sun");
    expect(getThemeIcon("Inner icon toggle")).toBe("moon");
    expect(window.localStorage.getItem("askr-theme")).toBeNull();
    expect(window.localStorage.getItem("askr-theme-nested")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    changePicker(innerPicker, "system");
    await settle();

    expect(getThemeIcon("Outer icon toggle")).toBe("sun");
    expect(getThemeIcon("Inner icon toggle")).toBe("moon");
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("system");
  });

  it("should let a fresh app mount replace a previous explicit root theme", async () => {
    const FirstApp = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme-remount-first">
        <ThemeToggle />
      </ThemeScope>
    );

    testGroup({ layout: FirstApp }, () => {
      testRoute("/theme", () => <div id="page">First app</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const firstToggle = container?.querySelector(
      '[data-theme-control="toggle"]',
    ) as HTMLButtonElement | null;
    firstToggle?.click();
    await settle();

    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    cleanupApp(container!);
    container!.replaceChildren();
    resetTestRoutes();
    window.history.replaceState({}, "", "/theme");

    const SecondApp = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme-remount-second">
        <ThemeProbe />
      </ThemeScope>
    );

    testGroup({ layout: SecondApp }, () => {
      testRoute("/theme", () => <div id="page">Second app</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const probe = container?.querySelector('[data-slot="theme-probe"]') as HTMLElement | null;

    expect(probe?.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme-choice")).toBe("light");
  });

  it("should keep empty storage keys isolated from the default storage key", async () => {
    window.localStorage.setItem("", "dark");
    window.localStorage.setItem("askr-theme", "system");

    const AppLayout = () => (
      <ThemeScope defaultTheme="light" storageKey="">
        <ThemeIconToggle label="Icon toggle" />
        <ThemeProbe />
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Empty storage key</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const toggle = container?.querySelector(
      '[data-theme-control="toggle"]',
    ) as HTMLButtonElement | null;
    const probe = container?.querySelector('[data-slot="theme-probe"]') as HTMLElement | null;

    expect(probe?.getAttribute("data-storage-key")).toBe("");
    expect(toggle?.getAttribute("data-theme-choice")).toBe("dark");
    expect(getThemeIcon("Icon toggle")).toBe("moon");
    expect(window.localStorage.getItem("askr-theme")).toBe("system");

    toggle?.click();
    await settle();

    expect(window.localStorage.getItem("")).toBe("light");
    expect(window.localStorage.getItem("askr-theme")).toBe("system");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("should fall back to the default theme when storage returns an empty theme string", async () => {
    window.localStorage.setItem("askr-theme-empty", "");

    const AppLayout = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme-empty">
        <ThemePicker />
        <ThemeIconToggle label="Icon toggle" />
        <ThemeProbe />
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Empty stored theme</div>);
    });

    await expect(
      createSPA({ root: container!, registry: createTestRegistry() }),
    ).resolves.toBeUndefined();
    await settle();

    const toggle = container?.querySelector(
      '[data-theme-control="toggle"]',
    ) as HTMLButtonElement | null;
    const picker = container?.querySelector(
      '[data-slot="theme-picker"]',
    ) as HTMLSelectElement | null;

    expect(toggle?.getAttribute("data-theme-choice")).toBe("light");
    expect(toggle?.getAttribute("data-next-theme")).toBe("dark");
    expect(getThemeIcon("Icon toggle")).toBe("sun");
    expect(picker?.value).toBe("light");

    toggle?.click();
    await settle();

    const toggleAfter = container?.querySelector(
      '[data-theme-control="toggle"]',
    ) as HTMLButtonElement | null;

    expect(toggleAfter?.getAttribute("data-theme-choice")).toBe("dark");
    expect(window.localStorage.getItem("askr-theme-empty")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("should support narrow picker options and bubbled option change events", async () => {
    const AppLayout = () => (
      <ThemeScope defaultTheme="light" storageKey="askr-theme">
        <ThemePicker label="Narrow theme" themes={[{ value: "dark", label: "Dark" }]} />
        <ThemeIconToggle label="Icon toggle" />
        <ThemeProbe />
      </ThemeScope>
    );

    testGroup({ layout: AppLayout }, () => {
      testRoute("/theme", () => <div id="page">Narrow picker</div>);
    });

    await createSPA({ root: container!, registry: createTestRegistry() });
    await settle();

    const picker = container?.querySelector(
      '[aria-label="Narrow theme"]',
    ) as HTMLSelectElement | null;

    expect(picker?.options).toHaveLength(1);
    expect(getThemeIcon("Icon toggle")).toBe("sun");

    changePicker(picker, "dark", { source: "option" });
    await settle();

    const probe = container?.querySelector('[data-slot="theme-probe"]') as HTMLElement | null;

    expect(probe?.getAttribute("data-theme")).toBe("dark");
    expect(getThemeIcon("Icon toggle")).toBe("moon");
    expect(picker?.value).toBe("dark");
    expect(getSelectedValues(picker)).toEqual(["dark"]);
  });
});
