import assert from "node:assert/strict";
import test from "node:test";
import { published, releaseVersion } from "../tooling/release.ts";

const candidate = {
  name: "@askrjs/askr",
  version: "1.0.0",
  integrity: "sha512-abc",
  filename: "askr.tgz",
};
const registry = (gitHead: string, integrity: string) => async () =>
  Response.json({ gitHead, dist: { integrity } });

test("a release needs at least one package and one shared version", () => {
  assert.throws(() => releaseVersion([]));
  assert.throws(() => releaseVersion([candidate, { ...candidate, version: "2.0.0" }]));
  assert.equal(releaseVersion([candidate, { ...candidate, name: "@askrjs/ui" }]), "1.0.0");
});

test("a retry skips a published package only for the same commit and bytes", async () => {
  assert.equal(await published(candidate, "abc", registry("abc", candidate.integrity)), true);
  await assert.rejects(
    published(candidate, "abc", registry("other", candidate.integrity)),
    /collision/,
  );
  await assert.rejects(published(candidate, "abc", registry("abc", "sha512-other")), /collision/);
});

test("a missing version can be staged but a registry failure stops the release", async () => {
  assert.equal(
    await published(candidate, "abc", async () => new Response(null, { status: 404 })),
    false,
  );
  await assert.rejects(
    published(candidate, "abc", async () => new Response(null, { status: 503 })),
    /503/,
  );
});
