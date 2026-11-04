// This first-batch release uses the user's authorized targeted Linux validation.
// Keep full validation available explicitly; never relabel targeted as full CI.
// Main promotion proves the same tree, not another test run on the merge SHA.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
// The retired fixed-PR exceptions never grant new publication eligibility.
const integration = "codex/1.1-integration";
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

export function verifiedReleaseSource(options, env = process.env) {
  if (unvalidatedReleaseMode(env))
    return Promise.reject(
      new Error(
        "Retired unvalidated release exceptions cannot qualify a publication",
      ),
    );
  if (env.RELEASE_REUSE_PRIOR_VALIDATION === "true") {
    if ((env.RELEASE_VALIDATION_SCOPE || "targeted-main") !== "targeted-main")
      return Promise.reject(
        new Error("Prior validation requires ordinary release scope"),
      );
    return verifiedMainBuild({
      ...options,
      expectedRunId: env.RELEASE_EXPECTED_PRIOR_RUN_ID,
      expectedRunAttempt: env.RELEASE_EXPECTED_PRIOR_RUN_ATTEMPT,
    });
  }
  const runId = env.RELEASE_VALIDATION_RUN_ID;
  const runAttempt = env.RELEASE_VALIDATION_RUN_ATTEMPT;
  if (runId !== undefined || runAttempt !== undefined)
    return verifiedCurrentRunBuild({
      ...options,
      runId: Number(runId),
      runAttempt: Number(runAttempt),
    });
  // Short-term diagnostic compatibility with the independent exact-main run.
  return verifiedMainBuild(options);
}
// Identity of an ordinary merged main PR is not release qualification.
// No CI run, build artifact or release credentials are issued by this check.
export async function verifiedMergedMainSource({
  sha,
  repository,
  token,
  request = fetch,
  requireMatchingHeadTree = true,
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
    !hash(merged.tree?.sha) ||
    (requireMatchingHeadTree && merged.tree.sha !== source.tree.sha)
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
    tree: merged.tree.sha,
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
// A successful validation job can qualify the same run while publish is running.
// The current attempt API, artifact name and manifest bind reruns independently.
export const verifiedCurrentRunBuild = (options) =>
  verifiedRunBuild(options, false);
// Explicit continuation verifies the completed validation job in an interrupted
// publication. It still requires the latest original attempt and current main.
export const verifiedContinuationBuild = (options) =>
  verifiedRunBuild(options, true);
async function verifiedRunBuild(options, continuation) {
  const { runId, runAttempt } = options;
  if (
    !Number.isSafeInteger(runId) ||
    runId <= 0 ||
    !Number.isSafeInteger(runAttempt) ||
    runAttempt <= 0
  )
    throw new Error("Invalid validation run identity");
  const scope = process.env.RELEASE_VALIDATION_SCOPE || "targeted-main";
  // Ordinary publication validates and seals the exact merged main; fixed
  // one-time scopes retain their original PR-head and parent constraints.
  const identity = await verifiedMergedMainSource({
    ...options,
    requireMatchingHeadTree: scope !== "targeted-main",
  });
  const sha = identity.mainSha;
  const get = githubRead(options);
  if (
    ![
      "targeted-main",
      "repair-9faf-once",
      "email-6f-once",
      "openai-email-once",
      "invite-openai-once",
      "grade-fix-once",
      "learning-email-20261102-once",
      "tutorial-guide-20261102-once",
      "fixes-1-20-20261102-once",
      "recall-followup-20261102-once",
      "guided-valid-feedback-20261102-once",
      "learning-batch-20261102-once",
      "temporary-unlimited-20261102-once",
      "audit-fixes-20261102-once",
      "archived-ocr-20261102-once",
      "regeneration-denied-20261103-once",
      "provider-diagnostic-20261103-once",
      "one-time-openai-diagnostic-20261103-once",
      "scheduled-openai-diagnostic-20261103-once",
      "cleanup-openai-diagnostic-20261103-once",
      "rejected-question-retry-20261103-once",
      "queue-read-deadline-20261103-once",
      "long-question-evidence-20261103-once",
      "compact-question-evidence-20261103-once",
      "background-question-compat-20261103-once",
      "background-question-queue-20261103-once",
      "today-loading-20261103-once",
      "archived-scan-pipeline-20261103-once",
      "queue-archive-refresh-20261103-once",
      "grade-identity-20261103-once",
      "verified-assets-save-20261103-once",
      "intake-stage-timing-20261103-once",
      "idle-prefetch-20261103-once",
      "grade-readbacks-20261103-once",
      "serial-upload-wakeup-20261103-once",
      "intake-guard-read-20261103-once",
    ].includes(scope)
  )
    throw new Error("Invalid release scope");
  if (scope === "repair-9faf-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      identity.pullRequest !== 227 ||
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "9fafc4cbb6fad1edd779849ef7db8323af0d42d3" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "6ead2129a32a80995a7e2804f7fe88e10c24490a" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("One-time repair merge identity mismatch");
  }
  if (scope === "recall-followup-20261102-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "4d2eaa916f5f366e52d2cd613e0027c2c94c1ec2" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "bd6048d0683d18685a4cd3687e3c5e806cb03ac0" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Recall/followup merge identity mismatch");
  }
  if (scope === "guided-valid-feedback-20261102-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "515a8d9a39919c543d8b55e22103f115e30a8991" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "8c1e3920b9b75588d5a46f68c33e4db4648938ec" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Guided feedback merge identity mismatch");
  }
  if (scope === "learning-batch-20261102-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "231b715500fca2b95db8873960eb23315f29e157" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "74a889a1a2a2e8e0f0468eab0af876daa0bda034" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Learning batch merge identity mismatch");
  }
  if (scope === "temporary-unlimited-20261102-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "ebe2916f752a5b04a96f2a2a9d6bb8f22f6816cd" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "a0aa1d08b0d079f628795430f02846de6a271cb5" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Learning batch merge identity mismatch");
  }
  if (scope === "background-question-compat-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "4963f1c01bd96f0fe7b87255226273a9f27dbad7" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "51d678ab13f7d69fe1b8a87395a3f6778c9f786a" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "today-loading-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "ef87ebdaeaa6f1601b47f39db404a1afa713e26a" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "8d0b720b39e0be02cbe87d57949558a539e263a5" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "intake-guard-read-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "1f5a2526e08ee740ed19754474c45d792fb1d5ab" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "dfc318f4874b35e371bf9df9d2826c278e5837f7" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "serial-upload-wakeup-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "cb54f357dd9ca04d5c9633726ace841d8bdf4ac7" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "999e408480c4821f9ddcb08d92e86e091d59645c" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "grade-readbacks-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "6bef9a492d73abe6681632bbbd9078692cd2a063" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "1af612da562594ae5220a1b1d05e1d5eb4a0a5eb" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "idle-prefetch-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "6aa5f6abc026b14dc73913d15efe6586cd6061f0" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "b1f9abb52d39cd1a992b25e409a56386a8bd57bd" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "verified-assets-save-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "d546f0fc0927d318d1a1a5b331f01b6d9d90d098" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "54ef2e6ebc98efccacde7a14b4a60da749347f71" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "intake-stage-timing-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "1f120d5dc8ad4d8b562babc7728cd25480a7eaf7" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "834f4bcdab57948b7a0c2af44e2ac6241933a8dc" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "grade-identity-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "bca2e77f050030667f8ce3e8b0bb3ba797626efe" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "b354b6c2d79504fc8d467963ff9636be584e39e9" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "archived-scan-pipeline-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "e9a2ed6cd77ee143b7f16c58bf33a2d22f89c355" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "aeb38b6410108c99a810ad37dca0ce8318aeda63" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "queue-archive-refresh-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "b01dbd4ee3207e9033b4a84631c8dd7f2d424379" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "f8bbcb5ea3793b1e4848c7acba63d076c1843bf8" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "background-question-queue-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "876cc8aece88518c2efec6fd5343fd3775c8c713" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "3e0dc0bdba2b040f905a88657a45d474ca961ea6" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "compact-question-evidence-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "328c088748de06db83374707e749644df13dba76" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "25e1ea6e70e9aba2423e1e76e0a9efdfa037a248" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "long-question-evidence-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "041d24c86d8d65d160cbb75623908818b349dbe1" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "9838a657d196a036675325938c43912126f67374" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "queue-read-deadline-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "9f8485b96fac77884c756fc03b3964811a7c8f72" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "2ce7ae06de2c461de7fc90e56eed16e51470024e" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "rejected-question-retry-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "065924e18716fbfa09c5e947904ae6502614738f" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "6d6cd304c72caa5e4154603fa2ade7c90048ce1e" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Retry release merge identity mismatch");
  }
  if (scope === "cleanup-openai-diagnostic-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "956f7ac307c962f4e5a155b9a85287fafefba2e2" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "15f127685639c7059998b6dabb061437eb65d69a" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Archived OCR merge identity mismatch");
  }
  if (scope === "scheduled-openai-diagnostic-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "b2767ea711e93a96494f64813cdcd5898dc42c6d" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "4e065478fd824c3e1cdde648559f7bd168c361f4" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Archived OCR merge identity mismatch");
  }
  if (scope === "one-time-openai-diagnostic-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "3cba59578df05e1700254e9d3820acec65f308c6" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "7df30679afd37ae68d5e0c547c3374b08460b40e" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Archived OCR merge identity mismatch");
  }
  if (scope === "provider-diagnostic-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "6ec39fa9c2c2740d3eefade20677b877b6e24382" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "3c96461c867d44d2b7f912d76b68205c9593fde9" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Archived OCR merge identity mismatch");
  }
  if (scope === "regeneration-denied-20261103-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "4e944ad32693ee5eb08361e37fba3a5788d34f6c" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "6605a0aed63b19969f13a89ff72eb4d5308e5e58" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Archived OCR merge identity mismatch");
  }
  if (scope === "archived-ocr-20261102-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "bd550d62d0a5b81005e259699d136bba46dd3455" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "fa2c6ba7044acedd4c1e38198e24d5a314d6f45d" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Archived OCR merge identity mismatch");
  }
  if (scope === "audit-fixes-20261102-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "6fecbe870dbbc709297bc276d2bf92c43b212a2e" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "15d9489d2f1884847fe75a16d9e3a8454b9957fc" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Audit fixes merge identity mismatch");
  }
  if (scope === "fixes-1-20-20261102-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "90237bf30bc3df6b64c677912485d892cb3772ff" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "6c8f8c3a03ac0391c80a534f980258020d08b595" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Fixes 1–20 merge identity mismatch");
  }
  if (scope === "tutorial-guide-20261102-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "5d5a7d4f105c88f3fbbdc184359056f3d0ca0c6a" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "0d73ec96bd5929264c31e7d832e458cdcda91b83" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Tutorial guide merge identity mismatch");
  }
  if (scope === "learning-email-20261102-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "744c95aedf2a4a294ebe90f5602b0eba0d724b31" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "88c42d22aded7a5e5ca76228c8e97daecca4cf50" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Learning/email merge identity mismatch");
  }
  if (scope === "grade-fix-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "3551f60066a3517851762271d2d47b1fc8547a74" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "39227d266a28d244a3753b64b76eee94ed68fbfb" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Email login merge identity mismatch");
  }
  if (scope === "invite-openai-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "201442f2ab0d5b64be4910d11be69a1ba1443038" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "f51c96397aaf17e77054af72da749360b68acf95" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("Invitation merge identity mismatch");
  }
  if (scope === "openai-email-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "20dd14e3cc57bca431a0a903948965e82bceb104" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "5237c79965e5a71a61df3cffe7394fad17ce3124" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("One-time combined merge identity mismatch");
  }
  if (scope === "email-6f-once") {
    const head = await get(`git/commits/${identity.prHeadSha}`);
    const merged = await get(`git/commits/${sha}`);
    if (
      head.parents?.length !== 1 ||
      head.parents[0]?.sha !== "3b9c65789d2028cee7222faabc0c391c603331ac" ||
      merged.parents?.length !== 2 ||
      merged.parents[0]?.sha !== "649225a0c1384bdfe5838eb1562fa3b91ad275fe" ||
      merged.parents[1]?.sha !== identity.prHeadSha
    )
      throw new Error("One-time email merge identity mismatch");
  }
  const workflow = await get("actions/workflows/publish-site.yml");
  const run = await get(`actions/runs/${runId}`);
  if (
    !Number.isSafeInteger(workflow.id) ||
    workflow.path !== ".github/workflows/publish-site.yml" ||
    run.id !== runId ||
    run.workflow_id !== workflow.id ||
    run.run_attempt !== runAttempt ||
    run.head_sha !== sha ||
    run.head_branch !== "main" ||
    run.event !== "workflow_dispatch" ||
    run.path !== workflow.path ||
    run.repository?.full_name !== options.repository ||
    run.head_repository?.full_name !== options.repository ||
    !["in_progress", "completed"].includes(run.status) ||
    (run.status === "completed" &&
      run.conclusion !== "success" &&
      !(continuation && ["failure", "cancelled"].includes(run.conclusion)))
  )
    throw new Error(
      "Validation run does not identify the current trusted publication attempt",
    );
  const jobs = await get(
    `actions/runs/${runId}/attempts/${runAttempt}/jobs?per_page=100`,
  );
  const matches =
    jobs.jobs?.filter((job) => job.name === "validate_build") ?? [];
  const job = matches[0];
  if (
    !Array.isArray(jobs.jobs) ||
    jobs.jobs.length >= 100 ||
    matches.length !== 1 ||
    job.run_id !== runId ||
    job.run_attempt !== runAttempt ||
    job.head_sha !== sha ||
    job.status !== "completed" ||
    job.conclusion !== "success" ||
    !Number.isFinite(Date.parse(job.started_at)) ||
    !Number.isFinite(Date.parse(job.completed_at))
  )
    throw new Error(
      "Current attempt validate_build job must pass before publication",
    );
  const artifacts = await get(`actions/runs/${runId}/artifacts?per_page=100`);
  const artifactName = `workbench-build-${sha}-${runId}-${runAttempt}`;
  const builds =
    artifacts.artifacts?.filter((item) => item.name === artifactName) ?? [];
  const artifact = builds[0];
  if (
    !Array.isArray(artifacts.artifacts) ||
    artifacts.artifacts.length >= 100 ||
    builds.length !== 1 ||
    !Number.isSafeInteger(artifact.id) ||
    artifact.id <= 0 ||
    artifact.expired !== false ||
    artifact.workflow_run?.id !== runId ||
    artifact.workflow_run?.head_sha !== sha ||
    !Number.isFinite(Date.parse(artifact.created_at)) ||
    Date.parse(artifact.created_at) < Date.parse(job.started_at) ||
    Date.parse(artifact.created_at) > Date.parse(job.completed_at)
  )
    throw new Error(
      "Current validation job original build artifact is missing, ambiguous or expired",
    );
  const finalRun = await get(`actions/runs/${runId}`);
  if (
    finalRun.run_attempt !== runAttempt ||
    !["in_progress", "completed"].includes(finalRun.status) ||
    (finalRun.status === "completed" &&
      finalRun.conclusion !== "success" &&
      !(
        continuation && ["failure", "cancelled"].includes(finalRun.conclusion)
      )) ||
    (await get("git/ref/heads/main")).object?.sha !== sha
  )
    throw new Error(
      "Release main or validation attempt changed during provenance verification",
    );
  return {
    sha,
    mainSha: sha,
    tree: identity.tree,
    runId,
    runAttempt,
    artifactId: artifact.id,
    artifactName,
    validationScope: scope,
    fullRegression: false,
  };
}
export async function verifiedMainBuild(options) {
  // The exact merged main has its own successful validation and artifact;
  // unlike PR-head reuse, this does not depend on matching the PR head tree.
  const identity = await verifiedMergedMainSource({
    ...options,
    requireMatchingHeadTree: false,
  });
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
    !Number.isSafeInteger(run.run_attempt) ||
    run.run_attempt <= 0 ||
    (options.expectedRunId && Number(options.expectedRunId) !== run.id) ||
    (options.expectedRunAttempt &&
      Number(options.expectedRunAttempt) !== run.run_attempt) ||
    run.status !== "completed" ||
    run.conclusion !== "success"
  )
    throw new Error(
      "Final integration has no successful exact-scope validation run",
    );
  const jobs = await get(
    `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
  );
  const validationJob = jobs.jobs?.find(
    (job) => job.name === "targeted_validation",
  );
  if (
    !Array.isArray(jobs.jobs) ||
    jobs.jobs.length >= 100 ||
    jobs.jobs.filter((job) => job.name === "targeted_validation").length !==
      1 ||
    validationJob.conclusion !== "success" ||
    validationJob.status !== "completed" ||
    validationJob.run_id !== run.id ||
    validationJob.run_attempt !== run.run_attempt ||
    validationJob.head_sha !== sha ||
    !Number.isFinite(Date.parse(validationJob.started_at)) ||
    !Number.isFinite(Date.parse(validationJob.completed_at))
  )
    throw new Error(
      "Required exact-scope validation jobs must pass for this source SHA",
    );
  const artifacts = await get(`actions/runs/${run.id}/artifacts?per_page=100`);
  if (!Array.isArray(artifacts.artifacts) || artifacts.artifacts.length >= 100)
    throw new Error("Release artifact list is incomplete");
  const matches = artifacts.artifacts.filter(
    (item) => item.name === `workbench-build-${sha}` && item.expired === false,
  );
  if (
    matches.length !== 1 ||
    !Number.isSafeInteger(matches[0].id) ||
    matches[0].id <= 0 ||
    matches[0].workflow_run?.id !== run.id ||
    matches[0].workflow_run?.head_sha !== sha ||
    !Number.isFinite(Date.parse(matches[0].created_at)) ||
    Date.parse(matches[0].created_at) < Date.parse(validationJob.started_at) ||
    Date.parse(matches[0].created_at) > Date.parse(validationJob.completed_at)
  )
    throw new Error("Tested source build artifact is missing or expired");
  if ((await get("git/ref/heads/main")).object?.sha !== sha)
    throw new Error("Release branch changed during provenance verification");
  return {
    sha,
    mainSha: sha,
    tree: identity.tree,
    runId: run.id,
    runAttempt: run.run_attempt,
    artifactId: matches[0].id,
    artifactName: matches[0].name,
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
      sha: process.env.GITHUB_SHA,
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
        process.env.RELEASE_SOURCE_BRANCH ||
        unvalidatedReleaseMode() !== null
      )
        throw new Error(
          "Merged-source-only verification requires a main push without release modes",
        );
      const result = await verifiedMergedMainSource({
        ...options,
        requireMatchingHeadTree: false,
      });
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        "source-verified=true\nrelease-ready=false\nrelease-qualification=not-verified\n",
      );
      console.log("MERGED_MAIN_SOURCE " + JSON.stringify(result));
    } else {
      if (process.argv.length !== 2)
        throw new Error("Unsupported release qualification command");
      const result = await verifiedReleaseSource(options);
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        `run-id=${result.runId}\nrun-attempt=${result.runAttempt ?? ""}\nartifact-id=${result.artifactId}\nartifact-name=${result.artifactName ?? `workbench-build-${result.sha}`}\nsource-sha=${result.sha}\nmain-sha=${result.mainSha}\ntree=${result.tree}\nvalidation-scope=${result.validationScope}\nfull-regression=${result.fullRegression}\n`,
      );
      console.log("RELEASE_QUALIFICATION " + JSON.stringify(result));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
