# Working in Askr

Use Node 24+ and npm 12 at the repository root. Install with `npm ci`, then
run `npm run build` before testing consumers. Read the relevant package's
AGENTS.md for conventions and run its checks in that directory.

- Keep public names, exports and version ranges in each package manifest.
- Import sibling packages through published entry points. Keep examples private.
- Maintain the root lockfile and order workspaces after their dependencies.
- Run `npm run test:workspace` after changing package boundaries. Run
  `npm run check -w destroyer` for full-stack changes.
- Pair version changes with a dated entry in the package's CHANGELOG.md.
- Keep changes focused and cover behavior changes with regression tests.
