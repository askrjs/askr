import { cleanupApp } from "@askrjs/askr/boot";
import { flush } from "@askrjs/askr/testing";
import { expect, test } from "vite-plus/test";

test("the home page increments the counter when clicked", async ({ onTestFinished }) => {
  const root = document.body.appendChild(document.createElement("div"));
  root.id = "app";
  onTestFinished(() => {
    cleanupApp(root);
    root.remove();
  });

  await import("../src/main");
  const button = root.querySelector("button")!;
  expect(button.textContent).toBe("Count: 0");
  button.click();
  flush();
  expect(button.textContent).toBe("Count: 1");
});
