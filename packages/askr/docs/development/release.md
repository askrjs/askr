# Release

## Versioning

Askr packages follow semantic versioning.

| Change type                  | Version bump |
| ---------------------------- | ------------ |
| Breaking API change          | Major        |
| New feature, backward-compat | Minor        |
| Bug fix, internal change     | Patch        |

## Staged publishing

Prepare the packages together using the [versioning guide](./platform-versioning.md).
The manual [publish workflow](../../../../.github/workflows/publish.yml) runs
on a green `main` commit and stages the public workspaces at one version.
A maintainer approves each package in npm using 2FA.

Follow the [coordinated release guide](./coordinated-release.md) for
verification, trusted publisher setup, approval order, and recovery.
