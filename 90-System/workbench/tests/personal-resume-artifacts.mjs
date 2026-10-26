import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resolvePersonalResumeArtifacts,
  qualifyPersonalResumeContext,
} from "../scripts/personal-resume-artifacts.mjs";
const sha = "a".repeat(40),
  tree = "b".repeat(40);
test("resolver reads the exact failed original attempt and separate immutable backup/checkpoint IDs", async () => {
  for (const variant of [
    "valid",
    "retry",
    "missing",
    "expired",
    "drift",
    "active",
  ]) {
    const calls = [];
    const execute = resolvePersonalResumeArtifacts({
      runId: "123",
      runAttempt: "2",
      sha,
      env: {
        GITHUB_REPOSITORY: "provestx/unnc-year1",
        GITHUB_REF: "refs/heads/main",
        GITHUB_SHA: sha,
      },
      request: async (url, init) => {
        calls.push(url);
        assert.equal(init.method, undefined);
        assert.equal(init.body, undefined);
        if (url.endsWith("git/ref/heads/main"))
          return Response.json({
            object: { sha: variant === "drift" ? tree : sha },
          });
        if (url.includes("/artifacts?"))
          return Response.json({
            total_count: 2,
            artifacts: [
              { id: 11, name: "release-backup-123", expired: false },
              {
                id: 12,
                name:
                  variant === "missing"
                    ? "legacy-name"
                    : "personal-release-checkpoint-123-2",
                expired: variant === "expired",
              },
            ],
          });
        return Response.json({
          id: 123,
          run_attempt: variant === "retry" ? 3 : 2,
          head_sha: sha,
          head_branch: "main",
          repository: { full_name: "provestx/unnc-year1" },
          head_repository: { full_name: "provestx/unnc-year1" },
          path: ".github/workflows/publish-site.yml",
          event: "workflow_dispatch",
          status: variant === "active" ? "in_progress" : "completed",
          conclusion: "failure",
        });
      },
    });
    if (variant === "valid")
      assert.deepEqual(await execute, {
        backupArtifactId: 11,
        checkpointArtifactId: 12,
      });
    else await assert.rejects(execute, undefined, variant);
    assert.ok(calls.length <= 3);
  }
});
test("checkpoint qualification rejects historical incomplete context and changed original build identity", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "resume-artifacts-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const checkpointDirectory = path.join(directory, "checkpoint");
  fs.mkdirSync(checkpointDirectory);
  const record = {
    contextVersion: 2,
    runId: "123-2",
    mainSha: sha,
    sha,
    tree,
    validation: { runId: 120, runAttempt: 1, artifactId: 25 },
  };
  const filename = path.join(checkpointDirectory, "personal-context.json");
  for (const variant of [
    "valid",
    "legacy",
    "artifact",
    "attempt",
    "ambiguous",
  ]) {
    fs.writeFileSync(
      filename,
      JSON.stringify({
        ...record,
        ...(variant === "legacy" ? { contextVersion: 1 } : {}),
      }),
    );
    if (variant === "ambiguous")
      fs.writeFileSync(
        path.join(checkpointDirectory, "personal-continuation-122-1.json"),
        "{}",
      );
    const execute = qualifyPersonalResumeContext({
      directory,
      checkpointDirectory,
      originalRunId: "123-2",
      sha,
      env: { GITHUB_REPOSITORY: "provestx/unnc-year1" },
      verify: async () => ({
        ...record.validation,
        sha,
        tree,
        mainSha: sha,
        ...(variant === "artifact" ? { artifactId: 99 } : {}),
        ...(variant === "attempt" ? { runAttempt: 2 } : {}),
      }),
    });
    if (variant === "valid") {
      assert.deepEqual(await execute, {
        sourceSha: sha,
        sourceTree: tree,
        buildRunId: 120,
        buildArtifactId: 25,
        contextFile: "personal-context.json",
      });
      assert.deepEqual(
        JSON.parse(
          fs.readFileSync(path.join(directory, "personal-context.json")),
        ),
        record,
      );
    } else await assert.rejects(execute, undefined, variant);
  }
});
test("independent continuation workflow preserves exact IDs and checkpoints after failure, and never executes a migration", () => {
  const workflow = fs.readFileSync(
    new URL(
      "../../../.github/workflows/resume-personal-release.yml",
      import.meta.url,
    ),
    "utf8",
  );
  const inspection = workflow.split("  inspect:")[1].split("  resume:")[0];
  assert.doesNotMatch(inspection, /CLOUDFLARE_API_TOKEN|lease|mjs resume\n/);
  assert.match(workflow, /needs: inspect/);
  assert.match(
    workflow,
    /group: publish-site\n      cancel-in-progress: false/,
  );
  assert.equal((workflow.match(/artifact-ids:/g) ?? []).length, 5);
  assert.match(workflow, /personal-release-workflow.mjs resume/);
  assert.doesNotMatch(
    workflow,
    /migrations apply|mjs (?:prepare|publish)\n|RELEASE_VALIDATION_RUN_ID|npm run build/,
  );
  assert.match(
    workflow,
    /if: always\(\).*steps.continuation.outcome != 'skipped'/,
  );
  assert.match(
    workflow,
    /personal-release-checkpoint-\$\{\{ github.run_id \}\}-\$\{\{ github.run_attempt \}\}/,
  );
});
