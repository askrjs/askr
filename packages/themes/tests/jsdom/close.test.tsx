import { cleanupApp, createIsland } from "@askrjs/askr/boot";
import { afterEach, expect, it } from "vite-plus/test";

import { Close } from "../../src/components/close";

const root = document.createElement("div");

afterEach(() => cleanupApp(root));

it.each([
  { name: "defaults to Close", props: {}, expected: "Close" },
  { name: "takes label", props: { label: "Hide panel" }, expected: "Hide panel" },
  {
    name: "prefers the caller aria-label",
    props: { label: "Hide panel", "aria-label": "Dismiss notification" },
    expected: "Dismiss notification",
  },
  { name: "ignores an empty aria-label", props: { "aria-label": "" }, expected: "Close" },
  {
    name: "ignores a blank aria-label",
    props: { label: "Hide panel", "aria-label": "  " },
    expected: "Hide panel",
  },
])("should name the button: $name", ({ props, expected }) => {
  createIsland({ root, component: () => <Close {...props} /> });

  expect(root.querySelector("button")?.getAttribute("aria-label")).toBe(expected);
});
