# @askrjs/cli

The unified CLI for the Askr platform.

## Contents

- [Overview](./overview.md) - Philosophy, install, and core commands
- [create](./create.md) - Scaffold a new project from a template
- [Agent skills](./skills.md) - Choose, install and update skills with GitHub CLI
- [Writing an Askr skill](./skill-system-design.md) - Teach one decision with Bad and Good examples
- [skill-review-prompts](./skill-review-prompts.md) - Golden prompts for auditing the skill system
- [add](./add.md) - Generate feature code into an existing project
- [Project validation](./guardrails.md) - Lint with Vite+ and migrate from CLI validation
- [generate](./generate.md) - Generate a typed client from an OpenAPI document
- [openapi](./openapi.md) - Export deterministic OpenAPI YAML
- [database](./database.md) - Validate, generate, and apply project-owned database history
- [ssg](./ssg.md) - Atomically publish static routes and sitemap artifacts
- [update](./update.md) - Plan and apply manifest-only dependency updates
- [Workflows](./workflows.md) - End-to-end CLI workflows
- [Releasing](./releasing.md) - Changelog, verification, and trusted-publishing checklist

## Quick start

Try a counter with one route and one test.

```bash
npm install -g @askrjs/cli
askr create minimal my-counter
cd my-counter
npm run check
npm run dev
```

For the default product starter, run `askr create startkit my-app`.
Choose agent skills with `gh skill install askrjs/askr`.
