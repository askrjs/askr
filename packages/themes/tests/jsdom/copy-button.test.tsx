import { render } from "@askrjs/askr/testing";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { CopyButton } from "../../src/components/copy-button";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mountCopyButton() {
  vi.useFakeTimers();
  const pending: Array<{ resolve: () => void; reject: (reason: unknown) => void }> = [];
  vi.stubGlobal("navigator", {
    clipboard: {
      writeText: () => new Promise<void>((resolve, reject) => pending.push({ resolve, reject })),
    },
  });
  const view = render(() => <CopyButton label="Copy" text="example" resetAfter={2000} />);
  const button = view.container.querySelector("button")!;
  return { view, button, pending };
}

it("should ignore an earlier copy failure after a newer copy succeeded", async () => {
  const { view, button, pending } = mountCopyButton();
  try {
    button.click();
    button.click();
    pending[1]!.resolve();
    await Promise.resolve();
    view.flush();
    const status = view.container.querySelector("[aria-live]")!;
    const success = status.textContent;
    expect(button.dataset.state).toBe("success");
    vi.advanceTimersByTime(1000);
    pending[0]!.reject(new Error("older operation"));
    await Promise.resolve();
    view.flush();
    expect(button.dataset.state).toBe("success");
    expect(status.textContent).toBe(success);
    vi.advanceTimersByTime(1000);
    view.flush();
    expect(button.dataset.state).toBe("idle");
  } finally {
    view.cleanup();
  }
});

it("should not start a feedback timer for a copy that finishes after unmount", async () => {
  const { view, button, pending } = mountCopyButton();
  button.click();
  view.cleanup();
  const before = vi.getTimerCount();
  pending[0]!.resolve();
  await Promise.resolve();
  expect(vi.getTimerCount()).toBe(before);
});
