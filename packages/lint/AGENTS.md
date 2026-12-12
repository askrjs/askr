# AGENTS.md

`@askrjs/lint` provides Askr-specific lint rules through `vp lint`. Use the
plugin APIs from `vite-plus/lint/plugins` and the rule tester from
`vite-plus/lint/plugins-dev`.

Use the existing analyzer fixtures to verify canonical Askr bindings,
including named aliases and namespace imports where the rule supports them.
Rules that need another file or project configuration should use the
workspace analysis context. Report the finding on its owning file through
Vite+.

Run `npm run check` before declaring a change ready. Record public behavior
changes in `CHANGELOG.md`. A package version bump must have a matching
changelog section.
