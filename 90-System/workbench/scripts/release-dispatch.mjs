// One existing GitHub CLI channel. This command never retries a dispatch.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
const repository = "provestx/unnc-year1";
const workflow = "publish-site.yml";
const shaPattern = /^[a-f0-9]{40}$/;
function cliApi(route, body) {
  const args = [
    "api",
    route === "user" ? "user" : `repos/${repository}/${route}`,
  ];
  if (body !== undefined) args.push("--method", "POST", "--input", "-");
  const result = spawnSync("gh", args, {
    input: body === undefined ? undefined : JSON.stringify(body),
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error?.code === "ENOENT") return { error: "channel_unsupported" };
  if (result.status !== 0 || result.error) {
    // Never echo CLI stderr: it can contain credential or response details.
    const http = Number(result.stderr?.match(/HTTP (\d{3})/)?.[1]);
    return {
      error:
        http === 401 ||
        /gh auth login|not logged|authentication required/i.test(
          result.stderr ?? "",
        )
          ? "authentication_invalid"
          : [403, 404, 405, 422].includes(http)
            ? "channel_unsupported"
            : "request_uncertain",
      http: http || undefined,
    };
  }
  if (!result.stdout.trim()) return { value: null };
  try {
    return { value: JSON.parse(result.stdout) };
  } catch {
    return { error: "request_uncertain" };
  }
}
function runResult(run, reconciled = false) {
  const failed = run.status === "completed" && run.conclusion !== "success";
  return {
    status: failed
      ? "execution_failed"
      : ["queued", "waiting", "pending", "requested"].includes(run.status)
        ? "queued"
        : "run_created",
    workflow,
    expectedSha: run.head_sha,
    runId: run.id,
    runAttempt: run.run_attempt,
    runStatus: run.status,
    conclusion: run.conclusion ?? null,
    reconciled,
    url: `https://github.com/${repository}/actions/runs/${run.id}`,
  };
}
function matchingRuns(value, sha, reopen) {
  if (!Array.isArray(value?.workflow_runs) || value.workflow_runs.length >= 100)
    throw new Error("Run list is incomplete");
  return value.workflow_runs.filter(
    (run) =>
      Number.isSafeInteger(run.id) &&
      run.id > 0 &&
      run.head_sha === sha &&
      run.head_branch === "main" &&
      run.event === "workflow_dispatch" &&
      run.path === `.github/workflows/${workflow}` &&
      run.display_title === `code ${sha} reopen=${reopen}`,
  );
}
export async function dispatchRelease({
  expectedSha,
  reopenAfterVerification = false,
  api = cliApi,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  readAttempts = 4,
} = {}) {
  if (
    !shaPattern.test(expectedSha ?? "") ||
    typeof reopenAfterVerification !== "boolean"
  )
    throw new Error(
      "Exact expected SHA and boolean maintenance option are required",
    );
  if (!Number.isInteger(readAttempts) || readAttempts < 1 || readAttempts > 10)
    throw new Error("Invalid bounded run lookup count");
  const authentication = await api("user");
  if (authentication.error)
    return {
      status: authentication.error,
      stage: "authentication",
      workflow,
      expectedSha,
    };
  if (
    !Number.isSafeInteger(authentication.value?.id) ||
    !authentication.value?.login
  )
    return {
      status: "authentication_invalid",
      stage: "authentication",
      workflow,
      expectedSha,
    };
  const source = await api("git/ref/heads/main");
  if (source.error)
    return {
      status: source.error,
      stage: "authentication_and_source",
      workflow,
      expectedSha,
    };
  if (source.value?.object?.sha !== expectedSha)
    return { status: "source_changed", workflow, expectedSha };
  const metadata = await api(`actions/workflows/${workflow}`);
  if (metadata.error)
    return {
      status: metadata.error,
      stage: "channel_check",
      workflow,
      expectedSha,
    };
  if (
    metadata.value?.path !== `.github/workflows/${workflow}` ||
    metadata.value.state !== "active"
  )
    return {
      status: "channel_unsupported",
      stage: "channel_check",
      workflow,
      expectedSha,
    };
  const route = `actions/workflows/${workflow}/runs?event=workflow_dispatch&head_sha=${expectedSha}&per_page=100`;
  const before = await api(route);
  if (before.error)
    return {
      status: before.error,
      stage: "existing_run_lookup",
      workflow,
      expectedSha,
    };
  let existing;
  try {
    existing = matchingRuns(before.value, expectedSha, reopenAfterVerification);
  } catch {
    return {
      status: "request_uncertain",
      stage: "existing_run_lookup",
      workflow,
      expectedSha,
    };
  }
  // A repeat invocation reconciles the latest exact operation, including failure.
  // Retrying an interrupted release uses an explicit Actions rerun/continuation.
  if (existing.length)
    return runResult(existing.sort((a, b) => b.id - a.id)[0], true);
  const priorIds = new Set(existing.map((run) => run.id));
  const posted = await api(`actions/workflows/${workflow}/dispatches`, {
    ref: "main",
    inputs: {
      expected_sha: expectedSha,
      release_kind: "code",
      reopen_after_verification: String(reopenAfterVerification),
    },
  });
  if (["authentication_invalid", "channel_unsupported"].includes(posted.error))
    return { status: posted.error, stage: "dispatch", workflow, expectedSha };
  // Both an accepted request and a lost response require authoritative readback.
  for (let attempt = 0; attempt < readAttempts; attempt++) {
    if (attempt) await wait(2000);
    const read = await api(route);
    if (read.error === "authentication_invalid")
      return {
        status: read.error,
        stage: "dispatch_readback",
        dispatchOutcome: "uncertain",
        workflow,
        expectedSha,
      };
    if (read.error) continue;
    let matches;
    try {
      matches = matchingRuns(
        read.value,
        expectedSha,
        reopenAfterVerification,
      ).filter((run) => !priorIds.has(run.id));
    } catch {
      continue;
    }
    if (matches.length === 1)
      return runResult(matches[0], Boolean(posted.error));
    if (matches.length > 1)
      return {
        status: "request_uncertain",
        stage: "ambiguous_dispatch_readback",
        workflow,
        expectedSha,
      };
  }
  return {
    status: "request_uncertain",
    stage: "dispatch_readback",
    dispatchOutcome: posted.error
      ? "uncertain"
      : "accepted_without_run_readback",
    workflow,
    expectedSha,
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    if (
      process.argv.length < 3 ||
      process.argv.length > 4 ||
      (process.argv[3] && process.argv[3] !== "--reopen-after-verification")
    )
      throw new Error(
        "Usage: node scripts/release-dispatch.mjs EXACT_MAIN_SHA [--reopen-after-verification]",
      );
    const result = await dispatchRelease({
      expectedSha: process.argv[2],
      reopenAfterVerification: Boolean(process.argv[3]),
    });
    console.log(JSON.stringify(result));
    if (!["run_created", "queued"].includes(result.status))
      process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
