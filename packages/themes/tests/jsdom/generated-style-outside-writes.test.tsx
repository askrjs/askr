import { afterEach, expect, it, vi } from "vite-plus/test";

import { styleDeclarationsToClass } from "../../src/components/_internal/style";

function registry(): HTMLStyleElement {
  return document.querySelector<HTMLStyleElement>("style[data-askr-style-registry]")!;
}

function occurrences(className: string): number {
  return registry().textContent!.split(`.${className}{`).length - 1;
}

/** A registry element as the server renders it, holding one rule. */
function serverRegistry(declarations: string): { className: string; rule: string } {
  const className = styleDeclarationsToClass(declarations)!;
  const rule = `.${className}{${declarations}}`;
  registry().remove();
  const element = document.createElement("style");
  element.setAttribute("data-askr-style-registry", "true");
  element.textContent = `${rule}\n`;
  document.head.append(element);
  return { className, rule };
}

afterEach(() => {
  for (const style of document.querySelectorAll("style[data-askr-style-registry]")) {
    style.remove();
  }
});

it("should publish a server rule again after the style element is emptied", () => {
  const server = serverRegistry("width:801px");
  styleDeclarationsToClass("width:802px");
  registry().textContent = "";

  styleDeclarationsToClass("width:801px");

  expect(occurrences(server.className)).toBe(1);
});

it("should not repeat a rule that was appended from outside", () => {
  const server = serverRegistry("width:811px");
  registry().remove();
  styleDeclarationsToClass("width:812px");
  registry().append(`${server.rule}\n`);

  styleDeclarationsToClass("width:811px");

  expect(occurrences(server.className)).toBe(1);
});

it("should restore a rule that a second copy of the module evicted", async () => {
  vi.resetModules();
  const copy = await import("../../src/components/_internal/style");
  expect(copy.styleDeclarationsToClass).not.toBe(styleDeclarationsToClass);

  const className = styleDeclarationsToClass("width:821px")!;
  copy.styleDeclarationsToClass("width:821px");
  for (let index = 0; index < 512; index += 1) {
    copy.styleDeclarationsToClass(`--ak-second-copy:${index}`);
  }
  expect(occurrences(className)).toBe(0);

  styleDeclarationsToClass("width:821px");

  expect(occurrences(className)).toBe(1);
}, 30_000);
