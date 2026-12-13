import { cleanupApp, createIsland } from "@askrjs/askr/boot";
import { expect, it, vi } from "vite-plus/test";
import { LiveInteractionsExport } from "../examples/live-interactions-export";

it("should advance both service histories together and retire an expired selection", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    createIsland({ root, component: LiveInteractionsExport });
    const button = (name: string) =>
      [...root.querySelectorAll("button")].find((item) => item.textContent.trim() === name)!;
    const graphic = root.querySelector<HTMLElement>('[data-slot="plot-graphic"]')!;
    graphic.focus();
    for (const key of ["ArrowRight", "Enter"]) {
      graphic.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    }
    await vi.waitFor(() => expect(button("Export selected CSV").disabled).toBe(false));
    root.querySelector<HTMLButtonElement>('[data-slot="plot-data-toggle"]')!.click();
    const readings = () => {
      const columns = [...root.querySelectorAll("thead th")].map((cell) => cell.textContent);
      return [...root.querySelectorAll("tbody tr")].map((row) => ({
        time: Date.parse(row.children[columns.indexOf("timestamp")]!.textContent),
        service: row.children[columns.indexOf("service")]!.textContent,
      }));
    };
    await vi.waitFor(() => expect(readings()).toHaveLength(42));
    const before = readings();
    button("Add sample").click();
    await vi.waitFor(() => expect(readings()[0]).toEqual(before[2]));
    const after = readings();
    expect(after.slice(0, -2)).toEqual(before.slice(2));
    expect(after.slice(-2)).toEqual(
      before.slice(-2).map(({ time, service }) => ({ time: time + 15_000, service })),
    );
    expect(button("Export selected CSV").disabled).toBe(true);
  } finally {
    cleanupApp(root);
    context.mockRestore();
    root.remove();
  }
});
