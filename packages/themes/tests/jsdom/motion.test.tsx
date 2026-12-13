import { ThemeScope } from "../../src/theme";
import { cleanupApp, hydrateSPA } from "@askrjs/askr/boot";
import { createRouteRegistry, route } from "@askrjs/askr/router";
import { renderToString } from "@askrjs/askr/ssr";
import { expect, it } from "vite-plus/test";
import { Motion, MotionList } from "../../src/entries/motion";

it("hydrates a closed force-mounted surface without a flash and preserves keyed server rows", async () => {
  const registry = createRouteRegistry(() =>
    route("/", () => (
      <main>
        <Motion present={false}>Absent</Motion>
        <Motion present={false} forceMount effect="collapse">
          Hidden
        </Motion>
        <MotionList as="ol" each={["one", "two"]} by={(s) => s}>
          {(s, i) => (
            <span>
              {i()} {s}
            </span>
          )}
        </MotionList>
      </main>
    )),
  );
  window.history.replaceState({}, "", "/");
  const html = renderToString({ url: "/", registry, document: ({ appHtml }) => appHtml });
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  try {
    const hidden = root.querySelector("[hidden][inert]");
    const first = root.querySelector("li");
    expect(hidden?.textContent).toBe("Hidden");
    expect(root.textContent).not.toContain("Absent");
    expect(first?.textContent).toContain("one");
    await hydrateSPA({ root, registry, hydrate: { verifyMarkup: true } });
    expect(root.querySelector("[hidden][inert]")).toBe(hidden);
    expect(root.querySelector("li")).toBe(first);
    expect(root.querySelector("[data-motion-phase=exiting]")).toBeNull();
  } finally {
    cleanupApp(root);
    root.remove();
  }
});

it("restores the document preset when the hydrated scope unmounts", async () => {
  const registry = createRouteRegistry(() =>
    route("/", () => (
      <ThemeScope motion="expressive">
        <main>Page</main>
      </ThemeScope>
    )),
  );
  window.history.replaceState({}, "", "/");
  const root = document.createElement("div");
  root.innerHTML = renderToString({ url: "/", registry, document: ({ appHtml }) => appHtml });
  document.body.append(root);
  const html = document.documentElement;
  html.dataset.akMotion = "subtle";
  try {
    await hydrateSPA({ root, registry, hydrate: { verifyMarkup: true } });
    expect(html.dataset.akMotion).toBe("expressive");
    cleanupApp(root);
    expect(html.dataset.akMotion).toBe("subtle");
  } finally {
    root.remove();
    delete html.dataset.akMotion;
  }
});
