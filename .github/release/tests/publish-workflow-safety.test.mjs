import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const workflowUrl = new URL("../.github/workflows/publish-package.yml", import.meta.url);

test("should ensure the publish workflow does not execute caller-selected commands", async () => {
  const workflow = await readFile(workflowUrl, "utf8");
  assert.doesNotMatch(workflow, /^\s+release-command:/m);
  assert.doesNotMatch(workflow, /run:\s*\$\{\{\s*inputs\./);
  assert.match(workflow, /name: Run complete release gate\n\s+run: npm run check/);
  assert.match(
    workflow,
    /name: Stage package on npm\n\s+run: npm stage publish --provenance --access public --registry=https:\/\/registry\.npmjs\.org/,
  );
  assert.doesNotMatch(workflow, /actions\/publish-package/);
  assert.doesNotMatch(workflow, /npm (?:publish|stage approve)\b/);
});

test("should ensure write and OIDC permissions are isolated to the post-verification job", async () => {
  const workflow = await readFile(workflowUrl, "utf8");
  const verifyStart = workflow.indexOf("\n  verify:");
  const publishStart = workflow.indexOf("\n  publish:");
  assert.ok(verifyStart > 0 && publishStart > verifyStart);

  const verifyJob = workflow.slice(verifyStart, publishStart);
  const publishJob = workflow.slice(publishStart);
  assert.doesNotMatch(verifyJob, /contents:\s*write/);
  assert.doesNotMatch(verifyJob, /id-token:\s*write/);
  assert.match(publishJob, /needs: verify/);
  assert.match(publishJob, /environment:\s*npm/);
  assert.match(publishJob, /contents:\s*write/);
  assert.match(publishJob, /id-token:\s*write/);
});

test("should ensure browser release gates install every supported Playwright engine", async () => {
  const workflow = await readFile(workflowUrl, "utf8");
  const verifyStart = workflow.indexOf("\n  verify:");
  const publishStart = workflow.indexOf("\n  publish:");
  const verifyJob = workflow.slice(verifyStart, publishStart);
  const publishJob = workflow.slice(publishStart);
  const installCommand =
    /npx playwright install --with-deps chromium firefox webkit/;
  assert.match(verifyJob, installCommand);
  assert.match(publishJob, installCommand);
});


const verifiedWorkflowUrl = new URL("../.github/workflows/publish-verified-package.yml", import.meta.url);

test("should gate artifact preparation on completed main CI and isolate npm upload permissions", async () => {
  const workflow = await readFile(verifiedWorkflowUrl, "utf8");
  const [, prepare, publish] = workflow.split(/\n  (?:prepare|publish):/);
  assert.match(prepare, /actions: read/);
  assert.match(prepare, /actions\/require-main-ci@/);
  assert.ok(prepare.indexOf("Require green main CI") < prepare.indexOf("Install dependencies"));
  assert.doesNotMatch(prepare, /contents: write|id-token: write/);
  assert.doesNotMatch(workflow, /npm test|npm run check\b|playwright install|uses: .\/\.github\/workflows\/ci\.yml/);
  assert.match(publish, /needs: prepare/);
  assert.match(publish, /environment: npm/);
  assert.match(publish, /id-token: write/);
  assert.ok(publish.indexOf("Verify archive digest") < publish.indexOf("Create release tag"));
  assert.ok(publish.indexOf("Create release tag") < publish.indexOf("Stage verified archive on npm"));
  assert.match(publish, /npm stage publish \.\/package\.tgz --ignore-scripts --provenance --access public --registry=https:\/\/registry\.npmjs\.org/);
  assert.doesNotMatch(workflow, /npm (?:publish|stage approve)\b/);
  assert.doesNotMatch(publish, /npm (?:ci|install|run|pack)\b/);
});

test("should report a staged release only after npm accepts the archive", async (t) => {
  const workflow = await readFile(verifiedWorkflowUrl, "utf8");
  const step = workflow.match(/- name: Stage verified archive on npm\n[^\n]+\n\s+shell: bash\n\s+run: \|\n((?: {10}[^\n]*\n)+)/);
  assert.ok(step);
  const script = step[1].replace(/^ {10}/gm, "");
  const directory = await mkdtemp(join(tmpdir(), "askr-stage-summary-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  for (const status of [0, 1]) {
    const summary = join(directory, `${status}.md`);
    const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", `npm() { return ${status}; }\n${script}`], {
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
      encoding: "utf8",
    });
    assert.equal(result.status, status, result.stderr);
    if (status === 0) {
      assert.match(await readFile(summary, "utf8"), /The archive is staged\./);
    } else {
      await assert.rejects(readFile(summary), { code: "ENOENT" });
    }
  }
});
