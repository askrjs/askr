# Working in Askr

Use Node 24+ and npm 12 at the repository root. Install with `npm ci`, then
run `npm run build` before testing consumers. Run the package's checks in its directory.

- Keep public names, exports and version ranges in each package manifest.
- Import sibling packages through published entry points. Keep examples private.
- Maintain the root lockfile and order workspaces after their dependencies.
- Run `npm run check:workspace` after changing package boundaries. Run
  `npm run check -w destroyer` for full-stack changes.
- Pair version changes with a dated entry in the package's CHANGELOG.md.
- Keep repository tooling at the root. Use `tooling/` for shared scripts and `lint/` for repository rules.
- Test observable behavior and public contracts. Use lint for static boundaries. Avoid assertions about source text, wording, or directory layout.
- Keep package tests in `tests/` and benchmarks in `benches/`. Start flat and group distinct environments or workloads as needed. Use `tests/fixtures/` for test data and `benches/shared/` for shared benchmark helpers.
- Keep changes focused and cover behavior changes with regression tests.
