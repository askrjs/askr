# update

`askr outdated`, `askr update`, and `askr upgrade` manage dependency updates with Askr-owned logic and no install
step. `outdated` is read-only, `update` writes safe changes, and `upgrade` finds
the newest jointly peer-compatible dependency set.

```bash
askr outdated
askr update
askr upgrade
askr upgrade --force
askr update vite "@types/*"
askr update --workspace "@scope/app"
askr update --tag next
askr update --cwd ./packages/app
askr update --json
```

## Options

| Option               | Behavior                                                 |
| -------------------- | -------------------------------------------------------- |
| `--cwd <dir>`        | Start project discovery from another directory.          |
| `--workspace <glob>` | Select workspace package names. Repeat for more filters. |
| `--tag <tag>`        | Resolve every selected package through this dist-tag.    |
| `--json`             | Write one deterministic result object to stdout.         |
| `--force`, `-f`      | On `upgrade` only, use tag targets without peer checks.  |

Positional package names are minimatch patterns. When any are supplied, they
select the package set directly and override matching persistent ignores.

## Workspace discovery

Starting at `--cwd` or the current directory, the command finds the nearest
containing workspace root. If there is no workspace root, it uses the nearest
`package.json`. Both `package.json#workspaces` forms and
`pnpm-workspace.yaml#packages` are supported.

The root manifest is always included. Only declared workspace globs are mapped;
undeclared siblings, `node_modules`, and build output are not recursively
scanned. Use the root package name with `--workspace` to select only the root.
Duplicate workspace names, malformed manifests, and invalid workspace
declarations fail before registry access.

The updater scans `dependencies`, `devDependencies`, `optionalDependencies`,
and `peerDependencies`. Discovered workspace names and local protocols are
treated as local. npm aliases and unsupported ranges are reported for manual
review.

## Policy

Policy is read only from the selected workspace root:

```json
{
  "askr": {
    "update": {
      "ignore": ["typescript", "@types/*"],
      "tags": {
        "vite-plus": "next"
      }
    }
  }
}
```

`--tag` overrides configured package tags. An explicit positional package
selection overrides ignores. Selection is strict: packages outside that set
may constrain peer resolution but are never rewritten. Otherwise package tags take precedence over the
default `latest` tag.

## Compatibility and range changes

The selected dist-tag is compared with the version npm installs for each
current specification. A stable-package major change is breaking. Before `1.0`,
a minor change is breaking and a patch change is compatible.

`update` chooses the newest non-breaking release up to the tag target, and
rewrites the range to it even when the target itself is breaking. The newer
breaking release is still reported: the row is `safe` and names it when there is
something to write, and `breaking` when there is not. `outdated` previews exactly
what `update` would write.

### Only versions npm would install

The command never assumes an installed version that npm would not pick. For a
range, npm installs the `latest` tag when it satisfies the range, and otherwise
the highest version that does, passing over deprecated ones while another fits.
A version is chosen only if npm would install exactly it from the specification
left in `package.json`, rewritten or not. So a range is never resolved to an
older release to satisfy a peer: the package asking for it is held back and
reported as `manual`. An exact pin can take any eligible version. The `allowed`
version in the output is npm's pick for the current specification. A tag other
than `latest` that npm would not install for the rewritten range is `manual`.
When a project names a package in several sections, `devDependencies`, then
`optionalDependencies`, `dependencies`, and `peerDependencies` decide what is
installed.

A `||` range never loses or lowers its highest clause under `update` or
`upgrade`. If the tag target is
below that clause, the range is left alone and reported as `manual`.

A release newer than the tag target is never chosen. `update` and `upgrade` do
not choose a prerelease or a deprecated release unless it is the tag target or
the declared version; a prerelease in either place also admits other prereleases
of the same version. The output names the newest release passed over this way.

| Current specification    | `askr update` result                         | `askr upgrade` result                              |
| ------------------------ | -------------------------------------------- | -------------------------------------------------- |
| Exact version            | Exact target                                 | Exact target                                       |
| Caret, tilde, or x-range | Preserve its style around the target         | Rebase the same style                              |
| One bounded interval     | Rebase to `>=target <next-breaking-boundary` | Rebase to `>=target <next-breaking-boundary`       |
| Simple OR union          | Change only its highest clause               | Replace the union using its highest clause's style |
| Wildcard or tracking tag | No manifest change                           | No manifest change                                 |
| Complex or hyphen range  | Manual review                                | Manual review                                      |

A rewritten bounded interval gets a new floor and a new ceiling; a ceiling you
had set higher, such as `<3` around a `1.x` target, is replaced too. A
`peerDependencies` range that already admits the chosen version is left as it
is, so its floor stays.

`update`, `outdated`, and normal `upgrade` solve required peer dependencies
jointly within each workspace.
`upgrade` considers the versions from the declared floor up to the selected tag
target that npm could install; `update` considers only those that are not
breaking. Missing
optional peers are allowed. A missing required peer holds back the package that
asks for it.

A chosen set never breaks a range that was satisfied before. A range is only
ignored while neither the package declaring it nor the one it names changes.
Local workspaces count: their versions satisfy ranges, and the
`peerDependencies` of a workspace the project depends on constrain that project.
Its `dependencies` do not, because npm can install a second copy.

The ordinary `dependencies` of a registry package never hold it back either. For
a dependency declared with a range, npm's choice decides and they are ignored.
They can decide the version of an exactly pinned dependency. After peers are
solved, a pin takes the newest eligible version that every chosen package
depending on it accepts, even when that leaves it where it is, and the output says
which package asked. Other exact pins tied to it by peer ranges move with it. If
those packages disagree, or a peer range rules the version out, the pin takes the
newest version that peers allow.

Among the sets that satisfy these rules, the command prefers, in order:

1. the most dependencies moved above the version npm installs for them now;
2. then, taking packages in name order, the newest version for each.

A dependency can always stay where it is. Compatible independent groups advance even when another group
is blocked, and blocked rows report the concrete peer requirement.

The search is bounded. When a tightly conflicting group exhausts its budget, the
best compatible set found is still used. The output names the affected packages,
and their JSON reasons say that a newer set may exist. The result depends only on the manifests and registry metadata,
not on their order or on timing.

`askr upgrade --force` bypasses these checks and writes each selected tag target
directly: peer conflicts, missing peers, what npm would install, and the highest
`||` clause. When npm would install another version for a range it writes, the
row says which. It still preserves supported range styles and the manifest-only,
strict-selection, transactional-failure boundaries. `--tag` continues to select
the target used by force mode.

## npm configuration and failures

The command loads npm's project, user, global, environment, proxy, TLS, cache,
scoped-registry, and authentication configuration with npm's own configuration
stack, then reads the registry itself; it does not run an `npm` executable.
Metadata is requested once per package in each run and follows npm's cache
rules: a cached copy is used while the registry's cache headers allow it, and
the `prefer-online`, `prefer-offline` and `offline` settings apply. `maxsockets`
limits how many packages are requested at once (15 by default).

Any required registry, tag, configuration, or write failure exits `1`. Registry,
configuration and staging failures leave manifests unchanged. If replacement
fails, completed replacements are restored from original copies. If restoration
also fails, the error names each target and its preserved recovery copy; restore
those files before retrying. Diagnostics never
include npm configuration, headers, tokens, or credential-bearing registry
URLs. A successful scan or write exits `0`, even when safe or breaking updates
remain.

In JSON mode stdout contains one object with the root, selected workspaces,
summary counts, sorted package decisions, selected tag targets, each occurrence's
chosen compatible version, applied occurrence count, and sanitized errors.
Human output shows both chosen and latest versions when compatibility selects a
fallback. Diagnostics go to stderr.

## Manifest-only boundary

Writes are value-only JSON edits that preserve unrelated formatting, key order,
line endings, indentation, and trailing-newline state. All registry resolution
and planning finishes before temporary files are staged. Multi-manifest writes
save original copies before replacing files deterministically and roll back
completed replacements if a later replacement fails. A manifest changed since
the planning read is rejected before replacements begin. Existing POSIX permission bits
are preserved, and newly created files respect the current umask.

Abrupt process termination after replacement begins can leave some replacements
applied. Complete original copies
remain beside the targets as `.<filename>.askr-rollback-<id>` files. After verifying
their contents, restore the affected targets and remove the abandoned
`.<filename>.askr-change-<id>` replacement files from that interrupted operation
before retrying. Recovery after termination is manual; the next writer can
recover the dead process's locks. These file-update guarantees do not qualify
directory publication or filesystem power-loss durability.

Neither mutation command writes lockfiles, installs dependencies, runs lifecycle
scripts, or manages overrides, resolutions, catalogs, `packageManager`, or
interactive selection. Named dist-tags are the supported prerelease channel.
