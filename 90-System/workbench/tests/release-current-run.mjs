import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  verifiedCurrentRunBuild,
  verifiedContinuationBuild,
  verifiedReleaseSource,
} from "../scripts/release-ci-status.mjs";
import { verifyTestedBuild } from "../scripts/release-tested-build.mjs";
const sha = "a".repeat(40),
  head = "b".repeat(40),
  tree = "c".repeat(40),
  repository = "provestx/unnc-year1";
const runId = 101,
  runAttempt = 2,
  artifactName = `workbench-build-${sha}-${runId}-${runAttempt}`;
function fixture(mutate = () => {}) {
  let mainReads = 0;
  return async (url) => {
    const route = url.split(`/repos/${repository}/`)[1];
    const pr = {
      number: 185,
      merged: true,
      merged_at: "2026-10-26T10:00:00Z",
      merge_commit_sha: sha,
      base: { ref: "main", repo: { full_name: repository } },
      head: {
        ref: "ordinary-feature",
        sha: head,
        repo: { full_name: repository },
      },
    };
    let value;
    if (route === "git/ref/heads/main") {
      mainReads++;
      value = { object: { sha } };
    } else if (route.startsWith("commits/")) value = [pr];
    else if (route === "pulls/185") value = pr;
    else if (route.startsWith("git/commits/"))
      value = { sha: route.split("/").at(-1), tree: { sha: tree } };
    else if (route === "actions/workflows/publish-site.yml")
      value = { id: 10, path: ".github/workflows/publish-site.yml" };
    else if (route === `actions/runs/${runId}`)
      value = {
        id: runId,
        workflow_id: 10,
        run_attempt: runAttempt,
        head_sha: sha,
        head_branch: "main",
        event: "workflow_dispatch",
        path: ".github/workflows/publish-site.yml",
        status: "in_progress",
        conclusion: null,
        repository: { full_name: repository },
        head_repository: { full_name: repository },
      };
    else if (
      route === `actions/runs/${runId}/attempts/${runAttempt}/jobs?per_page=100`
    )
      value = {
        jobs: [
          {
            id: 501,
            name: "validate_build",
            run_id: runId,
            run_attempt: runAttempt,
            head_sha: sha,
            status: "completed",
            conclusion: "success",
            started_at: "2026-10-26T10:00:00Z",
            completed_at: "2026-10-26T10:05:00Z",
          },
        ],
      };
    else if (route === `actions/runs/${runId}/artifacts?per_page=100`)
      value = {
        artifacts: [
          {
            id: 601,
            name: artifactName,
            expired: false,
            created_at: "2026-10-26T10:04:59Z",
            workflow_run: { id: runId, head_sha: sha },
          },
        ],
      };
    else throw Error(`Unexpected route ${route}`);
    mutate(value, route, mainReads);
    return Response.json(value);
  };
}
const options = () => ({
  sha,
  repository,
  runId,
  runAttempt,
  request: fixture(),
});
test("successful current-attempt validation qualifies original artifact while publish run remains in progress", async () => {
  const expected = {
    sha,
    mainSha: sha,
    tree,
    runId,
    runAttempt,
    artifactId: 601,
    artifactName,
    validationScope: "targeted-main",
    fullRegression: false,
  };
  assert.deepEqual(await verifiedCurrentRunBuild(options()), expected);
  assert.deepEqual(
    await verifiedReleaseSource(options(), {
      RELEASE_VALIDATION_RUN_ID: String(runId),
      RELEASE_VALIDATION_RUN_ATTEMPT: String(runAttempt),
    }),
    expected,
  );
});
test("exact-main validation qualifies its merged tree when the PR head differs", async () => {
  const mergedTree = "d".repeat(40);
  const request = fixture((value, route) => {
    if (route === `git/commits/${sha}`) value.tree.sha = mergedTree;
  });
  const result = await verifiedCurrentRunBuild({ ...options(), request });
  assert.equal(result.sha, sha);
  assert.equal(result.tree, mergedTree);
  assert.equal(result.artifactId, 601);
});
test("one-time scopes still reject a merged tree that differs from the approved PR head", async () => {
  const previous = process.env.RELEASE_VALIDATION_SCOPE;
  process.env.RELEASE_VALIDATION_SCOPE = "repair-9faf-once";
  try {
    const request = fixture((value, route) => {
      if (route === `git/commits/${sha}`) value.tree.sha = "d".repeat(40);
    });
    await assert.rejects(
      verifiedCurrentRunBuild({ ...options(), request }),
      /differs from the merged PR head/,
    );
  } finally {
    if (previous === undefined) delete process.env.RELEASE_VALIDATION_SCOPE;
    else process.env.RELEASE_VALIDATION_SCOPE = previous;
  }
});
test("same-run qualification rejects wrong workflow/event/source/attempt, failed jobs and artifact ambiguity before production", async () => {
  const cases = [
    [
      "wrong workflow",
      (v, r) => {
        if (r === `actions/runs/${runId}`) v.workflow_id = 11;
      },
    ],
    [
      "wrong event",
      (v, r) => {
        if (r === `actions/runs/${runId}`) v.event = "push";
      },
    ],
    [
      "wrong SHA",
      (v, r) => {
        if (r === `actions/runs/${runId}`) v.head_sha = head;
      },
    ],
    [
      "wrong branch",
      (v, r) => {
        if (r === `actions/runs/${runId}`) v.head_branch = "ordinary-feature";
      },
    ],
    [
      "wrong attempt",
      (v, r) => {
        if (r === `actions/runs/${runId}`) v.run_attempt = 1;
      },
    ],
    [
      "foreign repository",
      (v, r) => {
        if (r === `actions/runs/${runId}`)
          v.head_repository.full_name = "other/fork";
      },
    ],
    [
      "failed validation",
      (v) => {
        if (v.jobs) v.jobs[0].conclusion = "failure";
      },
    ],
    [
      "skipped validation",
      (v) => {
        if (v.jobs) v.jobs[0].conclusion = "skipped";
      },
    ],
    [
      "old job",
      (v) => {
        if (v.jobs) v.jobs[0].run_attempt = 1;
      },
    ],
    [
      "wrong job SHA",
      (v) => {
        if (v.jobs) v.jobs[0].head_sha = head;
      },
    ],
    [
      "pending job",
      (v) => {
        if (v.jobs) v.jobs[0].status = "in_progress";
      },
    ],
    [
      "duplicate job",
      (v) => {
        if (v.jobs) v.jobs.push({ ...v.jobs[0] });
      },
    ],
    [
      "missing job",
      (v) => {
        if (v.jobs) v.jobs = [];
      },
    ],
    [
      "missing artifact",
      (v) => {
        if (v.artifacts) v.artifacts = [];
      },
    ],
    [
      "duplicate artifact",
      (v) => {
        if (v.artifacts) v.artifacts.push({ ...v.artifacts[0] });
      },
    ],
    [
      "expired artifact",
      (v) => {
        if (v.artifacts) v.artifacts[0].expired = true;
      },
    ],
    [
      "old artifact attempt",
      (v) => {
        if (v.artifacts)
          v.artifacts[0].name = `workbench-build-${sha}-${runId}-1`;
      },
    ],
    [
      "foreign artifact run",
      (v) => {
        if (v.artifacts) v.artifacts[0].workflow_run.id = 100;
      },
    ],
    [
      "artifact before job",
      (v) => {
        if (v.artifacts) v.artifacts[0].created_at = "2026-10-26T09:59:59Z";
      },
    ],
    [
      "artifact after job",
      (v) => {
        if (v.artifacts) v.artifacts[0].created_at = "2026-10-26T10:05:01Z";
      },
    ],
    [
      "main drift",
      (v, r, reads) => {
        if (r === "git/ref/heads/main" && reads === 3) v.object.sha = head;
      },
    ],
    [
      "truncated job list",
      (v) => {
        if (v.jobs) v.jobs = Array(100).fill(v.jobs[0]);
      },
    ],
    [
      "truncated artifact list",
      (v) => {
        if (v.artifacts) v.artifacts = Array(100).fill(v.artifacts[0]);
      },
    ],
  ];
  for (const [label, mutate] of cases)
    await assert.rejects(
      verifiedCurrentRunBuild({ ...options(), request: fixture(mutate) }),
      undefined,
      label,
    );
  for (const value of [0, -1, NaN, 1.5])
    await assert.rejects(
      verifiedCurrentRunBuild({ ...options(), runAttempt: value }),
      /Invalid validation run/,
    );
});
test("manifest verifies qualified run identity, source tree, lockfile and every original build byte", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-current-manifest-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "dist/server"), { recursive: true });
  fs.mkdirSync(path.join(root, "dist/client"), { recursive: true });
  fs.writeFileSync(path.join(root, "package-lock.json"), "locked");
  fs.writeFileSync(path.join(root, "dist/server/index.js"), "worker");
  const hash = (s) => createHash("sha256").update(s).digest("hex");
  const manifest = {
    actualCheckout: sha,
    githubSha: sha,
    gitTree: tree,
    packageLockSha256: hash("locked"),
    runId,
    runAttempt,
    validationScope: "targeted-main",
    fullRegression: false,
    buildHashes: { "dist/server/index.js": hash("worker") },
    validation: {
      result: "success",
      commands: [{ phase: "build", exitCode: 0 }],
    },
  };
  manifest.buildManifestSha256 = hash(JSON.stringify(manifest.buildHashes));
  const evidence = path.join(root, "build.json");
  const verify = () =>
    verifyTestedBuild({ sha, tree, runId, runAttempt, root, evidence });
  const write = (m) => fs.writeFileSync(evidence, JSON.stringify(m));
  write(manifest);
  assert.equal(verify().files, 1);
  for (const patch of [
    { runAttempt: 1 },
    { runId: 100 },
    { actualCheckout: head },
    { gitTree: head },
    { packageLockSha256: hash("other") },
    { buildHashes: { "dist/server/index.js": hash("tampered") } },
    { validationScope: "unvalidated" },
    { fullRegression: null },
    { buildManifestSha256: hash("bad") },
    { validation: { result: "failure", commands: [] } },
    { validation: { result: "success", commands: [{ exitCode: 1 }] } },
  ]) {
    write({ ...manifest, ...patch });
    assert.throws(verify);
  }
  write({ ...manifest, fullRegression: true });
  assert.equal(verify().files, 1);
  write(manifest);
  fs.writeFileSync(path.join(root, "dist/client/unlisted.js"), "extra");
  assert.throws(verify, /differs from the CI manifest/);
});

test("explicit continuation can use a successful validation job from a failed publication without replaying validation", async () => {
  for (const conclusion of ["failure", "cancelled"]) {
    const request = fixture((v, r) => {
      if (r === `actions/runs/${runId}`) {
        v.status = "completed";
        v.conclusion = conclusion;
      }
    });
    await assert.rejects(
      verifiedCurrentRunBuild({ ...options(), request }),
      /current trusted publication attempt/,
    );
    assert.equal(
      (await verifiedContinuationBuild({ ...options(), request })).artifactId,
      601,
    );
  }
  await assert.rejects(
    verifiedContinuationBuild({
      ...options(),
      request: fixture((v) => {
        if (v.jobs) v.jobs[0].conclusion = "failure";
      }),
    }),
    /validate_build job must pass/,
  );
});
