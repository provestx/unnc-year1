// This first-batch release uses the user's authorized targeted Linux validation.
// Keep full validation available explicitly; never relabel targeted as full CI.
// Main promotion proves the same tree, not another test run on the merge SHA.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
const integration = "codex/1.1-integration";
const draft409Branch = "codex/1.1-draft409-fix";
// Filled with the actual draft PR number before this exception can be used.
const draft409PullRequest = 51;
const timeoutUiBranch = "codex/1.1-timeout-upload-ui";
const timeoutUiPullRequest = 52;
// Only these actual complete releases can enable/check the upload schedule.
export const uploadProcessingRelease = Object.freeze({
  pullRequest: 81,
  branch: "codex/1.1-upload-processing-release",
});
export const uploadReviewGateRelease = Object.freeze({
  pullRequest: 82,
  branch: "codex/1.1-upload-review-gate-release",
});
export const processingDeepLinkRelease = Object.freeze({
  pullRequest: 83,
  branch: "codex/1.1-processing-deep-link-release",
});
export const processingIntegratedRelease = Object.freeze({
  pullRequest: 86,
  branch: "codex/1.1-processing-integrated-release",
});
export const learningNavigationRelease = Object.freeze({
  pullRequest: 92,
  branch: "codex/1.1-learning-navigation-release",
});
export const pageAcceptanceRelease = Object.freeze({
  pullRequest: 93,
  branch: "codex/1.1-page-acceptance-fixes",
});
export const learningPreflightRelease = Object.freeze({
  pullRequest: 94,
  branch: "codex/1.1-model-preflight-deadline",
});
export const learningRevalidationRelease = Object.freeze({
  pullRequest: 97,
  branch: "codex/1.1-learning-revalidation",
});
const uploadScheduleSources = [
  uploadProcessingRelease,
  uploadReviewGateRelease,
  processingDeepLinkRelease,
  processingIntegratedRelease,
  learningNavigationRelease,
  pageAcceptanceRelease,
  learningPreflightRelease,
  learningRevalidationRelease,
];
const timeoutUiSources = [
  [timeoutUiPullRequest, timeoutUiBranch],
  [57, "codex/1.1-course-ui-evidence"],
  [60, "codex/1.1-intake-fast-preflight"],
  [63, "codex/1.1-practice-dialog-release"],
  [65, "codex/1.1-safe-output-diagnostics"],
  [66, "codex/1.1-image-upload-limit"],
  [67, "codex/1.1-scan-artifact-order"],
  [68, "codex/1.1-deepseek-low"],
  [69, "codex/1.1-low-output-room"],
  [70, "codex/1.1-course-dialog-release"],
  [98, "codex/1.1-temp-daily-budget-13"],
  [99, "codex/1.1-restore-daily-budget-10"],
  [107, "codex/1.1-performance-first-batch"],
  [108, "codex/1.1-learning-reported-failure"],
  [109, "codex/1.1-processing-review-dialog"],
  [111, "perf/1.1-frontend-unblock"],
  [112, "codex/1.1-learning-validation-diagnostics"],
  [113, "perf/1.1-original-button-cache"],
  [114, "codex/1.1-grade-source-copy"],
  [115, "perf/1.1-force-original-button"],
  [116, "codex/mastery-complete-before-grading"],
  [117, "codex/audit-ux-roundtrips-20261018"],
  [118, "codex/learning-continuity-observability-20261018"],
  [119, "codex/fix-course-image-upload-20261018"],
  [120, "codex/fix-upload-recovery-20261018"],
  [121, "codex/fix-course-name-intake-20261018"],
  [122, "codex/fix-processing-pagination-20261018"],
  [123, "codex/fix-expired-upload-status-20261018"],
  [124, "codex/fix-pdf-literal-preflight-20261018"],
  [126, "codex/fix-upload-resource-errors-20261018"],
  [127, "codex/fix-expired-staged-capacity-20261018"],
  [128, "codex/fix-legacy-intake-visibility-20261018"],
  [129, "codex/fix-legacy-intake-recovery-20261018"],
  [130, "codex/fix-intake-review-closeout-20261018"],
  [131, "codex/fix-course-material-details-20261018"],
  [136, "codex/recover-materials-learning-local-20261019"],
  [137, "codex/ui-retention-dialogs-20261018"],
  [138, "codex/fix-practice-dialog-position-20261018"],
  [139, "codex/fix-pending-learning-archive-20261019"],
  [140, "codex/separate-intake-queue-capacity-20261019"],
  [141, "codex/intake-review-reasons-20261019"],
  [142, "codex/fix-opc-notices-20261019"],
  [144, "codex/perf-office-parse-context-20261019"],
  [145, "codex/diagnose-png-unknown-20261019"],
  [146, "codex/fix-pending-queue-visibility-20261019"],
  [147, "codex/fix-real-pptx-compat-20261019"],
  [148, "codex/fix-legacy-intake-completion-20261019"],
  [150, "codex/materials-responsive-actions-20261019"],
  [151, "codex/fix-material-list-single-column-20261020"],
  [154, "codex/fix-legacy-intake-cancel-dirty-20261020"],
  [155, "codex/math-font-compatibility-20261020"],
  [157, "codex/admin-user-resource-ui-20261020"],
  [158, "codex/fix-login-challenge-expiry-20261020"],
  ...uploadScheduleSources.map(({ pullRequest, branch }) => [
    pullRequest,
    branch,
  ]),
];
export function unvalidatedReleaseMode(env = process.env) {
  const draft409 = env.RELEASE_UNVALIDATED_DRAFT409 === "true";
  const timeoutUi = env.RELEASE_UNVALIDATED_TIMEOUT_UI === "true";
  if (draft409 && timeoutUi) throw new Error("Invalid release source");
  return timeoutUi ? "timeout-ui" : draft409 ? "draft409" : null;
}
const hash = (value) => /^[a-f0-9]{40}$/.test(value ?? "");
function githubRead({ repository, token, request = fetch }) {
  return async (route) => {
    const response = await request(
      `https://api.github.com/repos/${repository}/${route}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      },
    );
    if (!response.ok)
      throw new Error(`GitHub CI read failed: HTTP ${response.status}`);
    return response.json();
  };
}

// This fixed PR is a user-authorized, unvalidated release. It has no CI run or
// tested artifact. The fresh build, manifest and public commit all identify M.
async function verifiedFixedBuild(
  { sha, repository, token, request = fetch },
  pullRequest,
  sourceBranch,
) {
  if (
    !hash(sha) ||
    repository !== "provestx/unnc-year1" ||
    !Number.isSafeInteger(pullRequest) ||
    pullRequest <= 0
  )
    throw new Error("Invalid release source");
  const get = githubRead({ repository, token, request });
  if ((await get("git/ref/heads/main")).object?.sha !== sha)
    throw new Error("Release commit is no longer current main");
  const pr = await get(`pulls/${pullRequest}`);
  if (
    pr.number !== pullRequest ||
    pr.merged !== true ||
    !pr.merged_at ||
    pr.merge_commit_sha !== sha ||
    pr.base?.ref !== "main" ||
    pr.head?.ref !== sourceBranch ||
    pr.base?.repo?.full_name !== repository ||
    pr.head?.repo?.full_name !== repository ||
    !hash(pr.head?.sha)
  )
    throw new Error("Final merged pull request provenance did not read back");
  const prHeadSha = pr.head.sha;
  const source = await get(`git/commits/${prHeadSha}`);
  const promoted = await get(`git/commits/${sha}`);
  if (
    source.sha !== prHeadSha ||
    !hash(source.tree?.sha) ||
    promoted.sha !== sha ||
    promoted.tree?.sha !== source.tree.sha
  )
    throw new Error("Merged main tree differs from the fixed hotfix source");
  if (
    (await get(`git/ref/heads/${sourceBranch}`)).object?.sha !== prHeadSha ||
    (await get("git/ref/heads/main")).object?.sha !== sha
  )
    throw new Error("Release branch changed during provenance verification");
  return {
    sha,
    mainSha: sha,
    prHeadSha,
    tree: source.tree.sha,
    validationScope: "unvalidated",
    fullRegression: false,
    testsRun: false,
    runId: null,
    artifactId: null,
    ...(uploadScheduleSources.some(
      (source) =>
        source.pullRequest === pullRequest && source.branch === sourceBranch,
    )
      ? { uploadProcessingSchedule: true }
      : {}),
  };
}
export const verifiedDraft409Build = (options) =>
  verifiedFixedBuild(options, draft409PullRequest, draft409Branch);
export const verifiedTimeoutUiBuild = async (options) => {
  if (!hash(options.sha) || options.repository !== "provestx/unnc-year1")
    throw new Error("Invalid release source");
  const associated = await githubRead(options)(
    `commits/${options.sha}/pulls?per_page=100`,
  );
  const matches = Array.isArray(associated)
    ? associated.filter(
        (pr) =>
          timeoutUiSources.some(
            ([number, branch]) =>
              pr.number === number && pr.head?.ref === branch,
          ) &&
          pr.merge_commit_sha === options.sha &&
          pr.base?.ref === "main" &&
          pr.merged_at,
      )
    : [];
  if (matches.length !== 1)
    throw new Error("Main must match exactly one fixed UI release source");
  return verifiedFixedBuild(options, matches[0].number, matches[0].head.ref);
};
export const verifiedReleaseSource = (options, env = process.env) => {
  const mode = unvalidatedReleaseMode(env);
  return mode === "timeout-ui"
    ? verifiedTimeoutUiBuild(options)
    : mode === "draft409"
      ? verifiedDraft409Build(options)
      : verifiedBuild(options);
};
// Identity of an ordinary merged main PR is not release qualification.
// No CI run, build artifact or release credentials are issued by this check.
export async function verifiedMergedMainSource({
  sha,
  repository,
  token,
  request = fetch,
}) {
  if (!hash(sha) || repository !== "provestx/unnc-year1")
    throw new Error("Invalid merged main source");
  const get = githubRead({ repository, token, request });
  if ((await get("git/ref/heads/main")).object?.sha !== sha)
    throw new Error("Merged source is no longer current main");
  const associated = await get(`commits/${sha}/pulls?per_page=100`);
  if (!Array.isArray(associated) || associated.length >= 100)
    throw new Error("Merged pull request association is incomplete");
  const matches = associated.filter(
    (pr) =>
      Number.isSafeInteger(pr.number) &&
      pr.number > 0 &&
      pr.merged_at &&
      pr.merge_commit_sha === sha &&
      pr.base?.ref === "main",
  );
  if (matches.length !== 1)
    throw new Error("Main must identify exactly one merged pull request");
  const expected = matches[0];
  const pr = await get(`pulls/${expected.number}`);
  if (
    pr.number !== expected.number ||
    pr.merged !== true ||
    !pr.merged_at ||
    pr.merge_commit_sha !== sha ||
    pr.base?.ref !== "main" ||
    pr.base?.repo?.full_name !== repository ||
    pr.head?.repo?.full_name !== repository ||
    !hash(pr.head?.sha) ||
    pr.head.sha !== expected.head?.sha ||
    typeof pr.head.ref !== "string" ||
    !pr.head.ref ||
    pr.head.ref !== expected.head?.ref
  )
    throw new Error("Merged pull request identity did not read back");
  const source = await get(`git/commits/${pr.head.sha}`);
  const merged = await get(`git/commits/${sha}`);
  if (
    source.sha !== pr.head.sha ||
    !hash(source.tree?.sha) ||
    merged.sha !== sha ||
    merged.tree?.sha !== source.tree.sha
  )
    throw new Error("Merged main tree differs from the merged PR head");
  if ((await get("git/ref/heads/main")).object?.sha !== sha)
    throw new Error("Main changed during merged source verification");
  return {
    verificationScope: "merged-source-only",
    sourceVerified: true,
    releaseQualification: "not-verified",
    releaseReady: false,
    mainSha: sha,
    pullRequest: pr.number,
    prHeadSha: pr.head.sha,
    tree: source.tree.sha,
  };
}

const validationPolicies = {
  "targeted-linux": {
    workflow: "release-targeted-validation.yml",
    events: ["push"],
    jobs: ["targeted_validation"],
    fullRegression: false,
  },
  full: {
    workflow: "workbench-regression.yml",
    events: ["push", "workflow_dispatch"],
    jobs: ["node_regression", "browser_regression", "regression"],
    fullRegression: true,
  },
};
// A normal merged PR qualifies only after the trusted manual validation on
// that exact main commit. Source-only checks and PR diagnostics cannot qualify.
export async function verifiedMainBuild(options) {
  const identity = await verifiedMergedMainSource(options);
  const sha = identity.mainSha;
  const get = githubRead(options);
  const runs = await get(
    `actions/workflows/release-targeted-validation.yml/runs?head_sha=${sha}&per_page=100`,
  );
  if (!Array.isArray(runs.workflow_runs) || runs.workflow_runs.length >= 100)
    throw new Error("Release validation run list is incomplete");
  const run = runs.workflow_runs
    .filter(
      (item) =>
        item.head_sha === sha &&
        item.head_branch === "main" &&
        item.path === ".github/workflows/release-targeted-validation.yml" &&
        item.event === "workflow_dispatch",
    )
    .sort((a, b) => b.id - a.id)[0];
  if (
    !Number.isSafeInteger(run?.id) ||
    run.id <= 0 ||
    run.status !== "completed" ||
    run.conclusion !== "success"
  )
    throw new Error(
      "Final integration has no successful exact-scope validation run",
    );
  const jobs = await get(
    `actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
  );
  if (
    !Array.isArray(jobs.jobs) ||
    jobs.jobs.length >= 100 ||
    jobs.jobs.filter((job) => job.name === "targeted_validation").length !==
      1 ||
    jobs.jobs.find((job) => job.name === "targeted_validation").conclusion !==
      "success"
  )
    throw new Error(
      "Required exact-scope validation jobs must pass for this source SHA",
    );
  const artifacts = await get(`actions/runs/${run.id}/artifacts?per_page=100`);
  if (!Array.isArray(artifacts.artifacts) || artifacts.artifacts.length >= 100)
    throw new Error("Release artifact list is incomplete");
  const matches = artifacts.artifacts.filter(
    (item) => item.name === `workbench-build-${sha}` && !item.expired,
  );
  if (
    matches.length !== 1 ||
    !Number.isSafeInteger(matches[0].id) ||
    matches[0].id <= 0
  )
    throw new Error("Tested source build artifact is missing or expired");
  if ((await get("git/ref/heads/main")).object?.sha !== sha)
    throw new Error("Release branch changed during provenance verification");
  return {
    sha,
    mainSha: sha,
    tree: identity.tree,
    runId: run.id,
    artifactId: matches[0].id,
    validationScope: "targeted-main",
    fullRegression: false,
  };
}
export async function verifiedBuild({
  sha,
  branch = "main",
  repository,
  token,
  request = fetch,
  validationScope = "targeted-linux",
}) {
  const policy = validationPolicies[validationScope];
  if (
    !Object.hasOwn(validationPolicies, validationScope) ||
    (sha !== undefined && !hash(sha)) ||
    !["main", integration].includes(branch) ||
    !/^[\w.-]+\/[\w.-]+$/.test(repository ?? "")
  )
    throw new Error("Invalid release source");
  const get = githubRead({ repository, token, request });
  const current = await get(`git/ref/heads/${branch}`);
  sha ??= current.object?.sha;
  if (!hash(sha) || current.object?.sha !== sha)
    throw new Error(`Release commit is no longer current ${branch}`);
  let mainSha = null;
  if (branch === "main") {
    mainSha = sha;
    const associated = await get(`commits/${mainSha}/pulls?per_page=100`);
    if (
      Array.isArray(associated) &&
      associated.some(
        (pr) =>
          pr.merge_commit_sha === mainSha &&
          pr.base?.ref === "main" &&
          pr.merged_at &&
          pr.head?.ref !== integration,
      )
    ) {
      if (validationScope !== "targeted-linux")
        throw new Error("Invalid release source");
      return verifiedMainBuild({ sha: mainSha, repository, token, request });
    }
    const matches = associated.filter(
      (pr) =>
        pr.merge_commit_sha === mainSha &&
        pr.base?.ref === "main" &&
        pr.head?.ref === integration &&
        pr.merged_at,
    );
    if (matches.length !== 1)
      throw new Error(
        "Main must be the merge of the final integration pull request",
      );
    const pr = await get(`pulls/${matches[0].number}`);
    if (
      pr.merged !== true ||
      pr.merge_commit_sha !== mainSha ||
      pr.base?.ref !== "main" ||
      pr.head?.ref !== integration ||
      pr.base?.repo?.full_name !== repository ||
      pr.head?.repo?.full_name !== repository ||
      !hash(pr.head?.sha)
    )
      throw new Error("Final merged pull request provenance did not read back");
    sha = pr.head.sha;
    if ((await get(`git/ref/heads/${integration}`)).object?.sha !== sha)
      throw new Error("Final integration head changed after review");
  }
  const source = await get(`git/commits/${sha}`);
  if (source.sha !== sha || !hash(source.tree?.sha))
    throw new Error("Tested source tree is unavailable");
  const tree = source.tree.sha;
  if (mainSha) {
    const promoted = await get(`git/commits/${mainSha}`);
    if (promoted.sha !== mainSha || promoted.tree?.sha !== tree)
      throw new Error(
        "Merged main tree differs from the tested integration source",
      );
  }
  const runs = await get(
    `actions/workflows/${policy.workflow}/runs?head_sha=${sha}&per_page=100`,
  );
  const run = runs.workflow_runs
    ?.filter(
      (item) =>
        item.head_sha === sha &&
        item.head_branch === integration &&
        item.path === `.github/workflows/${policy.workflow}` &&
        policy.events.includes(item.event),
    )
    .sort((a, b) => b.id - a.id)[0];
  if (!run || run.status !== "completed" || run.conclusion !== "success")
    throw new Error(
      "Final integration has no successful exact-scope validation run",
    );
  const jobs = await get(
    `actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
  );
  if (
    !policy.jobs.every((name) => {
      const matches = jobs.jobs?.filter((job) => job.name === name) ?? [];
      return matches.length === 1 && matches[0].conclusion === "success";
    })
  )
    throw new Error(
      "Required exact-scope validation jobs must pass for this source SHA",
    );
  const artifacts = await get(`actions/runs/${run.id}/artifacts?per_page=100`);
  const artifact = artifacts.artifacts?.find(
    (item) => item.name === `workbench-build-${sha}` && !item.expired,
  );
  if (!artifact)
    throw new Error("Tested source build artifact is missing or expired");
  if ((await get(`git/ref/heads/${branch}`)).object?.sha !== (mainSha ?? sha))
    throw new Error("Release branch changed during provenance verification");
  return {
    runId: run.id,
    artifactId: artifact.id,
    sha,
    mainSha,
    tree,
    validationScope,
    fullRegression: policy.fullRegression,
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const options = {
      sha: process.env.RELEASE_SOURCE_BRANCH
        ? undefined
        : process.env.GITHUB_SHA,
      branch: process.env.RELEASE_SOURCE_BRANCH || "main",
      repository: process.env.GITHUB_REPOSITORY,
      token: process.env.GH_TOKEN,
    };
    if (
      process.env.EXPECTED_RELEASE_SHA !== undefined &&
      (!hash(process.env.EXPECTED_RELEASE_SHA) ||
        process.env.EXPECTED_RELEASE_SHA !== options.sha)
    )
      throw new Error("Expected release SHA differs from workflow checkout");
    if (
      process.env.RELEASE_REOPEN_AFTER_VERIFICATION === "true" &&
      unvalidatedReleaseMode()
    )
      throw new Error("Reopening requires a qualified read-only release");
    if (process.argv[2] === "--merged-source-provenance") {
      if (
        process.argv.length !== 3 ||
        process.env.GITHUB_ACTIONS !== "true" ||
        process.env.GITHUB_EVENT_NAME !== "push" ||
        process.env.GITHUB_REF !== "refs/heads/main" ||
        options.branch !== "main" ||
        unvalidatedReleaseMode() !== null
      )
        throw new Error(
          "Merged-source-only verification requires a main push without release modes",
        );
      const result = await verifiedMergedMainSource(options);
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        "source-verified=true\nrelease-ready=false\nrelease-qualification=not-verified\n",
      );
      console.log("MERGED_MAIN_SOURCE " + JSON.stringify(result));
      console.log(
        "Merged source verified; release qualification is not verified. No validation run or build artifact credentials issued.",
      );
    } else {
      let mode = unvalidatedReleaseMode();
      if (
        process.argv[2] === "--promotion-provenance" &&
        draft409PullRequest > 0 &&
        options.branch === "main" &&
        hash(options.sha) &&
        options.repository === "provestx/unnc-year1"
      ) {
        const associated = await githubRead(options)(
          `commits/${options.sha}/pulls?per_page=100`,
        );
        for (const [number, branch, fixedMode] of [
          [draft409PullRequest, draft409Branch, "draft409"],
          ...timeoutUiSources.map(([number, branch]) => [
            number,
            branch,
            "timeout-ui",
          ]),
        ])
          if (
            associated.some(
              (pr) =>
                pr.number === number &&
                pr.merge_commit_sha === options.sha &&
                pr.head?.ref === branch &&
                pr.base?.ref === "main" &&
                pr.merged_at,
            )
          )
            mode = fixedMode;
      }
      const result = await verifiedReleaseSource(options, {
        RELEASE_UNVALIDATED_DRAFT409: String(mode === "draft409"),
        RELEASE_UNVALIDATED_TIMEOUT_UI: String(mode === "timeout-ui"),
      });
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        `run-id=${result.runId ?? ""}\nartifact-id=${result.artifactId ?? ""}\nsource-sha=${result.sha}\nmain-sha=${result.mainSha ?? ""}\npr-head-sha=${result.prHeadSha ?? ""}\ntree=${result.tree}\nvalidation-scope=${result.validationScope}\nfull-regression=${result.fullRegression}\nupload-processing-schedule=${result.uploadProcessingSchedule === true}\n`,
      );
      console.log(
        result.validationScope === "unvalidated"
          ? `Unvalidated fixed hotfix provenance: main/build ${result.sha}; PR head ${result.prHeadSha}; tree ${result.tree}; validationScope=unvalidated; testsRun=false; fullRegression=false; no CI run or artifact used.`
          : result.mainSha
            ? `Candidate promotion provenance: source ${result.sha}; main ${result.mainSha}; tree ${result.tree}; validationScope=${result.validationScope}; fullRegression=${result.fullRegression}; run ${result.runId}. No main tests were rerun.`
            : `Integration source ${result.sha}; tree ${result.tree}; validationScope=${result.validationScope}; fullRegression=${result.fullRegression}; run ${result.runId}`,
      );
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
