// One full CI on the final integration source. Main promotion is provenance,
// never a claim that the merge SHA reran those tests.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
const integration = "codex/1.1-integration";
const hash = (value) => /^[a-f0-9]{40}$/.test(value ?? "");
export async function verifiedBuild({
  sha,
  branch = "main",
  repository,
  token,
  request = fetch,
}) {
  if (
    (sha !== undefined && !hash(sha)) ||
    !["main", integration].includes(branch) ||
    !/^[\w.-]+\/[\w.-]+$/.test(repository ?? "")
  )
    throw new Error("Invalid release source");
  const get = async (route) => {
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
  const current = await get(`git/ref/heads/${branch}`);
  sha ??= current.object?.sha;
  if (!hash(sha) || current.object?.sha !== sha)
    throw new Error(`Release commit is no longer current ${branch}`);
  let mainSha = null;
  if (branch === "main") {
    mainSha = sha;
    const associated = await get(`commits/${mainSha}/pulls?per_page=100`);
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
    `actions/workflows/workbench-regression.yml/runs?head_sha=${sha}&event=push&per_page=100`,
  );
  const run = runs.workflow_runs
    ?.filter(
      (item) => item.head_sha === sha && item.head_branch === integration,
    )
    .sort((a, b) => b.id - a.id)[0];
  if (!run || run.status !== "completed" || run.conclusion !== "success")
    throw new Error("Final integration has no completed green full CI run");
  const jobs = await get(
    `actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
  );
  if (
    !["node_regression", "browser_regression", "regression"].every((name) =>
      jobs.jobs?.some(
        (job) => job.name === name && job.conclusion === "success",
      ),
    )
  )
    throw new Error(
      "Both Node and browser regression must pass for this source SHA",
    );
  const artifacts = await get(`actions/runs/${run.id}/artifacts?per_page=100`);
  const artifact = artifacts.artifacts?.find(
    (item) => item.name === `workbench-build-${sha}` && !item.expired,
  );
  if (!artifact)
    throw new Error("Tested source build artifact is missing or expired");
  if ((await get(`git/ref/heads/${branch}`)).object?.sha !== (mainSha ?? sha))
    throw new Error("Release branch changed during provenance verification");
  return { runId: run.id, artifactId: artifact.id, sha, mainSha, tree };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const result = await verifiedBuild({
      sha: process.env.RELEASE_SOURCE_BRANCH
        ? undefined
        : process.env.GITHUB_SHA,
      branch: process.env.RELEASE_SOURCE_BRANCH || "main",
      repository: process.env.GITHUB_REPOSITORY,
      token: process.env.GH_TOKEN,
    });
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `run-id=${result.runId}\nartifact-id=${result.artifactId}\nsource-sha=${result.sha}\nmain-sha=${result.mainSha ?? ""}\ntree=${result.tree}\n`,
    );
    console.log(
      result.mainSha
        ? `Candidate promotion provenance: tested source ${result.sha}; main ${result.mainSha}; tree ${result.tree}; full CI run ${result.runId}. No main tests were rerun.`
        : `Full CI verified for integration source ${result.sha}; tree ${result.tree}; run ${result.runId}`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
