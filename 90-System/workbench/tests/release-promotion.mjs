import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  verifiedBuild,
  verifiedMainBuild,
  verifiedMergedMainSource,
  verifiedReleaseSource,
  unvalidatedReleaseMode,
  uploadProcessingRelease,
  uploadReviewGateRelease,
  processingDeepLinkRelease,
  processingIntegratedRelease,
  learningNavigationRelease,
  pageAcceptanceRelease,
  learningPreflightRelease,
  learningRevalidationRelease,
} from "../scripts/release-ci-status.mjs";
const source = "1".repeat(40),
  main = "2".repeat(40),
  tree = "3".repeat(40),
  repository = "provestx/unnc-year1",
  branch = "codex/1.1-integration";
function mainValidationFixture(change = (value) => value) {
  const identity = ordinaryFixture();
  let mainReads = 0;
  return async (url) => {
    const route = url.split(`/repos/${repository}/`)[1];
    let value;
    if (route.startsWith("actions/workflows/"))
      value = {
        workflow_runs: [
          {
            id: 100,
            head_sha: main,
            head_branch: "main",
            path: ".github/workflows/release-targeted-validation.yml",
            event: "workflow_dispatch",
            status: "completed",
            conclusion: "success",
          },
        ],
      };
    else if (route.includes("/jobs?"))
      value = {
        jobs: [{ name: "targeted_validation", conclusion: "success" }],
      };
    else if (route.includes("/artifacts?"))
      value = {
        artifacts: [
          { id: 200, name: `workbench-build-${main}`, expired: false },
        ],
      };
    else value = await (await identity(url)).json();
    if (route === "git/ref/heads/main") mainReads++;
    return Response.json(change(value, route, mainReads));
  };
}
test("ordinary merged PR requires exact-main manual release CI and its original build", async () => {
  const options = { sha: main, repository, request: mainValidationFixture() };
  const expected = {
    sha: main,
    mainSha: main,
    tree,
    runId: 100,
    artifactId: 200,
    validationScope: "targeted-main",
    fullRegression: false,
  };
  assert.deepEqual(await verifiedMainBuild(options), expected);
  assert.deepEqual(
    await verifiedBuild({ ...options, request: mainValidationFixture() }),
    expected,
  );
});
test("release CLI refuses a stale expected SHA or unvalidated reopening before any API read", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-release-input-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const extra of [
    { EXPECTED_RELEASE_SHA: "bad" },
    { EXPECTED_RELEASE_SHA: source },
    {
      EXPECTED_RELEASE_SHA: main,
      RELEASE_REOPEN_AFTER_VERIFICATION: "true",
      RELEASE_UNVALIDATED_TIMEOUT_UI: "true",
    },
  ]) {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "data:text/javascript,globalThis.fetch=()=>{throw Error('API_MUST_NOT_BE_CALLED')}",
        fileURLToPath(
          new URL("../scripts/release-ci-status.mjs", import.meta.url),
        ),
      ],
      {
        env: {
          ...process.env,
          GITHUB_SHA: main,
          GITHUB_REPOSITORY: repository,
          GITHUB_OUTPUT: path.join(root, "out"),
          RELEASE_UNVALIDATED_DRAFT409: "false",
          RELEASE_UNVALIDATED_TIMEOUT_UI: "false",
          ...extra,
        },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 1, result.stderr);
    assert.match(
      result.stderr,
      /Expected release SHA differs|Reopening requires a qualified read-only release/,
    );
    assert.doesNotMatch(result.stderr, /API_MUST_NOT_BE_CALLED/);
    assert.equal(fs.existsSync(path.join(root, "out")), false);
  }
});
test("main qualification rejects diagnostic/PR/wrong-SHA runs, incomplete checks, artifacts and races", async () => {
  const cases = [
    [
      "wrong SHA",
      (v) => {
        v.workflow_runs[0].head_sha = source;
      },
    ],
    [
      "wrong branch",
      (v) => {
        v.workflow_runs[0].head_branch = branch;
      },
    ],
    [
      "diagnostic path",
      (v) => {
        v.workflow_runs[0].path = ".github/workflows/diagnostic.yml";
      },
    ],
    [
      "PR event",
      (v) => {
        v.workflow_runs[0].event = "pull_request";
      },
    ],
    [
      "failed",
      (v) => {
        v.workflow_runs[0].conclusion = "failure";
      },
    ],
    [
      "pending",
      (v) => {
        v.workflow_runs[0].status = "in_progress";
      },
    ],
    [
      "invalid id",
      (v) => {
        v.workflow_runs[0].id = 0;
      },
    ],
    [
      "newer incomplete",
      (v) => {
        v.workflow_runs.push({
          ...v.workflow_runs[0],
          id: 101,
          status: "in_progress",
        });
      },
    ],
    [
      "no runs",
      (v) => {
        v.workflow_runs = [];
      },
    ],
    [
      "truncated runs",
      (v) => {
        v.workflow_runs = Array(100).fill(v.workflow_runs[0]);
      },
    ],
    [
      "skipped job",
      (v) => {
        v.jobs[0].conclusion = "skipped";
      },
    ],
    [
      "missing job",
      (v) => {
        v.jobs = [];
      },
    ],
    [
      "duplicate job",
      (v) => {
        v.jobs.push({ ...v.jobs[0] });
      },
    ],
    [
      "wrong artifact",
      (v) => {
        v.artifacts[0].name = `workbench-build-${source}`;
      },
    ],
    [
      "expired artifact",
      (v) => {
        v.artifacts[0].expired = true;
      },
    ],
    [
      "duplicate artifact",
      (v) => {
        v.artifacts.push({ ...v.artifacts[0] });
      },
    ],
    [
      "missing artifact",
      (v) => {
        v.artifacts = [];
      },
    ],
    [
      "invalid artifact id",
      (v) => {
        v.artifacts[0].id = 0;
      },
    ],
  ];
  for (const [label, mutate] of cases)
    await assert.rejects(
      verifiedMainBuild({
        sha: main,
        repository,
        request: mainValidationFixture((v) => {
          if (
            (v.workflow_runs && !/job|artifact/.test(label)) ||
            (v.jobs && /job/.test(label)) ||
            (v.artifacts && /artifact/.test(label))
          )
            mutate(v);
          return v;
        }),
      }),
      undefined,
      label,
    );
  await assert.rejects(
    verifiedMainBuild({
      sha: main,
      repository,
      request: mainValidationFixture((v, route, reads) =>
        route === "git/ref/heads/main" && reads === 3
          ? { object: { sha: source } }
          : v,
      ),
    }),
    /Release branch changed/,
  );
});
function fixture(options = {}) {
  const full = options.validationScope === "full",
    workflow = full
      ? "workbench-regression.yml"
      : "release-targeted-validation.yml",
    names = full
      ? ["node_regression", "browser_regression", "regression"]
      : ["targeted_validation"];
  let mainReads = 0;
  const ref = options.fixed?.branch ?? branch,
    number = options.fixed?.number ?? 99;
  const pr = {
    number,
    merged_at: "2026-10-16T14:00:00Z",
    merged: true,
    merge_commit_sha: main,
    head: { ref, sha: source, repo: { full_name: repository } },
    base: { ref: "main", repo: { full_name: repository } },
    ...options.pr,
  };
  return async (url) => {
    const route = url.split(`/repos/${repository}/`)[1];
    let value;
    if (route === "git/ref/heads/main")
      value = {
        object: {
          sha: ++mainReads > 1 && options.movedMain ? "9".repeat(40) : main,
        },
      };
    else if (route === `git/ref/heads/${ref}`)
      value = {
        object: { sha: options.sourceMoved ? "9".repeat(40) : source },
      };
    else if (route === `commits/${main}/pulls?per_page=100`)
      value = options.duplicate ? [pr, pr] : [pr];
    else if (route === `pulls/${number}`) value = pr;
    else if (route === `git/commits/${source}`)
      value = { sha: source, tree: { sha: tree } };
    else if (route === `git/commits/${main}`)
      value = {
        sha: main,
        tree: { sha: options.treeMismatch ? "8".repeat(40) : tree },
      };
    else if (options.fixed) throw Error("Fixed hotfix must not query CI");
    else if (route.startsWith(`actions/workflows/${workflow}/`))
      value = {
        workflow_runs: [
          {
            id: 1,
            head_sha: source,
            head_branch: branch,
            path: options.wrongWorkflow
              ? ".github/workflows/other.yml"
              : `.github/workflows/${workflow}`,
            event: options.event ?? "push",
            status: "completed",
            conclusion: options.failed ? "failure" : "success",
          },
          ...(options.newerIncomplete
            ? [
                {
                  id: 2,
                  head_sha: source,
                  head_branch: branch,
                  path: `.github/workflows/${workflow}`,
                  event: options.event ?? "push",
                  status: "in_progress",
                },
              ]
            : []),
        ],
      };
    else if (route.includes("/jobs?"))
      value = {
        jobs: (options.duplicateJob ? [...names, names[0]] : names).map(
          (name) => ({
            name,
            conclusion: options.skipped ? "skipped" : "success",
          }),
        ),
      };
    else if (route.includes("/artifacts?"))
      value = {
        artifacts: [
          {
            id: 2,
            name: `workbench-build-${options.wrongArtifact ? main : source}`,
            expired: options.expired === true,
          },
        ],
      };
    else throw new Error("Unexpected test API route " + route);
    return Response.json(value);
  };
}
test("promotion accepts exact tree and final merged PR, preserves the actually tested source SHA", async () => {
  const result = await verifiedBuild({
    sha: main,
    repository,
    request: fixture(),
  });
  assert.deepEqual(result, {
    sha: source,
    mainSha: main,
    tree,
    runId: 1,
    artifactId: 2,
    validationScope: "targeted-linux",
    fullRegression: false,
  });
  assert.notEqual(result.sha, result.mainSha);
});
test("exact integration CI lookup has a source tree but does not claim main promotion", async () => {
  assert.deepEqual(
    await verifiedBuild({
      sha: source,
      branch,
      repository,
      request: fixture(),
    }),
    {
      sha: source,
      mainSha: null,
      tree,
      runId: 1,
      artifactId: 2,
      validationScope: "targeted-linux",
      fullRegression: false,
    },
  );
});
test("moved refs, unmerged/fork/wrong PR, different tree and incomplete source CI cannot promote", async () => {
  for (const options of [
    { movedMain: true },
    { sourceMoved: true },
    { duplicate: true },
    { treeMismatch: true },
    { failed: true },
    { newerIncomplete: true },
    { skipped: true },
    { wrongArtifact: true },
    { expired: true },
    { event: "pull_request" },
    { event: "workflow_dispatch" },
    { wrongWorkflow: true },
    { duplicateJob: true },
    { pr: { merged: false } },
    { pr: { merged_at: null } },
    { pr: { merge_commit_sha: "7".repeat(40) } },
    { pr: { base: { ref: "other", repo: { full_name: repository } } } },
    {
      pr: {
        head: { ref: branch, sha: source, repo: { full_name: "other/fork" } },
      },
    },
  ])
    await assert.rejects(
      verifiedBuild({ sha: main, repository, request: fixture(options) }),
    );
});
test("explicit full mode accepts its original jobs on manual runs, never calls targeted coverage full", async () => {
  const result = await verifiedBuild({
    sha: source,
    branch,
    repository,
    validationScope: "full",
    request: fixture({ validationScope: "full", event: "workflow_dispatch" }),
  });
  assert.equal(result.validationScope, "full");
  assert.equal(result.fullRegression, true);
  await assert.rejects(
    verifiedBuild({
      sha: source,
      branch,
      repository,
      validationScope: "unknown",
      request: () => {
        throw Error("Must reject before GitHub read");
      },
    }),
    /Invalid release source/,
  );
});

test("only fixed merged release PRs can use their own no-CI release mode", async () => {
  for (const [number, branch, flag] of [
    [51, "codex/1.1-draft409-fix", "RELEASE_UNVALIDATED_DRAFT409"],
    [52, "codex/1.1-timeout-upload-ui", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [57, "codex/1.1-course-ui-evidence", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [60, "codex/1.1-intake-fast-preflight", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [63, "codex/1.1-practice-dialog-release", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [65, "codex/1.1-safe-output-diagnostics", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [66, "codex/1.1-image-upload-limit", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [67, "codex/1.1-scan-artifact-order", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [68, "codex/1.1-deepseek-low", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [69, "codex/1.1-low-output-room", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [70, "codex/1.1-course-dialog-release", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [
      117,
      "codex/audit-ux-roundtrips-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      118,
      "codex/learning-continuity-observability-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      119,
      "codex/fix-course-image-upload-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      120,
      "codex/fix-upload-recovery-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      121,
      "codex/fix-course-name-intake-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      122,
      "codex/fix-processing-pagination-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      123,
      "codex/fix-expired-upload-status-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      124,
      "codex/fix-pdf-literal-preflight-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      126,
      "codex/fix-upload-resource-errors-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      127,
      "codex/fix-expired-staged-capacity-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      128,
      "codex/fix-legacy-intake-visibility-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      129,
      "codex/fix-legacy-intake-recovery-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      130,
      "codex/fix-intake-review-closeout-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      131,
      "codex/fix-course-material-details-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      136,
      "codex/recover-materials-learning-local-20261019",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      137,
      "codex/ui-retention-dialogs-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      138,
      "codex/fix-practice-dialog-position-20261018",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      139,
      "codex/fix-pending-learning-archive-20261019",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      140,
      "codex/separate-intake-queue-capacity-20261019",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      141,
      "codex/intake-review-reasons-20261019",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [142, "codex/fix-opc-notices-20261019", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [
      144,
      "codex/perf-office-parse-context-20261019",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      145,
      "codex/diagnose-png-unknown-20261019",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      146,
      "codex/fix-pending-queue-visibility-20261019",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      147,
      "codex/fix-real-pptx-compat-20261019",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      151,
      "codex/fix-material-list-single-column-20261020",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      154,
      "codex/fix-legacy-intake-cancel-dirty-20261020",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      155,
      "codex/math-font-compatibility-20261020",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      150,
      "codex/materials-responsive-actions-20261019",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      148,
      "codex/fix-legacy-intake-completion-20261019",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      86,
      "codex/1.1-processing-integrated-release",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      92,
      "codex/1.1-learning-navigation-release",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [93, "codex/1.1-page-acceptance-fixes", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [97, "codex/1.1-learning-revalidation", "RELEASE_UNVALIDATED_TIMEOUT_UI"],
    [
      94,
      "codex/1.1-model-preflight-deadline",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      83,
      "codex/1.1-processing-deep-link-release",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    [
      82,
      "codex/1.1-upload-review-gate-release",
      "RELEASE_UNVALIDATED_TIMEOUT_UI",
    ],
    ...(uploadProcessingRelease.pullRequest > 0
      ? [
          [
            uploadProcessingRelease.pullRequest,
            uploadProcessingRelease.branch,
            "RELEASE_UNVALIDATED_TIMEOUT_UI",
          ],
        ]
      : []),
  ]) {
    for (const invalid of [
      null,
      { movedMain: true },
      { sourceMoved: true },
      { treeMismatch: true },
      { pr: { number: 99 } },
      { pr: { number: 84 } },
      { pr: { number: 85 } },
      { pr: { number: 55 } },
      { pr: { number: 56 } },
      { pr: { number: 58 } },
      { pr: { number: 59 } },
      { pr: { number: 61 } },
      { pr: { number: 62 } },
      { pr: { number: 64 } },
      ...Array.from({ length: 10 }, (_, index) => ({
        pr: { number: 71 + index },
      })),
      { pr: { number: number === 52 ? 57 : 52 } },
      { pr: { merged: false } },
      { pr: { merged_at: null } },
      ...(flag === "RELEASE_UNVALIDATED_TIMEOUT_UI"
        ? [{ duplicate: true }]
        : []),
      {
        pr: {
          head: { ref: "other", sha: source, repo: { full_name: repository } },
        },
      },
      {
        pr: {
          head: { ref: branch, sha: source, repo: { full_name: "other/fork" } },
        },
      },
    ]) {
      const operation = verifiedReleaseSource(
        {
          sha: main,
          repository,
          request: fixture({ fixed: { number, branch }, ...invalid }),
        },
        { [flag]: "true" },
      );
      if (invalid) await assert.rejects(operation);
      else
        assert.deepEqual(await operation, {
          sha: main,
          mainSha: main,
          prHeadSha: source,
          tree,
          validationScope: "unvalidated",
          fullRegression: false,
          testsRun: false,
          runId: null,
          artifactId: null,
          ...([
            uploadProcessingRelease.pullRequest,
            uploadReviewGateRelease.pullRequest,
            processingDeepLinkRelease.pullRequest,
            processingIntegratedRelease.pullRequest,
            learningNavigationRelease.pullRequest,
            pageAcceptanceRelease.pullRequest,
            learningPreflightRelease.pullRequest,
            learningRevalidationRelease.pullRequest,
          ].includes(number)
            ? { uploadProcessingSchedule: true }
            : {}),
        });
    }
  }
  assert.throws(
    () =>
      unvalidatedReleaseMode({
        RELEASE_UNVALIDATED_DRAFT409: "true",
        RELEASE_UNVALIDATED_TIMEOUT_UI: "true",
      }),
    /Invalid release source/,
  );
});
test("temporary daily budget PR98 accepts only its exact source branch", async () => {
  for (const [number, branch, allowed] of [
    [98, "codex/1.1-temp-daily-budget-13", true],
    [97, "codex/1.1-temp-daily-budget-13", false],
    [98, "codex/1.1-learning-revalidation", false],
  ]) {
    const operation = verifiedReleaseSource(
      {
        sha: main,
        repository,
        request: fixture({ fixed: { number, branch } }),
      },
      { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
    );
    if (allowed) {
      const result = await operation;
      assert.equal(result.validationScope, "unvalidated");
      assert.equal(result.uploadProcessingSchedule, undefined);
    } else await assert.rejects(operation);
  }
});
test("budget restoration PR99 accepts only its exact source branch", async () => {
  for (const [number, branch, allowed] of [
    [99, "codex/1.1-restore-daily-budget-10", true],
    [98, "codex/1.1-restore-daily-budget-10", false],
    [99, "codex/1.1-temp-daily-budget-13", false],
  ]) {
    const operation = verifiedReleaseSource(
      {
        sha: main,
        repository,
        request: fixture({ fixed: { number, branch } }),
      },
      { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
    );
    if (allowed) {
      const result = await operation;
      assert.equal(result.validationScope, "unvalidated");
      assert.equal(result.uploadProcessingSchedule, undefined);
    } else await assert.rejects(operation);
  }
});
test("performance, reported-failure, review-dialog, frontend-unblock and diagnostic releases require their exact unchanged merged tree", async () => {
  for (const fixed of [
    { number: 107, branch: "codex/1.1-performance-first-batch" },
    { number: 108, branch: "codex/1.1-learning-reported-failure" },
    { number: 109, branch: "codex/1.1-processing-review-dialog" },
    { number: 111, branch: "perf/1.1-frontend-unblock" },
    { number: 112, branch: "codex/1.1-learning-validation-diagnostics" },
    { number: 113, branch: "perf/1.1-original-button-cache" },
    { number: 114, branch: "codex/1.1-grade-source-copy" },
    { number: 115, branch: "perf/1.1-force-original-button" },
    { number: 116, branch: "codex/mastery-complete-before-grading" },
  ]) {
    for (const options of [
      { fixed },
      { fixed: { ...fixed, number: 106 } },
      { fixed: { ...fixed, branch: "codex/1.1-performance-budget" } },
      { fixed, sourceMoved: true },
      { fixed, movedMain: true },
      { fixed, treeMismatch: true },
    ]) {
      const operation = verifiedReleaseSource(
        { sha: main, repository, request: fixture(options) },
        { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
      );
      if (options.fixed === fixed && Object.keys(options).length === 1)
        assert.equal((await operation).validationScope, "unvalidated");
      else await assert.rejects(operation);
    }
  }
});
test("fixed audit and upload repair PRs cannot exchange sources or bypass merged-main identity", async () => {
  const fixedSources = [
    { number: 117, branch: "codex/audit-ux-roundtrips-20261018" },
    { number: 118, branch: "codex/learning-continuity-observability-20261018" },
    { number: 119, branch: "codex/fix-course-image-upload-20261018" },
    { number: 120, branch: "codex/fix-upload-recovery-20261018" },
    { number: 121, branch: "codex/fix-course-name-intake-20261018" },
    { number: 122, branch: "codex/fix-processing-pagination-20261018" },
    { number: 123, branch: "codex/fix-expired-upload-status-20261018" },
    { number: 124, branch: "codex/fix-pdf-literal-preflight-20261018" },
    { number: 126, branch: "codex/fix-upload-resource-errors-20261018" },
    { number: 127, branch: "codex/fix-expired-staged-capacity-20261018" },
    { number: 128, branch: "codex/fix-legacy-intake-visibility-20261018" },
    { number: 129, branch: "codex/fix-legacy-intake-recovery-20261018" },
    { number: 130, branch: "codex/fix-intake-review-closeout-20261018" },
    { number: 131, branch: "codex/fix-course-material-details-20261018" },
    { number: 136, branch: "codex/recover-materials-learning-local-20261019" },
    { number: 137, branch: "codex/ui-retention-dialogs-20261018" },
    { number: 138, branch: "codex/fix-practice-dialog-position-20261018" },
    { number: 139, branch: "codex/fix-pending-learning-archive-20261019" },
    { number: 140, branch: "codex/separate-intake-queue-capacity-20261019" },
    { number: 141, branch: "codex/intake-review-reasons-20261019" },
    { number: 142, branch: "codex/fix-opc-notices-20261019" },
    { number: 144, branch: "codex/perf-office-parse-context-20261019" },
    { number: 145, branch: "codex/diagnose-png-unknown-20261019" },
    { number: 146, branch: "codex/fix-pending-queue-visibility-20261019" },
    { number: 147, branch: "codex/fix-real-pptx-compat-20261019" },
    { number: 148, branch: "codex/fix-legacy-intake-completion-20261019" },
    { number: 150, branch: "codex/materials-responsive-actions-20261019" },
    { number: 151, branch: "codex/fix-material-list-single-column-20261020" },
    { number: 154, branch: "codex/fix-legacy-intake-cancel-dirty-20261020" },
    { number: 155, branch: "codex/math-font-compatibility-20261020" },
  ];
  for (const fixed of fixedSources) {
    for (const options of [
      ...fixedSources
        .filter((other) => other !== fixed)
        .flatMap((other) => [
          { fixed: { ...fixed, branch: other.branch } },
          { fixed: { ...fixed, number: other.number } },
        ]),
      { fixed, pr: { merge_commit_sha: source } },
      {
        fixed,
        pr: { base: { ref: "other", repo: { full_name: repository } } },
      },
      {
        fixed,
        pr: { base: { ref: "main", repo: { full_name: "other/fork" } } },
      },
      {
        fixed,
        pr: {
          head: {
            ref: fixed.branch,
            sha: "9".repeat(40),
            repo: { full_name: repository },
          },
        },
      },
    ]) {
      await assert.rejects(
        verifiedReleaseSource(
          { sha: main, repository, request: fixture(options) },
          { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
        ),
      );
    }
  }
});
test("PR81 and PR82 accept only their own exact source branches", async () => {
  assert.deepEqual(uploadReviewGateRelease, {
    pullRequest: 82,
    branch: "codex/1.1-upload-review-gate-release",
  });
  for (const [number, branch, allowed] of [
    [81, uploadProcessingRelease.branch, true],
    [82, uploadReviewGateRelease.branch, true],
    [81, uploadReviewGateRelease.branch, false],
    [82, uploadProcessingRelease.branch, false],
  ]) {
    const operation = verifiedReleaseSource(
      {
        sha: main,
        repository,
        request: fixture({ fixed: { number, branch } }),
      },
      { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
    );
    if (allowed) assert.equal((await operation).uploadProcessingSchedule, true);
    else await assert.rejects(operation);
  }
});
test("PR83 accepts its exact source and rejects cross-paired upload branches", async () => {
  assert.deepEqual(processingDeepLinkRelease, {
    pullRequest: 83,
    branch: "codex/1.1-processing-deep-link-release",
  });
  for (const [number, branch, allowed] of [
    [83, processingDeepLinkRelease.branch, true],
    [83, uploadProcessingRelease.branch, false],
    [83, uploadReviewGateRelease.branch, false],
    [81, processingDeepLinkRelease.branch, false],
    [82, processingDeepLinkRelease.branch, false],
  ]) {
    const operation = verifiedReleaseSource(
      {
        sha: main,
        repository,
        request: fixture({ fixed: { number, branch } }),
      },
      { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
    );
    if (allowed) assert.equal((await operation).uploadProcessingSchedule, true);
    else await assert.rejects(operation);
  }
});
test("PR93 only accepts its exact branch, while PR92 and dependency guards remain intact", async () => {
  assert.deepEqual(pageAcceptanceRelease, {
    pullRequest: 93,
    branch: "codex/1.1-page-acceptance-fixes",
  });
  for (const [number, branch, allowed] of [
    [93, pageAcceptanceRelease.branch, true],
    [92, pageAcceptanceRelease.branch, false],
    [93, learningNavigationRelease.branch, false],
    [93, "codex/1.1-learning-record-panels", false],
  ]) {
    const operation = verifiedReleaseSource(
      {
        sha: main,
        repository,
        request: fixture({ fixed: { number, branch } }),
      },
      { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
    );
    if (allowed) assert.equal((await operation).uploadProcessingSchedule, true);
    else await assert.rejects(operation);
  }
});
test("PR94 only accepts the exact reviewed learning preflight branch", async () => {
  assert.deepEqual(learningPreflightRelease, {
    pullRequest: 94,
    branch: "codex/1.1-model-preflight-deadline",
  });
  for (const [number, branch, allowed] of [
    [94, learningPreflightRelease.branch, true],
    [93, learningPreflightRelease.branch, false],
    [94, pageAcceptanceRelease.branch, false],
    [94, learningNavigationRelease.branch, false],
  ]) {
    const operation = verifiedReleaseSource(
      {
        sha: main,
        repository,
        request: fixture({ fixed: { number, branch } }),
      },
      { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
    );
    if (allowed) assert.equal((await operation).uploadProcessingSchedule, true);
    else await assert.rejects(operation);
  }
});
test("only final PR97 can deploy the source/deadline simplification chain", async () => {
  assert.deepEqual(learningRevalidationRelease, {
    pullRequest: 97,
    branch: "codex/1.1-learning-revalidation",
  });
  for (const [number, branch, allowed] of [
    [97, learningRevalidationRelease.branch, true],
    [95, learningRevalidationRelease.branch, false],
    [96, learningRevalidationRelease.branch, false],
    [97, "codex/1.1-learning-source-snapshot", false],
    [97, "codex/1.1-learning-revalidation-deadlines", false],
  ]) {
    const operation = verifiedReleaseSource(
      {
        sha: main,
        repository,
        request: fixture({ fixed: { number, branch } }),
      },
      { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
    );
    if (allowed) assert.equal((await operation).uploadProcessingSchedule, true);
    else await assert.rejects(operation);
  }
});
test("only complete PR92 can release this dependency chain; PR87–91 remain closed", async () => {
  assert.deepEqual(learningNavigationRelease, {
    pullRequest: 92,
    branch: "codex/1.1-learning-navigation-release",
  });
  for (const [number, branch, allowed] of [
    [92, learningNavigationRelease.branch, true],
    ...[87, 88, 89, 90, 91].map((number) => [
      number,
      learningNavigationRelease.branch,
      false,
    ]),
    [92, processingIntegratedRelease.branch, false],
    [86, learningNavigationRelease.branch, false],
    [92, "codex/1.1-learning-record-panels", false],
    [91, "codex/1.1-learning-record-panels", false],
  ]) {
    const operation = verifiedReleaseSource(
      {
        sha: main,
        repository,
        request: fixture({ fixed: { number, branch } }),
      },
      { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
    );
    if (allowed) assert.equal((await operation).uploadProcessingSchedule, true);
    else await assert.rejects(operation);
  }
});
test("only complete PR86 is accepted; individual PR84/85 and swapped branches stay closed", async () => {
  assert.deepEqual(processingIntegratedRelease, {
    pullRequest: 86,
    branch: "codex/1.1-processing-integrated-release",
  });
  for (const [number, branch, allowed] of [
    [86, processingIntegratedRelease.branch, true],
    [84, processingIntegratedRelease.branch, false],
    [85, processingIntegratedRelease.branch, false],
    ...[
      uploadProcessingRelease,
      uploadReviewGateRelease,
      processingDeepLinkRelease,
    ].flatMap((source) => [
      [86, source.branch, false],
      [source.pullRequest, processingIntegratedRelease.branch, false],
    ]),
  ]) {
    const operation = verifiedReleaseSource(
      {
        sha: main,
        repository,
        request: fixture({ fixed: { number, branch } }),
      },
      { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
    );
    if (allowed) assert.equal((await operation).uploadProcessingSchedule, true);
    else await assert.rejects(operation);
  }
});
test("only the locked complete upload PR can enable its schedule step", async () => {
  assert.deepEqual(uploadProcessingRelease, {
    pullRequest: 81,
    branch: "codex/1.1-upload-processing-release",
  });
  const final = await verifiedReleaseSource(
    {
      sha: main,
      repository,
      request: fixture({
        fixed: { number: 81, branch: uploadProcessingRelease.branch },
      }),
    },
    { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
  );
  assert.equal(final.uploadProcessingSchedule, true);
  for (const number of [
    0,
    ...Array.from({ length: 10 }, (_, index) => 71 + index),
  ])
    await assert.rejects(
      verifiedReleaseSource(
        {
          sha: main,
          repository,
          request: fixture({
            fixed: { number, branch: uploadProcessingRelease.branch },
          }),
        },
        { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
      ),
    );
});

const ordinaryBranch = "codex/retirement-history-integration-20261021";
const ordinaryFixture = (options = {}) =>
  fixture({
    fixed: { number: 160, branch: ordinaryBranch },
    ...options,
  });
test("merged-source-only verifies an ordinary same-repository PR without issuing release credentials", async () => {
  const result = await verifiedMergedMainSource({
    sha: main,
    repository,
    request: ordinaryFixture(),
  });
  assert.deepEqual(result, {
    verificationScope: "merged-source-only",
    sourceVerified: true,
    releaseQualification: "not-verified",
    releaseReady: false,
    mainSha: main,
    pullRequest: 160,
    prHeadSha: source,
    tree,
  });
  for (const key of [
    "runId",
    "artifactId",
    "sha",
    "validationScope",
    "fullRegression",
  ])
    assert.equal(Object.hasOwn(result, key), false);
});
test("merged-source-only rejects incomplete associations, foreign or unmerged PRs, tree mismatch and moved main", async () => {
  for (const options of [
    { movedMain: true },
    { duplicate: true },
    { treeMismatch: true },
    { pr: { merged: false } },
    { pr: { merged_at: null } },
    { pr: { merge_commit_sha: "7".repeat(40) } },
    { pr: { number: -1 } },
    { pr: { base: { ref: "other", repo: { full_name: repository } } } },
    { pr: { base: { ref: "main", repo: { full_name: "other/repo" } } } },
    {
      pr: {
        head: {
          ref: ordinaryBranch,
          sha: source,
          repo: { full_name: "other/fork" },
        },
      },
    },
    {
      pr: {
        head: {
          ref: ordinaryBranch,
          sha: "invalid",
          repo: { full_name: repository },
        },
      },
    },
  ])
    await assert.rejects(
      verifiedMergedMainSource({
        sha: main,
        repository,
        request: ordinaryFixture(options),
      }),
    );
  for (const associated of [null, { number: 160 }, []]) {
    const base = ordinaryFixture();
    await assert.rejects(
      verifiedMergedMainSource({
        sha: main,
        repository,
        request: async (url) =>
          url.includes("/pulls?") ? Response.json(associated) : base(url),
      }),
    );
  }
  const base = ordinaryFixture();
  await assert.rejects(
    verifiedMergedMainSource({
      sha: main,
      repository,
      request: async (url) => {
        const response = await base(url);
        if (!url.includes("/pulls?")) return response;
        const [match] = await response.json();
        return Response.json([
          match,
          ...Array.from({ length: 99 }, (_, i) => ({
            ...match,
            number: i + 1000,
            merge_commit_sha: "9".repeat(40),
          })),
        ]);
      },
    }),
    /association is incomplete/,
  );
  for (const options of [
    { sha: "bad", repository },
    { sha: main, repository: "other/repo" },
  ])
    await assert.rejects(
      verifiedMergedMainSource({
        ...options,
        request: () => {
          throw Error("Invalid input must not query GitHub");
        },
      }),
      /Invalid merged main source/,
    );
});
test("merged-source-only matches the associated PR head and immutable commits on readback", async () => {
  for (const target of [
    "number",
    "headSha",
    "headRef",
    "sourceCommit",
    "sourceTree",
    "mergeCommit",
  ]) {
    const base = ordinaryFixture();
    await assert.rejects(
      verifiedMergedMainSource({
        sha: main,
        repository,
        request: async (url) => {
          const response = await base(url),
            value = await response.json();
          if (url.endsWith("/pulls/160")) {
            if (target === "number") value.number = 161;
            if (target === "headSha") value.head.sha = "9".repeat(40);
            if (target === "headRef") value.head.ref = "other-source";
          }
          if (url.endsWith("/git/commits/" + source)) {
            if (target === "sourceCommit") value.sha = "9".repeat(40);
            if (target === "sourceTree") value.tree.sha = "invalid";
          }
          if (target === "mergeCommit" && url.endsWith("/git/commits/" + main))
            value.sha = "9".repeat(40);
          return Response.json(value);
        },
      }),
      undefined,
      target,
    );
  }
  await assert.rejects(
    verifiedMergedMainSource({
      sha: main,
      repository,
      request: async () => Response.json({}, { status: 403 }),
    }),
    /GitHub CI read failed: HTTP 403/,
  );
});
test("source-only success cannot qualify an ordinary PR or a diagnostic run for publication", async () => {
  await verifiedMergedMainSource({
    sha: main,
    repository,
    request: ordinaryFixture(),
  });
  await assert.rejects(
    verifiedReleaseSource(
      {
        sha: main,
        repository,
        request: async (url) =>
          url.includes("/actions/workflows/")
            ? Response.json({ workflow_runs: [] })
            : ordinaryFixture()(url),
      },
      {},
    ),
    /no successful exact-scope validation run/,
  );
  await assert.rejects(
    verifiedReleaseSource(
      { sha: main, repository, request: ordinaryFixture() },
      { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
    ),
    /Main must match exactly one fixed UI release source/,
  );
  const base = fixture();
  await assert.rejects(
    verifiedReleaseSource(
      {
        sha: main,
        repository,
        request: async (url) =>
          url.includes("/actions/workflows/")
            ? Response.json({
                workflow_runs: [
                  {
                    id: 39591117320,
                    head_sha: "9".repeat(40),
                    head_branch: "codex/archive-route-diagnostic-20261021",
                    path: ".github/workflows/workbench-regression.yml",
                    event: "push",
                    status: "completed",
                    conclusion: "success",
                  },
                ],
              })
            : base(url),
      },
      {},
    ),
    /no successful exact-scope validation run/,
  );
});
test("source-only CLI emits identity and false readiness without release outputs, and refuses dispatch/release modes", (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-source-only-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const script = fileURLToPath(
    new URL("../scripts/release-ci-status.mjs", import.meta.url),
  );
  const code = `const source=${JSON.stringify(source)},main=${JSON.stringify(main)},tree=${JSON.stringify(tree)},repository=${JSON.stringify(repository)},branch=${JSON.stringify(branch)};const fixture=${fixture.toString()};const request=fixture({fixed:{number:160,branch:${JSON.stringify(ordinaryBranch)}}});let reads=0;globalThis.fetch=async(...args)=>{reads++;return request(...args)};process.argv=[process.execPath,${JSON.stringify(script)},'--merged-source-provenance'];await import(${JSON.stringify(new URL("../scripts/release-ci-status.mjs", import.meta.url).href)});console.log('LOCAL_SOURCE_READS '+reads);`;
  for (const extra of [
    {},
    { GITHUB_EVENT_NAME: "workflow_dispatch" },
    { GITHUB_REF: "refs/heads/feature" },
    { RELEASE_UNVALIDATED_TIMEOUT_UI: "true" },
  ]) {
    const output = path.join(temp, "outputs.txt");
    fs.writeFileSync(output, "");
    const env = {
      ...process.env,
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "push",
      GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: main,
      GITHUB_REPOSITORY: repository,
      GITHUB_OUTPUT: output,
      GH_TOKEN: "synthetic-fixture-only",
      ...extra,
    };
    delete env.NODE_TEST_CONTEXT;
    delete env.RELEASE_SOURCE_BRANCH;
    if (!Object.hasOwn(extra, "RELEASE_UNVALIDATED_TIMEOUT_UI"))
      delete env.RELEASE_UNVALIDATED_TIMEOUT_UI;
    delete env.RELEASE_UNVALIDATED_DRAFT409;
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", code],
      { env, encoding: "utf8", timeout: 10000 },
    );
    assert.equal(result.error, undefined);
    assert.equal(
      result.status,
      Object.keys(extra).length ? 1 : 0,
      result.stderr,
    );
    const text = fs.readFileSync(output, "utf8");
    if (Object.keys(extra).length) {
      assert.equal(text, "");
      assert.match(result.stdout, /LOCAL_SOURCE_READS 0/);
    } else {
      assert.equal(
        text,
        "source-verified=true\nrelease-ready=false\nrelease-qualification=not-verified\n",
      );
      assert.match(result.stdout, /MERGED_MAIN_SOURCE /);
      assert.match(result.stdout, /LOCAL_SOURCE_READS 6/);
    }
    assert.doesNotMatch(
      text,
      /run-id|artifact-id|source-sha|main-sha|validation-scope|upload-processing-schedule/,
    );
  }
});
