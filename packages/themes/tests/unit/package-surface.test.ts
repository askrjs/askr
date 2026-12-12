import { describe, expect, it } from "vite-plus/test";

import * as components from "../../src/components";
import { EXCLUDED_CHART_COMPONENT, THEME_COMPONENTS } from "../../src/parity";
import { ThemePicker, ThemeScope, ThemeToggle } from "../../src/theme";

describe("package surface", () => {
  it("should expose the styled component catalog from the aggregate entrypoint", () => {
    const namespace = components as Record<string, unknown>;

    for (const component of THEME_COMPONENTS) {
      expect(typeof namespace[component], component).toBe("function");
    }

    expect(namespace[EXCLUDED_CHART_COMPONENT]).toBeUndefined();
    expect(typeof ThemeScope).toBe("function");
    expect(typeof ThemePicker).toBe("function");
    expect(typeof ThemeToggle).toBe("function");
  });
});
