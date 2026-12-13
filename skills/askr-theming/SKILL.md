---
name: askr-theming
description: "Apply or debug @askrjs/themes styles, token overrides, ThemeScope, light/dark mode, presets and generated SSR styles. Use for wrong colors, missing component CSS, portal mismatches or flashes on hydration."
license: Apache-2.0
---

# Askr themes

Inspect the application stylesheet, the element that owns `data-theme`
and the computed value on one affected element. Check the installed
package's exports. Pick one base style strategy.

- For the full theme, import `@askrjs/themes/default` once in the entry
  stylesheet. Add `@askrjs/themes/presets` after it if using the named
  presets. Import app overrides last.
- For a few controls, import `@askrjs/themes/default/foundations.css`
  and the required component CSS entries. Importing the component JS
  alone is insufficient. Check transitive parts and portal styles too.

## Bad

Keep a separate `dark = state(false)` just to label the toggle. Reload
with a saved dark preference. The page can be dark while the button still
offers “Switch to dark.”

## Good

Read `nextTheme` from the toggle. The same scope that applies the
preference now supplies the label, including when the system picks the mode.

```tsx
import { ThemeScope, ThemeToggle, type ThemeToggleRenderContext } from "@askrjs/themes/theme";

export function Appearance() {
  return (
    <ThemeScope>
      <ThemeToggle>{({ nextTheme }: ThemeToggleRenderContext) => "Switch to " + nextTheme}</ThemeToggle>
    </ThemeScope>
  );
}
```

Reuse the app's scope if it already owns the preference. For a static
preview, set `data-theme` on the preview container. Check where portalled
content actually inherits variables before assuming it shares that mode.

## Find the first missing style

- Missing everywhere: inspect the entry CSS in the production build.
- Wrong in one mode: compare explicit `data-theme="light"`, explicit
  `dark` and the system preference with no root attribute. A dark system
  theme can win over a plain `:root` override. For both dark paths use
  the corresponding `--ak-dark-color-*` hook where provided.
- Wrong on one component: inspect the resolved `--ak-*` token and public
  `data-slot` or `data-state` hook. Scope exceptions to that surface.
  Avoid selectors tied to child positions or generated classes.
- Wrong only on first paint: check initial theme identity and the document
  renderer. For generated layout rules use `withThemeStyles` from
  `@askrjs/themes/ssr` around the existing renderer. Compare initial HTML
  and hydrated output before introducing client initialization work.

Verify text, muted controls, focus rings, raised surfaces and open overlays
in the affected modes. Confirm a nested preview leaves its siblings alone.
