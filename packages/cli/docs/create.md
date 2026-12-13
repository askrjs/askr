# CLI: create

Scaffold a new Askr project from a template.

## Usage

```bash
askr create [template] <name> [--dir <path>] [--prompt <text>] [--no-install]
askr create --prompt <text> [name] [--no-install]
```

## Arguments

| Argument   | Description                                                                  |
| ---------- | ---------------------------------------------------------------------------- |
| `template` | Choose `minimal`, `spa`, `ssr`, `ssg`, `full-stack`, or `startkit` (default) |
| `name`     | Project name and default output directory                                    |

If `name` is omitted while `--prompt` is present, the CLI derives a deterministic
slug from the prompt.

## Options

| Option         | Description                                        |
| -------------- | -------------------------------------------------- |
| `--dir <path>` | Use an explicit output directory                   |
| `--no-install` | Scaffold files without installing npm dependencies |
| `--prompt`     | Infer the best template from a product prompt      |
| `--help`, `-h` | Show help                                          |

Names must be valid lowercase npm package names and cannot contain path
separators. Use `--dir` when the filesystem destination differs from the
package name. npm, pnpm, Yarn, and Bun are detected from the invoking package
manager. Scaffolding and optional installation happen in a sibling staging
directory; the destination is replaced only after every requested step passes.

Run `askr create` to choose interactively. With just a name, `askr create my-app`
uses StartKit. Every template includes the Askr lint preset. Run `npm run check`
to lint, typecheck, test, and build.

When you pass `--prompt`, the CLI selects a template deterministically, writes
`.askr/blueprint.json` and `.askr/builder-brief.md`, and recommends optional [agent skills](./skills.md).

The builder brief is intentionally operational, not just descriptive. It now includes:

- template-specific files to inspect first
- a deterministic skill execution order
- local golden-example file paths from the generated scaffold
- the full recommended skill list for tooling or follow-up review

Broad planning skills and overlapping UI-system skills are intentionally omitted from the default recommendation set unless the scaffold was derived from a prompt that clearly spans multiple surfaces.

```bash
askr create --prompt "Agent workflow console with approvals and analytics"
```

## Templates

### `minimal`

Learn the state and routing model with one page, one route, and one test.
The only runtime dependency is `@askrjs/askr`.

```bash
askr create minimal my-counter
cd my-counter
npm run check
npm run dev
```

`src/main.tsx` registers `Home` at `/` and calls `createSPA`. In
`src/pages/home.tsx`, change the increment from one to two. Run `npm test`
to see how `tests/counter.test.ts` checks the result of clicking the button.

The native `<button>` listens for the DOM `click` event with `onClick`.
If you add `Button` from `@askrjs/ui`, its `onPress` prop handles mouse,
touch, and keyboard activation.

### `spa`

Client-rendered SPA with router support. Use this for standard interactive applications.

```bash
askr create spa my-app
```

### `ssr`

Server-rendered app scaffold. Use this when you need SSR at the application boundary.

```bash
askr create ssr my-ssr-app
```

### `ssg`

Static site generation scaffold with a `ssg.config.ts` file pre-configured.

```bash
askr create ssg my-docs-site
```

### `full-stack`

The progressive stage after SPA and SSR. It composes pages and APIs with executable
schemas, declared actions, auth and CSRF seams, metadata, i18n, telemetry, and
Node/Vite production entrypoints.

```bash
askr create full-stack my-platform
cd my-platform
askr add action approve-request --route /requests/{id}
```

### `startkit`

Full application starter with common screens pre-built: dashboard, settings, accounts,
login. The recommended starting point for new product applications.

```bash
askr create startkit my-dashboard
```

Stack included:

- `askr` - runtime
- `askr-ui` - UI primitives
- `askr-themes` - default visual layer
- `askr-lucide` - icon set

Starter-kit components import shared `IconProps` from
`@askrjs/askr/foundations/icon`; Lucide supplies the concrete icon components.

The full-stack template additionally includes `@askrjs/schema`, `@askrjs/i18n`,
`@askrjs/otel`, `@askrjs/auth`, `@askrjs/server`, `@askrjs/node`, and
`@askrjs/vite/server`.

## See also

- [CLI overview](./overview.md)
- [Project structure](https://github.com/askrjs/askr/tree/main/docs/reference/project-structure.md)
