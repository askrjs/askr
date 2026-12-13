# Agent skills

Choose a skill interactively with `gh skill install askrjs/askr`, or install
one [Askr skill](https://github.com/askrjs/askr/tree/main/skills) for Codex
from your application repository.

```sh
gh skill install askrjs/askr askr-routing-layouts --agent codex --scope project
gh skill list
gh skill update askr-routing-layouts --dry-run
gh skill update askr-routing-layouts
```

Use `--scope user` to make a skill available across projects or `--all`
in place of a skill name to install the full catalog. GitHub CLI prefers
the latest release. For unreleased skills, add `--pin <commit-sha>` or
install from an Askr checkout with `gh skill install ./skills --from-local --all --agent codex`.

## Migrating from CLI-managed skills

Remove `--no-skills` from create scripts. Existing project `skills/` files
stay in place. Compare local edits before retiring old copies. Install the
skills you use through GitHub CLI so it can track their source. For pinned
installs use `gh skill update <name> --unpin` to resume updates.

## Choose a skill

Start with the problem in front of you. Each skill pairs a **Bad** example
with a **Good** one for the same task. If selection moves to the wrong row
after a sort, start with `askr-runtime-reactivity`. If a successful save
leaves a second view out of date, start with `askr-query-mutation`.

### Foundation sequence

For an unfamiliar app, these skills follow a change from the entry point
through rendering and verification.

- `askr-agent-execution`
- `askr-mental-model`
- `askr-project-structure`
- `askr-routing-layouts`
- `askr-runtime-reactivity`
- `askr-testing-determinism`

### Core workflows

- `askr-resources-data`
- `askr-query-mutation`
- `askr-error-loading-empty`
- `askr-forms-tables-crud`
- `askr-auth-access`
- `askr-theming`
- `askr-ui-composition`
- `askr-ssr-ssg`
- `askr-realtime-streaming`
- `askr-agent-workflows`

### Domain add-ons

- `askr-api-integration`
- `askr-page-actions`
- `askr-webmcp`
- `askr-observability-debugging`
- `askr-file-upload-artifacts`
- `askr-env-config`
- `askr-dashboard-charts`
- `askr-accessibility`
- `askr-design-system`
- `askr-cli-vite`
- `askr-migration-react`
- `askr-app-builder`

## Review a generated app

The builder brief from `askr create --prompt ...` recommends skills for the
chosen starter. To review the generated application, choose a
[review prompt](./skill-review-prompts.md) that matches the task.

```sh
askr skills review list
askr skills review foundation --cwd ./candidate-app
askr skills review reject-react-query --cwd ./scratch-output --json
```

The CLI scans application files for expected and discouraged patterns.
It skips skill directories. Confirm findings by trying the affected
interaction in the app.

## See also

- [CLI overview](./overview.md)
- [create](./create.md)
- [Writing an Askr skill](./skill-system-design.md)
