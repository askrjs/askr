# Project validation

New projects include the Askr preset in `vite.config.ts` and ship a `check`
task. Use these commands from the project directory.

```sh
vp lint
vp lint --fix
vp run check
```

`vp lint` reports the project's Askr and Vite+ lint findings. The generated
`check` task fails on lint warnings, then runs type checking, tests, and the
build. If your project uses Askr ORM, add `askr database validate` to the task
to validate database artifacts.

## Migrate from CLI validation

| Previous command              | Replacement                                               |
| ----------------------------- | --------------------------------------------------------- |
| `askr analyze --check`        | `vp lint --deny-warnings`                                 |
| `askr analyze --json --check` | `vp lint --deny-warnings --format json`                   |
| `askr doctor`                 | `vp env doctor node`, `vp lint`, and `askr skills status` |
| `askr repair`                 | `vp lint --fix` and follow remaining diagnostics          |
| `askr check`                  | `vp run check`                                            |

For an existing application, add `@askrjs/lint` as a development dependency
and load `askrLint` in the `lint` section of your Vite+ config. Use lint paths
or run the command from the desired workspace. Move severity overrides into
`lint.rules`. For scripts that consume the old Askr JSON schema or apply
transactional configuration fixes, use the `@askrjs/lint/project` API.
See the [Askr Lint setup guide](https://github.com/askrjs/askr-lint#readme).

Update bundled skills with `askr skills sync`. Diagnose Node setup with
`vp env doctor node` and verify the project's selected package manager and
committed lockfile when installing dependencies.
