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
            run_attempt: 2,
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
        jobs: [
          {
            name: "targeted_validation",
            conclusion: "success",
            status: "completed",
            run_id: 100,
            run_attempt: 2,
            head_sha: main,
            started_at: "2026-10-26T10:00:00Z",
            completed_at: "2026-10-26T10:05:00Z",
          },
        ],
      };
    else if (route.includes("/artifacts?"))
      value = {
        artifacts: [
          {
            id: 200,
            name: `workbench-build-${main}`,
            expired: false,
            created_at: "2026-10-26T10:04:59Z",
            workflow_run: { id: 100, head_sha: main },
          },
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
    runAttempt: 2,
    artifactId: 200,
    artifactName: `workbench-build-${main}`,
    validationScope: "targeted-main",
    fullRegression: false,
  };
  assert.deepEqual(await verifiedMainBuild(options), expected);
  assert.deepEqual(
    await verifiedReleaseSource(options, {
      RELEASE_REUSE_PRIOR_VALIDATION: "true",
    }),
    expected,
  );
  await assert.rejects(
    verifiedReleaseSource(options, {
      RELEASE_REUSE_PRIOR_VALIDATION: "true",
      RELEASE_EXPECTED_PRIOR_RUN_ID: "101",
    }),
    /no successful/,
  );
  await assert.rejects(
    verifiedReleaseSource(options, {
      RELEASE_REUSE_PRIOR_VALIDATION: "true",
      RELEASE_VALIDATION_SCOPE: "email-6f-once",
    }),
    /ordinary release scope/,
  );
  assert.deepEqual(
    await verifiedBuild({ ...options, request: mainValidationFixture() }),
    expected,
  );
});
test("a separately validated merged main uses its own tree even when PR head differs", async () => {
  const mergedTree = "4".repeat(40);
  const request = mainValidationFixture((value, route) => {
    if (route === `git/commits/${main}`) value.tree.sha = mergedTree;
    return value;
  });
  const result = await verifiedMainBuild({ sha: main, repository, request });
  assert.equal(result.tree, mergedTree);
  assert.equal(result.sha, main);
  assert.equal(result.validationScope, "targeted-main");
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
      "job wrong validation attempt",
      (v) => {
        v.jobs[0].run_attempt = 1;
      },
    ],
    [
      "wrong artifact origin",
      (v) => {
        v.artifacts[0].workflow_run.id = 101;
      },
    ],
    [
      "artifact outside validation job",
      (v) => {
        v.artifacts[0].created_at = "2026-10-26T10:06:00Z";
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

test("retired fixed-PR exceptions cannot qualify new publications", async () => {
  for (const flag of [
    "RELEASE_UNVALIDATED_DRAFT409",
    "RELEASE_UNVALIDATED_TIMEOUT_UI",
  ])
    await assert.rejects(
      verifiedReleaseSource(
        {
          sha: main,
          repository,
          request: () => {
            throw Error("Must not query retired sources");
          },
        },
        { [flag]: "true" },
      ),
      /Retired unvalidated/,
    );
  assert.throws(
    () =>
      unvalidatedReleaseMode({
        RELEASE_UNVALIDATED_DRAFT409: "true",
        RELEASE_UNVALIDATED_TIMEOUT_UI: "true",
      }),
    /Invalid release source/,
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
    /Retired unvalidated/,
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
  const code = `const source=${JSON.stringify(source)},main=${JSON.stringify(main)},tree=${JSON.stringify(tree)},repository=${JSON.stringify(repository)},branch=${JSON.stringify(branch)};const fixture=${fixture.toString()};const request=fixture({treeMismatch:true,fixed:{number:160,branch:${JSON.stringify(ordinaryBranch)}}});let reads=0;globalThis.fetch=async(...args)=>{reads++;return request(...args)};process.argv=[process.execPath,${JSON.stringify(script)},'--merged-source-provenance'];await import(${JSON.stringify(new URL("../scripts/release-ci-status.mjs", import.meta.url).href)});console.log('LOCAL_SOURCE_READS '+reads);`;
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
