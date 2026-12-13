# CLI Workflows

End-to-end CLI workflows for common Askr tasks.

These workflows assume `@askrjs/cli` is installed globally, so the command surface is `askr {command} [args]`.

## Agent workflow defaults

For an unfamiliar project, follow the change from the entry point to the
user-visible result. For a focused fix, start with the relevant skill.

1. `askr-agent-execution`
2. `askr-mental-model`
3. `askr-project-structure`
4. `askr-routing-layouts`
5. `askr-runtime-reactivity`
6. One specialized workflow skill for the actual task
7. `askr-testing-determinism`

## Common task flows

### Recover from a wrong first pass

- `askr-agent-execution`
- `askr-testing-determinism`

```bash
vp lint --fix
vp run check
```

Resolve any remaining lint findings before running the full check. Use
`vp env doctor node` for toolchain issues and `gh skill list` to inspect
installed skills. For projects using Askr ORM, include
`askr database validate` in the check task.

### Evolve a Postgres schema

- `askr-agent-execution`
- `askr-testing-determinism`

```bash
askr database validate
askr database generate
git diff -- database/migrations database/generated
askr database migration plan --database app
askr database migration apply --database app
```

Generation uses only the isolated scratch database and never changes the
target. Applying shows the exact plan and requires confirmation unless `--yes`
is supplied.

### Add a page or route

- `askr-agent-execution`
- `askr-project-structure`
- `askr-routing-layouts`
- `askr-runtime-reactivity`
- `askr-testing-determinism`

### Add route-owned async data

- `askr-agent-execution`
- `askr-routing-layouts` for loaders or `askr-query-mutation` for shared preloaded reads
- `askr-error-loading-empty`
- `askr-testing-determinism`

### Add shared reads and writes

- `askr-agent-execution`
- `askr-query-mutation`
- `askr-error-loading-empty`
- `askr-testing-determinism`

### Integrate a backend API boundary

- `askr-agent-execution`
- `askr-api-integration`
- `askr-query-mutation` or `askr-resources-data`
- `askr-auth-access` when auth or permission policy shapes the boundary
- `askr-testing-determinism`

### Build a CRUD screen

- `askr-agent-execution`
- `askr-project-structure`
- `askr-forms-tables-crud`
- `askr-page-actions` for native form submissions or `askr-query-mutation` for client API writes
- `askr-error-loading-empty`
- `askr-testing-determinism`

### Apply theming and solved primitives

- `askr-agent-execution`
- `askr-theming`
- `askr-ui-composition`
- `askr-accessibility`
- `askr-testing-determinism`

### Build uploads and generated artifacts

- `askr-agent-execution`
- `askr-file-upload-artifacts`
- `askr-api-integration`
- `askr-error-loading-empty`
- `askr-testing-determinism`

### Build a metrics dashboard

- `askr-agent-execution`
- `askr-dashboard-charts`
- `askr-resources-data`
- `askr-error-loading-empty`
- `askr-testing-determinism`

### Harden accessibility on an interactive surface

- `askr-agent-execution`
- `askr-accessibility`
- `askr-ui-composition`
- `askr-testing-determinism`

### Review generated output for architecture drift

- `askr-agent-execution`
- `askr-project-structure`
- `askr-routing-layouts`
- `askr-testing-determinism`

Run:

```bash
askr skills review reject-parallel-architecture --cwd ./candidate-app
```

### Scaffold or repair CLI and Vite wiring

- `askr-agent-execution`
- `askr-cli-vite`
- `askr-testing-determinism`

### Translate React-shaped code into Askr

- `askr-agent-execution`
- `askr-mental-model`
- `askr-migration-react`
- `askr-project-structure`
- `askr-testing-determinism`

## Start a new application

```bash
# Create a full-featured application starter
askr create startkit my-app
cd my-app
npm run dev
```

Choose optional skills with `gh skill install askrjs/askr`.

## Learn state and routing with a counter

```bash
askr create minimal my-counter
cd my-counter
npm run check
npm run dev
```

## Start an SPA with a dashboard

```bash
askr create spa my-spa
cd my-spa
npm run dev
```

## Add a page to an SPA branch

```bash
askr add page audit-log --cwd ./my-spa
askr add page ops/review-queue --branch public --cwd ./my-spa
```

The generator writes the page file and updates the owning `_routes.tsx` file so
the route is live immediately.

## Update agent skills

```bash
gh skill update askr-routing-layouts
```

## Generate a static site

```bash
# Create an SSG project
askr create ssg my-site
cd my-site

# Build static output
npm run build

# Or run SSG directly with a config
askr ssg --config ./ssg.config.ts --output ./dist/static
```

The config must provide the canonical `siteUrl`; the CLI aligns `sitemap.xml`
with rendered canonical links and writes `.askr/ssg-output.json` alongside the
route HTML and build metadata. Configure per-route
SEO fields or exclusions through `sitemap.routes`, and use `sitemap: false`
only when the deployment intentionally has no sitemap.

## Build and preview

```bash
npm run build
npm run preview
```

## See also

- [create](./create.md)
- [project validation](./guardrails.md)
- [skills](./skills.md)
- [add](./add.md)
- [SSG guide](https://github.com/askrjs/askr/tree/main/docs/guides/ssg.md)
