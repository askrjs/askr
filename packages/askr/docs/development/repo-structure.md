# Repository structure

The [workspace root](../../../../README.md) owns installation, the npm lockfile,
repository hooks, formatting and lint commands. See the [history index](../../../../HISTORY.md)
for commits from the original repositories.

- `packages/askr` owns the runtime and platform documentation.
- Each directory in `packages/` contains a separately published npm package.
- `packages/cli/templates` contains complete projects copied to user applications.
- `examples/` contains private applications, including Destroyer. Shared example checks live in `examples/tests`.
- `lint/` holds repository rules. `packages/lint` is the published plugin.
- `tooling/` and `tests/` hold shared TypeScript tools and workspace checks.

Use public package imports between workspaces. Run `npm ci` and `npm run build`
at the root, then `npm run check -w @askrjs/askr` for runtime checks.
See [core source layout](./core-layout.md), [contributing](../../../../CONTRIBUTING.md)
and [coordinated releases](./coordinated-release.md).
