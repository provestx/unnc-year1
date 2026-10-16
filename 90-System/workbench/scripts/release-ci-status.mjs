// Select the successful CI run for this exact main commit; never rerun tests.
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export async function verifiedBuild({
  sha,
  repository,
  token,
  request = fetch,
}) {
  if (
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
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
  const main = await get("git/ref/heads/main");
  if (main.object?.sha !== sha)
    throw new Error("Release commit is no longer current main");
  const runs = await get(
    `actions/workflows/workbench-regression.yml/runs?head_sha=${sha}&event=push&per_page=100`,
  );
  const run = runs.workflow_runs
    ?.filter((item) => item.head_sha === sha && item.head_branch === "main")
    .sort((a, b) => b.id - a.id)[0];
  if (!run || run.status !== "completed" || run.conclusion !== "success")
    throw new Error("Current main has no completed green CI run");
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
    throw new Error("Both Node and browser regression must pass for this SHA");
  const artifacts = await get(`actions/runs/${run.id}/artifacts?per_page=100`);
  const artifact = artifacts.artifacts?.find(
    (item) => item.name === `workbench-build-${sha}` && !item.expired,
  );
  if (!artifact)
    throw new Error(
      "Tested build artifact is missing or expired; run CI on main",
    );
  return { runId: run.id, artifactId: artifact.id, sha };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const result = await verifiedBuild({
      sha: process.env.GITHUB_SHA,
      repository: process.env.GITHUB_REPOSITORY,
      token: process.env.GH_TOKEN,
    });
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `run-id=${result.runId}\nartifact-id=${result.artifactId}\n`,
    );
    console.log(`CI verified for ${result.sha}; run ${result.runId}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
