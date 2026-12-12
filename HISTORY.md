# Where to find Askr history

The consolidation merge `4a299ae0048ef61cb70a49adefbf0c0c5326f5ed` joins the runtime
and 21 imported main branches. The original commit IDs, authors, dates and
trees are intact. The paths inside those commits still start at each former
repository root. Preserve the merge ancestry when integrating this branch.

Use the source tip below for a file's history before consolidation. For example,
to trace the UI slider across its old path, run

```sh
git log 161f4d2c5 -- src/components/slider/slider.tsx
git blame packages/ui/src/components/slider/slider.tsx
```

Issue and pull request numbers in old commits refer to the original repository.
Use the links below to look them up. Release tags and unmerged topic branches
remain in the original repositories.

| Current directory | Original main tip | Issue history | Pull request history |
| --- | --- | --- | --- |
| [`packages/askr`](packages/askr/) | [`226430e58`](https://github.com/askrjs/askr/commit/226430e58db13696d0edcb7c0611651cff330f0c) | [askr issues](https://github.com/askrjs/askr/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr/pulls?q=is%3Apr) |
| [`packages/auth`](packages/auth/) | [`bc583bb04`](https://github.com/askrjs/askr-auth/commit/bc583bb04b389123b6f6a7a6d9d0178453916846) | [askr-auth issues](https://github.com/askrjs/askr-auth/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-auth/pulls?q=is%3Apr) |
| [`packages/charts`](packages/charts/) | [`1e6d090c0`](https://github.com/askrjs/askr-charts/commit/1e6d090c025e49cb6075e544708e747225d2e87c) | [askr-charts issues](https://github.com/askrjs/askr-charts/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-charts/pulls?q=is%3Apr) |
| [`packages/cli`](packages/cli/) | [`af8d23f45`](https://github.com/askrjs/askr-cli/commit/af8d23f45aabdef75655b2d542cd55d96c0248d1) | [askr-cli issues](https://github.com/askrjs/askr-cli/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-cli/pulls?q=is%3Apr) |
| [`packages/fetch`](packages/fetch/) | [`200cb820d`](https://github.com/askrjs/askr-fetch/commit/200cb820d0a18e35a908b5359f1585bfc98af4ce) | [askr-fetch issues](https://github.com/askrjs/askr-fetch/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-fetch/pulls?q=is%3Apr) |
| [`packages/i18n`](packages/i18n/) | [`f9334f7fa`](https://github.com/askrjs/askr-i18n/commit/f9334f7fa896a6f5fa483f1c0e6b8630061101b4) | [askr-i18n issues](https://github.com/askrjs/askr-i18n/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-i18n/pulls?q=is%3Apr) |
| [`packages/lint`](packages/lint/) | [`441f73010`](https://github.com/askrjs/askr-lint/commit/441f73010936ed9a2c9fe94aedd71172d08b7370) | [askr-lint issues](https://github.com/askrjs/askr-lint/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-lint/pulls?q=is%3Apr) |
| [`packages/logos`](packages/logos/) | [`e56fad37b`](https://github.com/askrjs/askr-logos/commit/e56fad37b5b8ca46b148ad05cc7c0ba98f3ee86a) | [askr-logos issues](https://github.com/askrjs/askr-logos/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-logos/pulls?q=is%3Apr) |
| [`packages/lucide`](packages/lucide/) | [`f96a26a9e`](https://github.com/askrjs/askr-lucide/commit/f96a26a9e8ab1b790c344b30e8f4352f290c17be) | [askr-lucide issues](https://github.com/askrjs/askr-lucide/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-lucide/pulls?q=is%3Apr) |
| [`packages/monaco`](packages/monaco/) | [`37ebccc06`](https://github.com/askrjs/askr-monaco/commit/37ebccc0662f98048807cda46bb453f81d69db7a) | [askr-monaco issues](https://github.com/askrjs/askr-monaco/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-monaco/pulls?q=is%3Apr) |
| [`packages/node`](packages/node/) | [`74fb907af`](https://github.com/askrjs/askr-node/commit/74fb907af1538604dfc7d2f4be7051aaf33d1fbb) | [askr-node issues](https://github.com/askrjs/askr-node/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-node/pulls?q=is%3Apr) |
| [`packages/orm`](packages/orm/) | [`253096abc`](https://github.com/askrjs/askr-orm/commit/253096abcff1f9875d98cf86fe6deaa7c7f3cf44) | [askr-orm issues](https://github.com/askrjs/askr-orm/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-orm/pulls?q=is%3Apr) |
| [`packages/otel`](packages/otel/) | [`8939c5a2f`](https://github.com/askrjs/askr-otel/commit/8939c5a2f13b8c11240c6d55b84eed956e5e1518) | [askr-otel issues](https://github.com/askrjs/askr-otel/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-otel/pulls?q=is%3Apr) |
| [`packages/schema`](packages/schema/) | [`62b995b62`](https://github.com/askrjs/askr-schema/commit/62b995b628856e31e372e739577c70235fe996c3) | [askr-schema issues](https://github.com/askrjs/askr-schema/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-schema/pulls?q=is%3Apr) |
| [`packages/server`](packages/server/) | [`ff67be388`](https://github.com/askrjs/askr-server/commit/ff67be388396323c9d5fc99e2c1882059422acb1) | [askr-server issues](https://github.com/askrjs/askr-server/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-server/pulls?q=is%3Apr) |
| [`packages/testing`](packages/testing/) | [`af7832b53`](https://github.com/askrjs/askr-testing/commit/af7832b535e5730994ccdaa393680db38581d278) | [askr-testing issues](https://github.com/askrjs/askr-testing/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-testing/pulls?q=is%3Apr) |
| [`packages/themes`](packages/themes/) | [`e0b8585e8`](https://github.com/askrjs/askr-themes/commit/e0b8585e84e0534067a4a21c92a05a152aaebd3f) | [askr-themes issues](https://github.com/askrjs/askr-themes/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-themes/pulls?q=is%3Apr) |
| [`packages/ui`](packages/ui/) | [`161f4d2c5`](https://github.com/askrjs/askr-ui/commit/161f4d2c5ec4ea95319e8de7615859a1f42a57c3) | [askr-ui issues](https://github.com/askrjs/askr-ui/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-ui/pulls?q=is%3Apr) |
| [`packages/vite`](packages/vite/) | [`a9f48066e`](https://github.com/askrjs/askr-vite/commit/a9f48066e39791a8468245453bbf0f4069ce0871) | [askr-vite issues](https://github.com/askrjs/askr-vite/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-vite/pulls?q=is%3Apr) |
| [`examples`](examples/) | [`7b79bceb4`](https://github.com/askrjs/askr-examples/commit/7b79bceb4a52215c45580c676fc41e250329999c) | [askr-examples issues](https://github.com/askrjs/askr-examples/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/askr-examples/pulls?q=is%3Apr) |
| [`examples/destroyer`](examples/destroyer/) | [`5e34357a8`](https://github.com/askrjs/destroyer/commit/5e34357a8cdeea31437d8f43a8515e54476a5986) | [destroyer issues](https://github.com/askrjs/destroyer/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/destroyer/pulls?q=is%3Apr) |
| [`.github/release`](.github/release/) | [`be901914a`](https://github.com/askrjs/actions/commit/be901914ab5f1d6aa101853cfc96732f1d05c348) | [actions issues](https://github.com/askrjs/actions/issues?q=is%3Aissue) | [PRs](https://github.com/askrjs/actions/pulls?q=is%3Apr) |
