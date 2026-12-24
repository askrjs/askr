# Theming

`@askrjs/themes` is the token, structural preset, and component styling
companion to `@askrjs/charts`. It owns the shared visual language while
product-specific app layouts stay in userland recipes.

See [docs/architecture.md](./docs/architecture.md) for the package boundary
between `@askrjs/askr`, `@askrjs/ui`, and `@askrjs/themes`.

Import a theme:

```css
@import "@askrjs/themes/default";
```

Pick a mode on an ancestor:

```html
<html data-theme="light"></html>
<html data-theme="dark"></html>
```

Token override (place it after the theme import):

```css
:root {
  --ak-color-primary: purple;
  --ak-radius-md: 12px;
}
```

A later `:root` override restyles light mode and explicit document themes,
including dark mode and the cat presets, at their published selector
specificity. System dark keeps its more specific `:root:not([data-theme])`
rule. Nested theme elements define their own tokens instead of inheriting
overridden root values. Tokens no theme sets, such as `--ak-radius-md`,
apply everywhere.

Light-only override, including nested light scopes such as a
`data-theme="light"` panel inside a dark page:

```css
[data-theme="light"] {
  --ak-color-primary: #5b3d8f;
  --ak-color-primary-soft: #ece4f5;
}

@media (prefers-color-scheme: light) {
  :root:not([data-theme]) {
    --ak-color-primary: #5b3d8f;
    --ak-color-primary-soft: #ece4f5;
  }
}
```

Dark-only override: set the `--ak-dark-color-*` hooks on `:root`. Explicit
dark, system dark, and nested dark scopes all read them:

```css
:root {
  --ak-dark-color-primary: #c9b6f2;
  --ak-dark-color-primary-soft: #3a2d52;
}
```

To target explicit dark mode only, use a later `[data-theme="dark"]` rule
with resolved `--ak-color-*` tokens. It also applies on `<html>`, where
`ThemeScope` sets the attribute.

The shipped light and dark token sets are contrast-tested. Consumer token
overrides are ordinary CSS and cannot be validated by the runtime, so recheck
WCAG contrast for every overridden foreground/background pair.

Style override:

```css
:where(.btn-primary, [data-slot="button"][data-variant="primary"]) {
  background: black;
}
```

Card titles default to `h3`. Choose `titleAs` from the surrounding document
hierarchy; use `h1` when the card title is the page title, or the next logical
level beneath an existing heading:

```tsx
<CardTitle titleAs="h1">Sign in</CardTitle>
<CardTitle titleAs="h2">Live sessions</CardTitle>
```

Use `PageHeader` for the conventional page title and actions composition. Use
the typed `Heading` primitive for article and section structure outside a card;
its explicit semantic level is independent from visual size:

```tsx
<Heading level={1} size="3xl">Operations guide</Heading>
<Heading level={2} size="xl">Recovery workflow</Heading>
```

Use `CardTitle` for headings owned by cards. The compatibility
`TypographyH1`–`TypographyH4` catalog components remain available, but new
application document structure should prefer `Heading` for native attributes,
typed refs, and levels one through six.

Icon override:

```css
[data-slot="icon"][data-size="sm"] {
  --ak-icon-size-sm: 0.875rem;
  --ak-icon-stroke-width-sm: 1.5;
}
```

Rules: style only public data-\* hooks, never internal DOM, no deep selectors, no !important.

## Visual Quality Standard

The default theme is optimized for quiet SaaS products: dense enough for repeated daily use,
restrained enough for application chrome, and polished enough that downstream apps should not
need to fix basic spacing or type rhythm.
The clean New York baseline uses neutral surfaces and subtle borders, with ink primary
actions in light mode and pale primary actions on charcoal in dark mode. Hover, selected,
disabled, and focus states remain neutral; status colors retain their semantic hues.

Use `visual-check.html` as the manual audit surface before shipping theme changes. Review every
component family in light and dark mode at desktop, tablet, and mobile widths.
Use `320`, `390`, `768`, `1024`, and desktop widths as the standard responsive
manual pass.

Manual acceptance criteria:

- No clipped text, awkward wrapping, accidental overflow, collapsed gaps, or misaligned icons.
- Interactive controls share height, padding, radius, typography, and focus treatment.
- Headings and body text use deliberate hierarchy, readable line lengths, and calm letter spacing.
- Dark mode has equal polish and contrast, not just inverted colors.
- Dense SaaS compositions scan cleanly without feeling cramped.
- Overlays, menus, and popups use the shared elevated surface language.
- Long labels and realistic enterprise copy remain legible without breaking layout.

## Template Sync

- When changing `src/themes/default/styles/**`, update the matching
  `templates/theme/styles/**` file in the same change unless a test documents
  an intentional template difference.
- Keep generated theme templates visually aligned with the default theme so
  scaffolded themes inherit the same density, spacing, typography, and
  responsive behavior.
- `visual-check.html` is the primary manual audit surface; browser tests should
  assert stable computed-style contracts and no page-level overflow.

Selector contract:

- Tokens keep the `--ak-*` prefix because they are global.
- `askr-ui` public hooks are canonical: `data-slot`, `data-state`, `data-disabled`, `data-orientation`, `data-variant`, and `data-size`.
- `askr-themes` may expose simple kebab-case class aliases for high-value authoring shortcuts such as `.btn`, `.btn-primary`, `.card`, `.input`, and `.badge-success`.
- Alias selectors must be grouped with canonical selectors in the same low-specificity rule. Classes are convenience API, not a replacement source of truth.
- Theme-owned pattern components use plain kebab-case classes such as `.page-header`, and public pattern parts should emit matching `data-slot` hooks so the same grouped selector pattern applies there as well.
- Semantic `askr-ui` table primitives are styled from `styles/display/table.css` using their `data-slot` hooks only; keep the surface semantic and avoid restoring data-grid behavior in themes.
- `Button` comes from `@askrjs/ui`; `@askrjs/themes` re-exports and styles it. `ButtonGroup`, `Close`, `Field`, and `InputGroup` stay in themes because they are visual composition wrappers.

Example:

```css
:where(.page-header, [data-slot="page-header"]) {
  display: flex;
}

:where(.page-header-title, [data-slot="page-header-title"]) {
  font-size: var(--ak-type-7-size);
}
```

Package boundaries:

- `@askrjs/askr` owns what exists and when.
- `@askrjs/ui` owns behavior, state, focus, and ARIA coordination.
- `@askrjs/themes` owns visual-only components, Block-first structural
  presets, and default styling.

Use `@askrjs/themes/components` for the aggregate styled catalog, or the
tree-shakeable component subpaths such as `@askrjs/themes/button`,
`@askrjs/themes/card`, and `@askrjs/themes/dialog`. The aggregate catalog
contains styled components such as Button, ButtonGroup, Close, InputGroup,
Block, Container, Header, Main, Sidebar, Navbar, NavBrand, NavDropdown, Alert,
Badge, Tabs, Tab, Pills, Pill, Skeleton, Separator, and EmptyState.

Theme state helpers also live there: `ThemeScope`, `ThemePicker`,
`ThemeToggle`, and `theme`. `ThemeToggle` intentionally has no built-in
icons; applications pass their own icon/content props. The rendered content is
wrapped in `data-slot="theme-toggle-content"` so icon and text compositions can
be styled consistently across themes. If you use icon children, the direct child
icon is sized from `var(--ak-theme-toggle-icon-size, var(--ak-font-size-sm))`,
so apps can override `--ak-theme-toggle-icon-size` to fit custom icon dimensions.
`ThemeName` accepts application-defined strings intentionally. Register custom
names in the scope's theme options and provide a matching `[data-theme="..."]`
token block; misspelled names otherwise remain valid custom identifiers.
The common wrapper components also emit familiar alias classes such as
`alert`, `btn-group`, `btn-close`, `input-group`, `tabs`, and `pills` so
app-level CSS can stay close to familiar HTML authoring without
giving up the canonical `data-slot` contract.

Responsive rules:

- Item actions retain their natural width. When an item is too narrow for its content and actions,
  the actions wrap below the content; multiple actions wrap within the row without an inner scroller.
- Keep `FieldLegend` as the first direct child of `FieldSet` to name the group. Its bottom margin
  uses `--ak-space-md`, matching the default gap between the fieldset's remaining children.
- Build mobile first. Base selectors must work on narrow screens; larger layouts are additive via `min-width` media queries.
- `Block` is the only layout engine. Responsive layout props, including boolean `wrap`, use `base`, `sm`, `md`, `lg`, and `xl`; omitted `wrap` retains `nowrap`.
- The default theme uses semantic breakpoints `sm`, `md`, `lg`, and `xl` for layout variables.
- Keep breakpoint values centralized in theme tokens so the default theme and generated themes stay aligned.
- Responsive behavior must target only public hooks and Block-owned CSS variables.
- Navbar collapse is a semantic preset: put `NavBrand` first, use `collapseAt`
  for the single responsive pattern, and use `NavDropdown` for simple
  single-level menus.
- Tabs and pills stay on one row and scroll horizontally inside their own box when their labels
  outgrow the container. Each label stays whole and the page never scrolls sideways. The scrollbar is
  the thin native one, so keyboard and pointer users can reach every tab.
- Breadcrumbs stay on one line. When the trail is too wide the ancestors truncate with an ellipsis
  and the current page stays whole, up to three quarters of the trail. Set `title` on a crumb whose
  full text a reader may need.
- An attached `ButtonGroup` stacks into a column on phones by default (`data-responsive`), where
  labels wrap inside their full-width button. Otherwise every button sizes to its label, which never
  breaks inside a word, and a group too narrow for its buttons scrolls horizontally inside its own box
  instead of overflowing its container.
- On coarse pointers and viewports up to `30rem`, checkboxes and switches render at 1.5x so their
  targets reach 24px. This uses CSS `zoom` (Firefox 126+); older browsers keep the 16px size.
- Mark the brand text with `data-nav-brand-label` so it truncates with an
  ellipsis (and hides beside an icon on phones) instead of pushing the menu
  toggle onto a second row.
- Prefer token overrides first. Reach for component CSS overrides only when tokens are insufficient.
- Keep selectors low-specificity so a custom theme can override a rule with one equally specific selector. `:where(...)` is preferred for the default theme baseline.
- Broad layout slots like `main`, `sidebar`, and `navbar` are semantic Block presets, not independent layout engines.
- Block-owned layout variables are part of the public theme contract and should resolve through theme tokens rather than hard-coded values.
- Icons are part of the public theme contract. `@askrjs/ui` owns the canonical icon hooks, and official icon wrappers should implement that contract by emitting `data-slot="icon"`, `data-icon`, semantic `data-size`, and `data-decorative` so themes can style them uniformly across icon sets.
- Icon size and stroke defaults should resolve through the shared icon tokens: `--ak-icon-size-sm|md|lg|xl` and `--ak-icon-stroke-width-sm|md|lg|xl`.
- Product SaaS scaffolds should compose broad visual primitives first. Keep first-class pattern exports general; put narrow dashboard, auth, or table-page recipes in docs/examples unless they prove reusable across apps. Product-style or marketing-style page layouts belong in userland composition, not the shipped theme package.
- Comfortable density is tokenized through `--ak-density-control-height-*` and `--ak-density-control-padding-x-*`; apps should tune those before overriding component CSS.
- Future class aliases must be added selectively with contract tests; do not mirror every internal slot as a class by default.

## Component Layout Hooks

- `Card` owns its inline inset. Set `--ak-card-inset` (a single length, default
  `var(--ak-space-2xl)`) on a card instead of overriding its `padding`, so
  `CardHeader`, `CardContent`, `CardFooter` (at any depth), and edge-to-edge
  `menu-content` children stay aligned. Like any token it inherits, so it also
  applies to nested cards unless they set their own. Card sections used outside
  a `Card` keep their own inline padding. Add `data-bleed` to a direct child
  (media, a table, a separator) to run it edge to edge; `menu-content` placed
  directly in a card does this by default.
- `ButtonGroup` emits `data-responsive="true"` when it is attached and has no
  explicit `orientation`; responsive attached groups without icon buttons stack
  at phone width. Raw markup opts in with both `data-attached="true"` and
  `data-responsive="true"`. A stacked group keeps `data-orientation="horizontal"`,
  so style phone-width stacking with the same media query rather than that
  attribute.

## Token Contract

Version: 1.0 draft

This document defines the default theme token contract for `askr-themes`.

The purpose of this token set is to provide a stable, reusable semantic theming layer for:

- `askr-ui` headless components
- application layouts
- docs layouts
- admin dashboards
- forms
- tables
- navigation
- overlays and interactive surfaces

This contract is intentionally semantic, not component-specific.

---

## Goals

The token system must:

- support both light and dark themes
- theme behavior-first UI primitives consistently
- optimize for admin and internal tools by default
- avoid hardcoded component styling
- provide enough semantic coverage for real apps
- remain small enough to be maintainable
- separate visual tokens from component implementation

---

## Non-Goals

This spec does not:

- define component-specific tokens for every widget
- mandate one visual style
- require every theme to look the same
- require all apps to use every token directly
- optimize the default theme for highly branded marketing sites

---

## Design Principles

1. Prefer semantic tokens over raw visual tokens.
2. Prefer a restrained, reusable token set over many one-off tokens.
3. The default theme should favor admin UI, docs UI, dashboards, CRUD flows, and settings surfaces.
4. `askr-ui` components should consume semantic tokens, not hardcoded values.
5. Theme blocks should only override theme-dependent values.
6. Layout, spacing, typography scale, icon scale, and breakpoints belong in the global root unless intentionally themed.
7. Default visual choices should reduce end-user design decisions: one accent, subtle borders, compact density, restrained radius, and minimal decorative styling.
8. The default theme should stay crisp and low-noise, favoring a restrained product baseline over a glossy decorative system.

---

## Token Layers

The token contract is split into these layers:

1. Color semantics
2. Typography
3. Spacing
4. Radius
5. Borders
6. Shadows
7. Focus
8. Motion
9. Icons
10. Layout
11. Z-index

---

## Naming Rules

All official tokens use the `--ak-` prefix.

Categories:

- `--ak-color-*`
- `--ak-font-*`
- `--ak-space-*`
- `--ak-radius-*`
- `--ak-border-*`
- `--ak-shadow-*`
- `--ak-focus-*`
- `--ak-duration-*`
- `--ak-ease-*`
- `--ak-icon-*`
- `--ak-breakpoint-*`
- `--ak-layout-*`
- `--ak-z-*`

Rules:

- Use `text` instead of `fg`
- Use `text-muted` instead of generic `muted`
- Use `surface` for UI surfaces
- Use `bg` only for the global app background
- Use `soft` for low-emphasis tinted backgrounds
- Use `ink` for readable foreground color placed on a soft/status background
- Use `subtle`, `default`, and `strong` when a three-step ladder is needed
- Use `hover`, `active`, `selected`, and `disabled` for interaction semantics

---

## Required Tokens

### 1. Color Tokens

These are required for the default theme and any future theme reintroduced to the package.

#### Brand / Accent

- `--ak-color-primary`
- `--ak-color-primary-hover`
- `--ak-color-primary-active`
- `--ak-color-primary-soft`
- `--ak-color-primary-ink`

#### Text

- `--ak-color-text`
- `--ak-color-text-muted`
- `--ak-color-text-subtle`
- `--ak-color-text-inverse`

#### Background / Surface

- `--ak-color-bg`
- `--ak-color-surface`
- `--ak-color-surface-muted`
- `--ak-color-surface-raised`
- `--ak-color-surface-overlay`

#### Borders

- `--ak-color-border-subtle`
- `--ak-color-border`
- `--ak-color-border-strong`

#### Status

- `--ak-color-success`
- `--ak-color-success-soft`
- `--ak-color-success-ink`
- `--ak-color-warning`
- `--ak-color-warning-soft`
- `--ak-color-warning-ink`
- `--ak-color-danger`
- `--ak-color-danger-soft`
- `--ak-color-danger-ink`
- `--ak-color-info`
- `--ak-color-info-soft`
- `--ak-color-info-ink`

#### Links / Focus / Selection / Disabled / Overlay

- `--ak-color-link`
- `--ak-color-link-hover`
- `--ak-color-focus-ring`
- `--ak-color-disabled-bg`
- `--ak-color-disabled-surface`
- `--ak-color-disabled-border`
- `--ak-color-disabled-text`
- `--ak-color-selected`
- `--ak-color-selected-border`
- `--ak-color-hover`
- `--ak-color-active`
- `--ak-color-backdrop`

---

### 2. Typography Tokens

Required:

- `--ak-font-family-body`
- `--ak-font-family-display`
- `--ak-font-family-mono`
- `--ak-font-size-xs`
- `--ak-font-size-sm`
- `--ak-font-size-md`
- `--ak-font-size-lg`
- `--ak-font-size-xl`
- `--ak-font-size-2xl`
- `--ak-font-size-heading`
- `--ak-font-size-display`
- `--ak-font-weight-regular`
- `--ak-font-weight-medium`
- `--ak-font-weight-semibold`
- `--ak-font-weight-bold`
- `--ak-line-height-tight`
- `--ak-line-height-normal`
- `--ak-line-height-relaxed`

---

### 3. Spacing Tokens

Required:

- `--ak-space-xs`
- `--ak-space-sm`
- `--ak-space-md`
- `--ak-space-lg`
- `--ak-space-xl`
- `--ak-space-2xl`
- `--ak-space-3xl`

---

### 4. Radius Tokens

Required:

- `--ak-radius-sm`
- `--ak-radius-md`
- `--ak-radius-lg`
- `--ak-radius-xl`
- `--ak-radius-round`

---

### 5. Border Tokens

Required:

- `--ak-border-width-sm`
- `--ak-border-width-md`

---

### 6. Shadow Tokens

Required:

- `--ak-shadow-sm`
- `--ak-shadow-md`
- `--ak-shadow-lg`

Themes may keep shadows extremely subtle, but they must still provide these tokens.

---

### 7. Focus Tokens

Required:

- `--ak-focus-ring-width`
- `--ak-focus-ring-offset`

---

### 8. Motion Tokens

Required:

- `--ak-duration-fast`
- `--ak-duration-normal`
- `--ak-duration-slow`
- `--ak-ease-standard`

---

### 9. Icon Tokens

Required:

- `--ak-icon-size-sm`
- `--ak-icon-size-md`
- `--ak-icon-size-lg`
- `--ak-icon-size-xl`
- `--ak-icon-stroke-width-sm`
- `--ak-icon-stroke-width-md`
- `--ak-icon-stroke-width-lg`
- `--ak-icon-stroke-width-xl`

---

### 10. Layout Tokens

Required:

- `--ak-breakpoint-sm`
- `--ak-breakpoint-md`
- `--ak-breakpoint-lg`
- `--ak-breakpoint-xl`
- `--ak-layout-navbar-height`
- `--ak-layout-sidebar-width-sm`
- `--ak-layout-sidebar-width-md`
- `--ak-layout-sidebar-width-lg`
- `--ak-layout-sidebar-width-xl`
- `--ak-layout-sidebar-width`
- `--ak-layout-content-max-width`
- `--ak-layout-page-gutter`
- `--ak-layout-panel-padding`

---

### 11. Z-Index Tokens

Required:

- `--ak-z-dropdown`
- `--ak-z-sticky`
- `--ak-z-fixed`
- `--ak-z-modal-backdrop`
- `--ak-z-modal`
- `--ak-z-popover`
- `--ak-z-toast`
- `--ak-z-tooltip`

---

## Optional Tokens

These may be added later if justified by real usage, but are not part of the minimum required contract:

- `--ak-color-link-visited`
- `--ak-color-selection`
- `--ak-color-selection-text`
- `--ak-shadow-xl`
- `--ak-duration-instant`
- `--ak-ease-emphasized`
- `--ak-layout-header-blur`
- `--ak-border-width-lg`

Do not add optional tokens until there is a clear cross-component need.

---

## Global vs Theme-Scoped Tokens

### Global root tokens

These should normally be defined once in `:root`:

- typography scale
- spacing scale
- radius scale
- border widths
- shadow scale
- focus ring dimensions
- motion values
- icon scale
- breakpoints
- layout sizes
- z-index layers

### Theme-scoped tokens

These should normally be defined per theme:

- all color tokens
- `color-scheme`

A theme may override non-color tokens only when the design intentionally changes them.

---

## Required Consumption Rules for askr-ui

`askr-ui` must consume semantic tokens, not raw colors or app-specific styling.

### Correct usage examples

Button:

- background uses `--ak-color-primary`
- hover uses `--ak-color-primary-hover`
- active uses `--ak-color-primary-active`
- focus uses the shared ring: an `outline` of `--ak-focus-ring-width` in
  `--ak-color-focus-ring`, drawn `--ak-focus-ring-offset` away from the control
- disabled styles use disabled tokens

Card:

- background uses `--ak-color-surface`
- border uses `--ak-color-border`
- raised card may use `--ak-color-surface-raised`

Muted text:

- use `--ak-color-text-muted`

Selected nav item:

- background uses `--ak-color-selected`
- border or indicator uses `--ak-color-selected-border`

Status badge:

- success badge uses `success`, `success-soft`, `success-ink`
- warning badge uses `warning`, `warning-soft`, `warning-ink`
- danger badge uses `danger`, `danger-soft`, `danger-ink`
- info badge uses `info`, `info-soft`, `info-ink`

Dialog backdrop:

- use the shipped `DialogOverlay` or `AlertDialogOverlay`; the default theme
  already applies `--ak-color-backdrop`, blur, stacking, and animation
- customize the theme-level values of `--ak-color-backdrop` and
  `--ak-z-modal-backdrop` when the product needs a different backdrop

### Incorrect usage examples

Do not:

- hardcode hex values inside components
- use `primary` for warning/danger semantics
- use border colors as text colors
- derive component styling from unrelated tokens
- invent one-off component colors inside `askr-ui`
- replace the shipped dialog overlay treatment with a competing
  `class`/`className` that sets `background` or `z-index` directly

Dialog backdrop customization:

```css
/* Do: customize the shared theme contract. */
:root {
  --ak-color-backdrop: rgb(8 12 20 / 18%);
  --ak-z-modal-backdrop: 1040;
}

/* Do not: bypass the shipped overlay treatment. */
.dialog-overlay {
  background: rgb(0 0 0 / 90%);
  z-index: 9999;
}
```

---

## Semantic Meaning of Key Tokens

### Primary

The main brand/accent color used for primary actions, active highlights, selected emphasis, and interactive accenting.

### Soft

A low-emphasis tinted background, typically used for selected items, badges, soft alerts, and subtle emphasis.

### Ink

Readable foreground color intended to sit on a soft or tinted background.

### Surface

The default UI container surface.

### Surface Muted

A lower-emphasis surface used to distinguish nested or grouped regions.

### Surface Raised

A slightly elevated surface used for cards, dropdowns, or overlays that need more separation than default surface.

### Surface Overlay

The surface color for overlay UI such as popovers, menus, and dialog panels when composited over the app.

### Border Subtle / Border / Border Strong

- subtle: low-emphasis separators
- border: standard control and card border
- strong: emphasized dividers, active frames, or stronger chrome

### Text / Text Muted / Text Subtle / Text Inverse

- text: default readable foreground
- text-muted: secondary information
- text-subtle: tertiary or very quiet metadata
- text-inverse: text placed on strong/dark/accent backgrounds

### Hover / Active

Generic interaction overlays for neutral interactive surfaces. `--ak-color-hover`
also marks the keyboard-highlighted item in menus, selects, and command lists, and
a trigger whose menu is open. `--ak-color-accent` is a compatibility alias of
`--ak-color-hover`; theme styles use `--ak-color-hover` directly.

### Selected

Selection state for nav items, rows, list options, and cards such as radio items:
the fill is `--ak-color-selected`, with `--ak-color-selected-border` for borders or
indicators. Selected must stay distinct from hover.

Segmented controls are the one exception: tabs and toggle groups sit on a
`--ak-color-surface-muted` track, and the selected segment lifts onto
`--ak-color-surface` with `--ak-shadow-xs` instead of taking the selected fill.

### Disabled

Disabled semantic ladder for background, surface, border, and text.

---

## Invariants

The default theme and any future reintroduced themes must satisfy these invariants:

1. `--ak-color-text` must be readable on `--ak-color-bg`
2. `--ak-color-text` must be readable on `--ak-color-surface`
3. `--ak-color-text-muted` must remain readable for secondary content
4. `--ak-color-text-inverse` must be readable on `--ak-color-primary`
5. `--ak-color-primary-ink` must be readable on `--ak-color-primary-soft`
6. each status `*-ink` must be readable on its corresponding `*-soft`
7. borders must remain visible against adjacent surfaces
8. an outset focus ring must reach 3:1 against every surface a control can sit
   on; its `--ak-focus-ring-offset` gap separates it from the control's fill.
   Attached members draw an inset ring that must contrast with their own fill.
9. disabled text must appear visually disabled without becoming unreadable
10. backdrop must provide sufficient separation for modal surfaces
11. hover and active states must remain perceptible but restrained
12. selected state must be visually distinct from hover state

---

## Recommended Defaults

These are recommended implementation defaults for component authors:

- default body text: `--ak-color-text`
- secondary text: `--ak-color-text-muted`
- tertiary text: `--ak-color-text-subtle`
- page background: `--ak-color-bg`
- panel/card background: `--ak-color-surface`
- subdued section background: `--ak-color-surface-muted`
- stronger card/popover background: `--ak-color-surface-raised`
- overlay panel background: `--ak-color-surface-overlay`
- standard border: `--ak-color-border`
- subtle divider: `--ak-color-border-subtle`
- strong emphasis border: `--ak-color-border-strong`

---

## Reference Theme Template

```css
/* __THEME_NAME__ theme */

:root {
  /* typography */
  --ak-font-family-body: system-ui, sans-serif;
  --ak-font-family-display: system-ui, sans-serif;
  --ak-font-family-mono: ui-monospace, SFMono-Regular, Menlo, monospace;

  --ak-font-size-xs: 0.75rem;
  --ak-font-size-sm: 0.875rem;
  --ak-font-size-md: 1rem;
  --ak-font-size-lg: 1.125rem;
  --ak-font-size-xl: 1.25rem;
  --ak-font-size-2xl: 1.5rem;

  --ak-font-weight-regular: 400;
  --ak-font-weight-medium: 500;
  --ak-font-weight-semibold: 600;
  --ak-font-weight-bold: 700;

  --ak-line-height-tight: 1.2;
  --ak-line-height-normal: 1.5;
  --ak-line-height-relaxed: 1.7;

  /* spacing */
  --ak-space-xs: 0.25rem;
  --ak-space-sm: 0.5rem;
  --ak-space-md: 0.75rem;
  --ak-space-lg: 1rem;
  --ak-space-xl: 1.5rem;
  --ak-space-2xl: 2rem;
  --ak-space-3xl: 3rem;

  /* radius */
  --ak-radius-sm: 6px;
  --ak-radius-md: 10px;
  --ak-radius-lg: 14px;
  --ak-radius-xl: 22px;
  --ak-radius-round: 9999px;

  /* borders */
  --ak-border-width-sm: 1px;
  --ak-border-width-md: 2px;

  /* shadows */
  --ak-shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.06);
  --ak-shadow-md: 0 4px 12px rgba(0, 0, 0, 0.1);
  --ak-shadow-lg: 0 12px 32px rgba(0, 0, 0, 0.16);

  /* focus */
  --ak-focus-ring-width: 3px;
  --ak-focus-ring-offset: 2px;

  /* motion */
  --ak-duration-fast: 120ms;
  --ak-duration-normal: 180ms;
  --ak-duration-slow: 280ms;
  --ak-ease-standard: ease;

  /* icons */
  --ak-icon-size-sm: 1rem;
  --ak-icon-size-md: 1.25rem;
  --ak-icon-size-lg: 1.5rem;
  --ak-icon-size-xl: 1.75rem;
  --ak-icon-stroke-width-sm: 1.75;
  --ak-icon-stroke-width-md: 2;
  --ak-icon-stroke-width-lg: 2;
  --ak-icon-stroke-width-xl: 2.25;

  /* layout */
  --ak-breakpoint-sm: 40rem;
  --ak-breakpoint-md: 48rem;
  --ak-breakpoint-lg: 64rem;
  --ak-breakpoint-xl: 80rem;
  --ak-layout-navbar-height: 56px;
  --ak-layout-sidebar-width-sm: 14rem;
  --ak-layout-sidebar-width-md: 16rem;
  --ak-layout-sidebar-width-lg: 20rem;
  --ak-layout-sidebar-width-xl: 24rem;
  --ak-layout-sidebar-width: 16.25rem;
  --ak-layout-content-max-width: 75rem;

  /* stacking */
  --ak-z-dropdown: 1500;
  --ak-z-sticky: 1100;
  --ak-z-fixed: 1200;
  --ak-z-modal-backdrop: 1300;
  --ak-z-modal: 1400;
  --ak-z-popover: 1500;
  --ak-z-toast: 1550;
  --ak-z-tooltip: 1600;
}

:root,
[data-theme="light"] {
  --ak-color-primary: #79b53f;
  --ak-color-primary-hover: #5f9132;
  --ak-color-primary-active: #4f792b;
  --ak-color-primary-soft: #e5efd5;
  --ak-color-primary-ink: #29411a;

  --ak-color-text: #2f2b2a;
  --ak-color-text-muted: #716660;
  --ak-color-text-subtle: #8b8178;
  --ak-color-text-inverse: #fffdfa;

  --ak-color-bg: #f5f1ea;
  --ak-color-surface: #fffdfa;
  --ak-color-surface-muted: #ece5da;
  --ak-color-surface-raised: #ffffff;
  --ak-color-surface-overlay: rgba(255, 253, 250, 0.92);

  --ak-color-border-subtle: #ddd4c7;
  --ak-color-border: #cbbfb0;
  --ak-color-border-strong: #a99987;

  --ak-color-success: #3b8f57;
  --ak-color-success-soft: rgba(59, 143, 87, 0.16);
  --ak-color-success-ink: #163b22;
  --ak-color-warning: #b7791f;
  --ak-color-warning-soft: rgba(183, 121, 31, 0.16);
  --ak-color-warning-ink: #4c320c;
  --ak-color-danger: #b45a5a;
  --ak-color-danger-soft: rgba(180, 90, 90, 0.18);
  --ak-color-danger-ink: #4a1f1f;
  --ak-color-info: #3a78b8;
  --ak-color-info-soft: rgba(58, 120, 184, 0.16);
  --ak-color-info-ink: #18324d;

  --ak-color-link: var(--ak-color-primary);
  --ak-color-link-hover: var(--ak-color-primary-hover);
  --ak-color-focus-ring: rgba(121, 181, 63, 0.28);
  --ak-color-disabled-bg: #e7dfd3;
  --ak-color-disabled-surface: #f1ebe3;
  --ak-color-disabled-border: #d7ccbe;
  --ak-color-disabled-text: #9c9187;
  --ak-color-selected: #e5efd5;
  --ak-color-selected-border: #b8d38f;
  --ak-color-hover: rgba(47, 43, 42, 0.04);
  --ak-color-active: rgba(47, 43, 42, 0.08);
  --ak-color-backdrop: rgba(25, 20, 18, 0.45);

  color-scheme: light;
}

[data-theme="dark"] {
  --ak-color-primary: #9bd45f;
  --ak-color-primary-hover: #7eb448;
  --ak-color-primary-active: #6a983d;
  --ak-color-primary-soft: rgba(155, 212, 95, 0.18);
  --ak-color-primary-ink: #d9efbf;

  --ak-color-text: #e8e1d8;
  --ak-color-text-muted: #b8aea2;
  --ak-color-text-subtle: #94897d;
  --ak-color-text-inverse: #1f2225;

  --ak-color-bg: #1f2225;
  --ak-color-surface: #2a2e31;
  --ak-color-surface-muted: #34393d;
  --ak-color-surface-raised: #3a4044;
  --ak-color-surface-overlay: rgba(42, 46, 49, 0.92);

  --ak-color-border-subtle: #49443d;
  --ak-color-border: #565048;
  --ak-color-border-strong: #746b61;

  --ak-color-success: #6fca88;
  --ak-color-success-soft: rgba(111, 202, 136, 0.18);
  --ak-color-success-ink: #d6f3de;
  --ak-color-warning: #e0ad52;
  --ak-color-warning-soft: rgba(224, 173, 82, 0.18);
  --ak-color-warning-ink: #fff0cf;
  --ak-color-danger: #df8d8d;
  --ak-color-danger-soft: rgba(223, 141, 141, 0.18);
  --ak-color-danger-ink: #ffe2e2;
  --ak-color-info: #7eb2eb;
  --ak-color-info-soft: rgba(126, 178, 235, 0.18);
  --ak-color-info-ink: #e2f0ff;

  --ak-color-link: var(--ak-color-primary);
  --ak-color-link-hover: var(--ak-color-primary-hover);
  --ak-color-focus-ring: rgba(155, 212, 95, 0.3);
  --ak-color-disabled-bg: #303438;
  --ak-color-disabled-surface: #2b2f33;
  --ak-color-disabled-border: #444a4f;
  --ak-color-disabled-text: #7f776e;
  --ak-color-selected: rgba(155, 212, 95, 0.18);
  --ak-color-selected-border: #7eb448;
  --ak-color-hover: rgba(232, 225, 216, 0.05);
  --ak-color-active: rgba(232, 225, 216, 0.1);
  --ak-color-backdrop: rgba(0, 0, 0, 0.55);

  color-scheme: dark;
}
```

## Component Variants

Components support variant styling through `data-variant` and `data-size` attributes.

### Button Variants

```html
<button data-slot="button" data-variant="primary">Primary</button>
<button data-slot="button" data-variant="secondary">Secondary</button>
<button data-slot="button" data-variant="outline">Outline</button>
<button data-slot="button" data-variant="ghost">Ghost</button>
<button data-slot="button" data-variant="destructive">Destructive</button>
<button data-slot="button" data-variant="link">Link</button>
```

### Button Sizes

```html
<button data-slot="button" data-size="sm">Small</button>
<button data-slot="button">Default (md)</button>
<button data-slot="button" data-size="lg">Large</button>
<button data-slot="button" data-size="icon">Icon</button>
```

### Badge Variants

```html
<span data-slot="badge">Default</span>
<span data-slot="badge" data-variant="secondary">Secondary</span>
<span data-slot="badge" data-variant="outline">Outline</span>
<span data-slot="badge" data-variant="success">Success</span>
<span data-slot="badge" data-variant="warning">Warning</span>
<span data-slot="badge" data-variant="danger">Danger</span>
<span data-slot="badge" data-variant="info">Info</span>
```

### Toast Variants

```html
<div data-slot="toast" data-variant="success">Success toast</div>
<div data-slot="toast" data-variant="warning">Warning toast</div>
<div data-slot="toast" data-variant="danger">Danger toast</div>
<div data-slot="toast" data-variant="info">Info toast</div>
```

### Customizing Variants

Override variant styles using the same selector pattern:

```css
[data-slot="button"][data-variant="primary"] {
  background: linear-gradient(135deg, var(--ak-color-primary), var(--ak-color-primary-hover));
}
```

---

## Animations

Overlay components include enter/exit animations using `@keyframes` and motion tokens:

- **Dialog**: fade-in overlay + scale-in content
- **Popover/Dropdown/Select**: slide-up with fade
- **Tooltip**: subtle slide-up
- **Toast**: slide-in from right

All animations use `--ak-duration-fast` and `--ak-duration-normal` tokens. To customize:

```css
:root {
  --ak-duration-fast: 80ms; /* snappier */
  --ak-duration-normal: 150ms;
}
```

Exit animations are triggered via `[data-state='closed']` selectors.

---

## Accessibility

### Reduced Motion

All themes respect `prefers-reduced-motion`. When enabled, all duration tokens are set to `0s`:

```css
@media (prefers-reduced-motion: reduce) {
  :root {
    --ak-duration-fast: 0s;
    --ak-duration-normal: 0s;
    --ak-duration-slow: 0s;
  }
}
```

### Automatic Dark Mode

When no `data-theme` attribute is set, themes auto-detect OS preference:

```css
@media (prefers-color-scheme: dark) {
  :root:not([data-theme]) {
    /* dark color tokens applied automatically */
  }
}
```

Explicit `data-theme="light"` or `data-theme="dark"` always takes precedence.

### WCAG Contrast

All official themes are tested for WCAG AA compliance:

- Text on backgrounds: 4.5:1 minimum
- UI components and large text: 3:1 minimum
- Status ink on soft backgrounds: 3:1 minimum
- Inverse text on primary: 4.5:1 minimum

The automated test suite (`tests/unit/contrast.test.ts`) validates these pairs across all themes in both light and dark modes.
In the default theme and every preset, the `--ak-color-hover` fill also stays
visible: at least 1.1:1 on the overlay surface and 1.05:1 on the muted surface.

The default light and dark modes additionally publish this canonical semantic
pairing matrix. Ratios apply to browser-resolved colors after alpha and element
opacity are composited:

| Semantic pairing                                                                         | Minimum |
| ---------------------------------------------------------------------------------------- | ------: |
| Ordinary or subtle text on its documented surface                                        |   4.5:1 |
| Strong boundaries, warning UI, and info UI on a surface                                  |     3:1 |
| The shared focus indicator on page, surface, muted, raised, overlay, and selected layers |     3:1 |
| Disabled control fill against the page                                                   |   1.5:1 |
| Disabled control boundary against the page when the fill is below 1.5:1                  |     3:1 |

### Focus Ring

Every focusable element gets one ring from `styles/base/reset.css`:

```css
:where(:focus-visible) {
  outline: var(--ak-focus-ring-width) solid var(--ak-color-focus-ring);
  outline-offset: var(--ak-focus-ring-offset);
}
```

For an outset ring, the offset leaves a gap between the control and the ring,
so its neighbours are the surface behind the control. The primary fill does
not touch that ring. Rows that run edge to edge
inside a clipping or scrolling container (menu, dropdown, menubar, select, and
command items, sidebar rows, the navbar toggle) set
`outline-offset: calc(-1 * var(--ak-focus-ring-width))` to draw it inside the
row. Attached button and input group members use
`outline-offset: calc(-1 * (var(--ak-focus-ring-width) + var(--ak-focus-ring-offset)))`
to keep the ring inside the member, gapped from its edge. Its neighbours are
the member's own fill, so filled buttons use their contrasting text color for
the ring. Focused members are lifted with `z-index: 1` so a neighbour cannot
cover it. Retheme the shared ring with
`--ak-color-focus-ring`, `--ak-focus-ring-width`, and `--ak-focus-ring-offset`.

### Forced Colors

The default stylesheet includes a `forced-colors: active` layer. It uses
system `Canvas`, `CanvasText`, `ButtonText`, `GrayText`, `Highlight`, and
`HighlightText` colors for control boundaries, disabled states, overlay
separation, and focus. Native system-color adjustment remains enabled; do not
add `forced-color-adjust: none` unless a specific semantic image would
otherwise lose meaning and the exception is documented and tested.

The documented exceptions are state that only a fill can show: checkbox marks,
pressed toggles, the switch position, progress and slider values, and the current
or selected tab, pill, nav item, pagination link, calendar day, select item and
command item. They use the system colors above, and `Highlight` with
`HighlightText` for the selected state. Disabled items stay `GrayText`, and a
disabled selection is filled with it.

Normal browser CI resolves every canonical pairing in light and dark mode.
Chromium CI also runs a real forced-colors context, while the stylesheet and
template parity test protects the same contract for engines that cannot
emulate it.

---

## Implementation Note

The v1.0 contract above is the current semantic surface. Default theme component CSS now consumes the semantic token names directly. Shipped CSS still publishes temporary compatibility aliases such as `--ak-color-fg`, `--ak-color-muted`, and `--ak-font-family` for downstream compatibility, but those aliases are not part of the required contract and should not be used for new work.
