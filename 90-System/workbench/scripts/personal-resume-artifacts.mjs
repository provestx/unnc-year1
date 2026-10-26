// Read-only Actions resolution for the exact personal-release continuation.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { verifyPersonalContinuationSource } from "./personal-release-resume.mjs";
const stop = (reason) => {
  throw Error("PERSONAL_RESUME_" + reason);
};
export async function resolvePersonalResumeArtifacts({
  runId,
  runAttempt,
  sha,
  env = process.env,
  request = fetch,
}) {
  if (
    !/^\d+$/.test(runId ?? "") ||
    !/^\d+$/.test(runAttempt ?? "") ||
    Number(runId) <= 0 ||
    Number(runAttempt) <= 0 ||
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_SHA !== sha
  )
    stop("SOURCE_MISMATCH");
  const get = async (route) => {
    const response = await request(
      `https://api.github.com/repos/provestx/unnc-year1/${route}`,
      {
        headers: {
          Authorization: `Bearer ${env.GH_TOKEN}`,
          Accept: "application/vnd.github+json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      },
    );
    if (!response.ok) stop("ACTIONS_READ_FAILED");
    return response.json();
  };
  const run = await get(`actions/runs/${runId}`);
  if (
    String(run.id) !== runId ||
    String(run.run_attempt) !== runAttempt ||
    run.head_sha !== sha ||
    run.head_branch !== "main" ||
    run.repository?.full_name !== env.GITHUB_REPOSITORY ||
    run.head_repository?.full_name !== env.GITHUB_REPOSITORY ||
    run.event !== "workflow_dispatch" ||
    ![
      ".github/workflows/publish-site.yml",
      ".github/workflows/resume-personal-release.yml",
    ].includes(run.path) ||
    run.status !== "completed" ||
    !["failure", "cancelled"].includes(run.conclusion)
  )
    stop("ORIGINAL_RUN_MISMATCH");
  if ((await get("git/ref/heads/main")).object?.sha !== sha)
    stop("MAIN_CHANGED");
  const artifacts = await get(`actions/runs/${runId}/artifacts?per_page=100`);
  if (!Array.isArray(artifacts.artifacts) || artifacts.total_count >= 100)
    stop("ARTIFACT_LIST_INCOMPLETE");
  const exact = (name) => {
    const matches = artifacts.artifacts.filter((item) => item.name === name);
    if (
      matches.length !== 1 ||
      matches[0].expired ||
      !Number.isSafeInteger(matches[0].id) ||
      matches[0].id <= 0
    )
      stop("EXACT_ARTIFACT_UNAVAILABLE");
    return matches[0].id;
  };
  return {
    backupArtifactId: exact(`release-backup-${runId}`),
    checkpointArtifactId: exact(
      `personal-release-checkpoint-${runId}-${runAttempt}`,
    ),
  };
}
export async function qualifyPersonalResumeContext({
  directory,
  checkpointDirectory,
  originalRunId,
  sha,
  env = process.env,
  verify = verifyPersonalContinuationSource,
}) {
  const files = fs
    .readdirSync(checkpointDirectory)
    .filter((name) =>
      /^(?:personal-context|personal-continuation-\d+-\d+)\.json$/.test(name),
    );
  if (files.length !== 1) stop("CHECKPOINT_AMBIGUOUS");
  const bytes = fs.readFileSync(path.join(checkpointDirectory, files[0]));
  const saved = JSON.parse(bytes);
  if (
    saved.contextVersion !== 2 ||
    saved.runId !== originalRunId ||
    saved.mainSha !== sha ||
    !saved.validation ||
    !/^[a-f0-9]{40}$/.test(saved.sha ?? "") ||
    !/^[a-f0-9]{40}$/.test(saved.tree ?? "")
  )
    stop("CHECKPOINT_INCOMPLETE");
  const result = await verify({
    sha,
    repository: env.GITHUB_REPOSITORY,
    token: env.GH_TOKEN,
    runId: saved.validation.runId,
    runAttempt: saved.validation.runAttempt,
  });
  if (
    result.mainSha !== sha ||
    result.sha !== saved.sha ||
    result.tree !== saved.tree ||
    result.artifactId !== saved.validation.artifactId ||
    result.runId !== saved.validation.runId ||
    result.runAttempt !== saved.validation.runAttempt
  )
    stop("CURRENT_QUALIFICATION_CHANGED");
  fs.copyFileSync(
    path.join(checkpointDirectory, files[0]),
    path.join(directory, files[0]),
  );
  fs.chmodSync(path.join(directory, files[0]), 0o600);
  return {
    sourceSha: result.sha,
    sourceTree: result.tree,
    buildRunId: result.runId,
    buildArtifactId: result.artifactId,
    contextFile: files[0],
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const result =
      process.argv[2] === "resolve"
        ? await resolvePersonalResumeArtifacts({
            runId: process.env.PERSONAL_ORIGINAL_RUN_ID,
            runAttempt: process.env.PERSONAL_ORIGINAL_ATTEMPT,
            sha: process.env.EXPECTED_RELEASE_SHA,
          })
        : process.argv[2] === "qualify"
          ? await qualifyPersonalResumeContext({
              directory: process.env.RELEASE_BACKUP_DIR,
              checkpointDirectory: process.env.PERSONAL_CHECKPOINT_DIR,
              originalRunId: process.env.PERSONAL_RESUME_RUN_ID,
              sha: process.env.EXPECTED_RELEASE_SHA,
            })
          : stop("UNKNOWN_COMMAND");
    for (const [key, value] of Object.entries(result))
      fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  } catch (error) {
    console.error(
      /^PERSONAL_RESUME_[A-Z_]+$/.test(error?.message ?? "")
        ? error.message
        : "PERSONAL_RESUME_READ_ONLY_CHECK_FAILED",
    );
    process.exitCode = 1;
  }
}
