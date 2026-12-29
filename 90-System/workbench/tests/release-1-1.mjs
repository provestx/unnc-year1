import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { patchConfig } from "../scripts/patch-production-config.mjs";
import { verifiedBuild } from "../scripts/release-ci-status.mjs";
import {
  requireDispatch,
  cloudflare,
  ReleaseOperationError,
} from "../scripts/release-backup.mjs";
import {
  smokeRelease,
  readOnlyReleaseSmoke,
  smokeAccount,
  prepareSmokeSource,
  smokeSourcePdf,
} from "../scripts/release-smoke.mjs";
import {
  uploadRetained,
  readUploadedCandidate,
  readActiveVersion,
  releaseVariables,
} from "../scripts/release-retained-upload.mjs";
import {
  publishRelease,
  priorValidationLiveBase,
  rememberEmergencyVersion,
  verifyTestedBuild,
  EMERGENCY_KEY,
} from "../scripts/release-1-1.mjs";
import { emergencyRollback } from "../scripts/release-emergency-rollback.mjs";
import { setReleaseMaintenance } from "../scripts/release-maintenance-setting.mjs";

const sha = "1".repeat(40);
const smokeId = "77777777-7777-4777-8777-777777777777";
test("public smoke only performs unauthenticated GETs and checks closed/reopened boundaries", async () => {
  for (const maintenance of [true, false]) {
    const calls = [];
    const result = await readOnlyReleaseSmoke({
      expectedCommit: sha,
      maintenance,
      request: async (url, init) => {
        calls.push(new URL(url).pathname);
        assert.equal(init.method, "GET");
        assert.equal(init.redirect, "manual");
        assert.equal(init.body, undefined);
        assert.equal(init.headers.Cookie, undefined);
        const route = new URL(url).pathname;
        if (route === "/api/public/app-version")
          return Response.json({ commit: sha });
        if (route === "/api/public/maintenance")
          return Response.json({ enabled: maintenance });
        if (route === "/auth/me")
          return Response.json({ error: "login required" }, { status: 401 });
        return maintenance
          ? new Response("maintenance", {
              status: 503,
              headers: { "X-Workbench-Maintenance": "1" },
            })
          : new Response(null, {
              status: 303,
              headers: { Location: "/auth/login?returnTo=%2F" },
            });
      },
    });
    assert.deepEqual(calls, [
      "/api/public/app-version",
      "/api/public/maintenance",
      "/auth/me",
      "/",
    ]);
    assert.equal(result.academicFlows, "not-run");
    assert.equal(result.account, "not-authenticated");
    assert.equal(result.ai, "not-run");
  }
});
test("public smoke refuses wrong versions, maintenance, anonymous access and external redirects", async () => {
  for (const target of ["version", "maintenance", "identity", "home"])
    await assert.rejects(
      readOnlyReleaseSmoke({
        expectedCommit: sha,
        maintenance: false,
        request: async (url) => {
          const route = new URL(url).pathname;
          if (route === "/api/public/app-version")
            return Response.json({
              commit: target === "version" ? "2".repeat(40) : sha,
            });
          if (route === "/api/public/maintenance")
            return Response.json({ enabled: target === "maintenance" });
          if (route === "/auth/me")
            return Response.json(
              {},
              { status: target === "identity" ? 200 : 401 },
            );
          return new Response(null, {
            status: 303,
            headers: {
              Location:
                target === "home"
                  ? "https://other.invalid/auth/login"
                  : "/auth/login",
            },
          });
        },
      }),
      undefined,
      target,
    );
});
// Unit tests for decision branches complement the separately recorded real
// diagnostic run; these do not claim production validation or real smoke.
function github({
  conclusion = "success",
  job = "success",
  expired = false,
  current = sha,
} = {}) {
  return async (url) =>
    Response.json(
      url.endsWith("git/ref/heads/codex/1.1-integration")
        ? { object: { sha: current } }
        : url.includes("/git/commits/")
          ? { sha, tree: { sha: "3".repeat(40) } }
          : url.includes("/workflows/")
            ? {
                workflow_runs: [
                  {
                    id: 1,
                    head_sha: sha,
                    head_branch: "codex/1.1-integration",
                    path: ".github/workflows/release-targeted-validation.yml",
                    event: "push",
                    status: "completed",
                    conclusion,
                  },
                ],
              }
            : url.includes("/jobs?")
              ? {
                  jobs: ["targeted_validation"].map((name) => ({
                    name,
                    conclusion: job,
                  })),
                }
              : {
                  artifacts: [
                    { id: 2, name: `workbench-build-${sha}`, expired },
                  ],
                },
    );
}
test("release reuses the successful exact integration source build", async () => {
  assert.deepEqual(
    await verifiedBuild({
      sha,
      branch: "codex/1.1-integration",
      repository: "provestx/unnc-year1",
      request: github(),
    }),
    {
      sha,
      mainSha: null,
      tree: "3".repeat(40),
      runId: 1,
      artifactId: 2,
      validationScope: "targeted-linux",
      fullRegression: false,
    },
  );
});
test("failed, skipped, stale and missing CI evidence cannot publish", async () => {
  for (const options of [
    { conclusion: "failure" },
    { job: "skipped" },
    { expired: true },
    { current: "2".repeat(40) },
  ])
    await assert.rejects(
      verifiedBuild({
        sha,
        branch: "codex/1.1-integration",
        repository: "provestx/unnc-year1",
        request: github(options),
      }),
    );
});
test("production helper requires user dispatch on main", () => {
  assert.throws(() => requireDispatch({}));
  assert.throws(() =>
    requireDispatch({
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "push",
      GITHUB_REF: "refs/heads/main",
    }),
  );
  assert.throws(() =>
    requireDispatch({
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/feature",
    }),
  );
  requireDispatch({
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
  });
});
test("smoke cannot authenticate an admin or another account", async () => {
  let sent = false;
  await assert.rejects(
    smokeRelease({
      credentials: { id: "another", username: "admin" },
      request: async () => {
        sent = true;
      },
    }),
  );
  assert.equal(sent, false);
  assert.notEqual(smokeAccount.username, "admin");
});

function publication(
  t,
  {
    previous11 = false,
    lostResponse = false,
    smokeFailure = false,
    unexpected = false,
    prepareFailure = false,
    uploadFailure = false,
    cleanupFailure = false,
  } = {},
) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-release-test-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const previous = {
    id: "previous",
    version: {
      annotations: {
        "workers/message": previous11
          ? `UNNC Study 1.1 ${"2".repeat(40)}`
          : `Approved code-only 1.0 ${"3".repeat(40)}`,
      },
    },
  };
  let current = previous;
  const maintenance = [],
    selections = [],
    phases = [],
    smokeModes = [];
  return {
    maintenance,
    selections,
    phases,
    smokeModes,
    options: {
      sha,
      backupDirectory: directory,
      query: async () => ({}),
      assertLease: async () => {},
      readActive: async () => current,
      recordEmergency: async () => {
        phases.push("recovery");
      },
      maintenance: async (_query, enabled) => {
        maintenance.push(enabled);
        phases.push(enabled ? "closed" : "open");
      },
      bindOwner: async () => {
        phases.push("owner");
      },
      prepareSmoke: async () => {
        if (prepareFailure) throw new Error("Preparation response lost");
        return { ...smokeAccount, id: smokeId, password: "ephemeral-only" };
      },
      cleanupSmoke: async () => {
        phases.push("cleanup");
        if (cleanupFailure) throw new Error("Lease lost");
        return { status: "retired-audit-links-preserved" };
      },
      upload: async () => {
        phases.push("upload");
        if (uploadFailure) throw new Error("Upload response lost");
        return "candidate";
      },
      assertMain: async () => {
        phases.push("main-rechecked");
      },
      select: async (id) => {
        selections.push(id);
        current =
          id === previous.id ? previous : { id, version: { annotations: {} } };
        if (id === "candidate" && lostResponse)
          throw new Error("network response lost");
      },
      readPublic: async () => {},
      smoke: async (input) => {
        smokeModes.push(input.ai);
        assert.equal(maintenance.at(-1), true);
        if (unexpected) current = { id: "another-operator", version: {} };
        if (smokeFailure) throw new Error("smoke failed");
        return { ai: "disabled" };
      },
    },
  };
}
test("reused targeted validation stops before mutations if live baseline moved", async (t) => {
  const run = publication(t);
  await assert.rejects(
    publishRelease({
      ...run.options,
      requiredLiveBase: "a".repeat(40),
      readPublic: async () => ({ commit: "b".repeat(40) }),
    }),
    /Live baseline changed/,
  );
  assert.deepEqual(run.phases, []);
  assert.deepEqual(run.maintenance, []);
  assert.deepEqual(run.selections, []);
});
test("reused coverage requires its recorded baseline unless full regression ran", () => {
  const base = "a".repeat(40);
  assert.equal(
    priorValidationLiveBase({ fullRegression: false, selection: { base } }),
    base,
  );
  assert.equal(priorValidationLiveBase({ fullRegression: true }), undefined);
  assert.throws(
    () => priorValidationLiveBase({ fullRegression: false, selection: {} }),
    /verified live baseline/,
  );
});
test("release keeps maintenance enabled throughout ordinary smoke and owner acceptance", async (t) => {
  const run = publication(t);
  assert.equal(
    (await publishRelease(run.options)).status,
    "published-awaiting-owner-acceptance",
  );
  assert.deepEqual(run.maintenance, [true, true]);
  assert.deepEqual(run.phases, [
    "recovery",
    "closed",
    "owner",
    "upload",
    "main-rechecked",
    "closed",
    "cleanup",
  ]);
  assert.deepEqual(run.selections, ["candidate"]);
  assert.deepEqual(run.smokeModes, [true]);
});
test("subsequent 1.1 release keeps optional real AI grading off by default", async (t) => {
  const run = publication(t, { previous11: true });
  await publishRelease(run.options);
  assert.deepEqual(run.smokeModes, [false]);
});
test("current read-only release never creates, binds or cleans accounts; reopening is explicit and verified", async (t) => {
  for (const reopen of [false, true]) {
    const run = publication(t),
      checks = [];
    const forbidden = async () => {
      throw Error("Account mutations must not run");
    };
    const result = await publishRelease({
      ...run.options,
      readOnly: true,
      reopen,
      query: forbidden,
      bindOwner: forbidden,
      prepareSmoke: forbidden,
      cleanupSmoke: forbidden,
      smoke: forbidden,
      readOnlySmoke: async ({ expectedCommit, maintenance }) => {
        assert.equal(expectedCommit, sha);
        assert.equal(run.maintenance.at(-1), maintenance);
        checks.push(maintenance);
        return { status: "passed", scope: "public-read-only", ai: "not-run" };
      },
    });
    assert.deepEqual(checks, reopen ? [true, false] : [true]);
    assert.deepEqual(
      run.maintenance,
      reopen ? [true, true, false] : [true, true],
    );
    assert.equal(result.maintenance, reopen ? "disabled" : "enabled");
    assert.equal(result.status, "published-read-only-verified");
    assert.equal(result.cleanup, "not-created");
    assert.equal(result.smoke.ai, "not-run");
  }
});
test("read-only smoke or reopened access failure keeps/reinstates maintenance without touching accounts", async (t) => {
  for (const failWhen of [true, false]) {
    const run = publication(t);
    await assert.rejects(
      publishRelease({
        ...run.options,
        readOnly: true,
        reopen: true,
        readOnlySmoke: async ({ maintenance }) => {
          if (maintenance === failWhen)
            throw Error("Expected public check failure");
          return { status: "passed", ai: "not-run" };
        },
      }),
    );
    assert.equal(run.maintenance.at(-1), true);
    assert.equal(run.phases.includes("owner"), false);
    assert.equal(run.phases.includes("cleanup"), false);
    assert.deepEqual(run.selections, ["candidate"]);
    if (failWhen) assert.equal(run.maintenance.includes(false), false);
  }
});
test("main or traffic movement before reopening refuses to open the site", async (t) => {
  for (const moved of ["main", "traffic"]) {
    const run = publication(t);
    let assertions = 0;
    await assert.rejects(
      publishRelease({
        ...run.options,
        readOnly: true,
        reopen: true,
        readOnlySmoke: async () => ({ status: "passed", ai: "not-run" }),
        assertMain: async () => {
          if (++assertions === 2 && moved === "main") throw Error("main moved");
        },
        ...(moved === "traffic"
          ? {
              readActive: (() => {
                let n = 0;
                return async () =>
                  ++n > 2
                    ? { id: "other", version: {} }
                    : { id: n === 1 ? "previous" : "candidate", version: {} };
              })(),
            }
          : {}),
      }),
    );
    assert.equal(run.maintenance.includes(false), false);
    assert.equal(run.maintenance.at(-1), true);
  }
});
test("lost deploy response is resolved by actual traffic readback", async (t) => {
  const run = publication(t, { lostResponse: true });
  assert.equal(
    (await publishRelease(run.options)).status,
    "published-awaiting-owner-acceptance",
  );
  assert.deepEqual(run.selections, ["candidate"]);
});
test("first 1.1 smoke failure stays closed and never automatically selects 1.0", async (t) => {
  const run = publication(t, { smokeFailure: true });
  await assert.rejects(
    publishRelease(run.options),
    /ordinary-account-smoke.*maintenance enabled.*disabled-for-this-release/,
  );
  assert.deepEqual(run.maintenance, [true, true]);
  assert.deepEqual(run.selections, ["candidate"]);
});
test("this launch never automatically selects a prior 1.1 after smoke failure", async (t) => {
  const run = publication(t, { previous11: true, smokeFailure: true });
  await assert.rejects(publishRelease(run.options), (error) => {
    assert.equal(error.release.rollback, "disabled-for-this-release");
    assert.equal(error.release.live, "candidate-1.1-verified");
    return true;
  });
  assert.deepEqual(run.selections, ["candidate"]);
  assert.ok(run.maintenance.every(Boolean));
});
test("release failure does not overwrite an unexpected operator-selected version", async (t) => {
  const run = publication(t, {
    previous11: true,
    smokeFailure: true,
    unexpected: true,
  });
  await assert.rejects(
    publishRelease(run.options),
    /unexpected-version-no-override/,
  );
  assert.deepEqual(run.selections, ["candidate"]);
});
test("preparation or upload failure revokes the smoke exception and keeps maintenance enabled", async (t) => {
  for (const failure of ["prepareFailure", "uploadFailure"]) {
    const run = publication(t, { [failure]: true });
    await assert.rejects(publishRelease(run.options), (error) => {
      assert.equal(error.release.live, "previous-1.0");
      assert.equal(error.release.cleanup, "retired-audit-links-preserved");
      return true;
    });
    assert.ok(run.maintenance.every(Boolean));
    assert.equal(run.phases.at(-1), "cleanup");
    assert.deepEqual(run.selections, []);
  }
});
test("failed cleanup cannot be reported as a successful publish or deleted account", async (t) => {
  const run = publication(t, { cleanupFailure: true });
  await assert.rejects(publishRelease(run.options), (error) => {
    assert.equal(error.release.cleanup, "unconfirmed");
    assert.equal(error.release.phase, "smoke-account-cleanup");
    return true;
  });
  assert.ok(run.maintenance.every(Boolean));
});
test("maintenance toggle preserves owner-provided message and recovery estimate", async () => {
  let payload = JSON.stringify({
    enabled: false,
    message: "预计本次升级后恢复",
    estimatedRestoreAt: "今晚 23:00",
    retryAfter: 120,
  });
  const query = async (sql, params) => {
    if (sql.startsWith("INSERT")) payload = params[1];
    return { results: [{ payload }] };
  };
  const closed = await setReleaseMaintenance(query, true);
  assert.deepEqual(closed, {
    enabled: true,
    message: "预计本次升级后恢复",
    estimatedRestoreAt: "今晚 23:00",
    retryAfter: 120,
  });
});
test("one-time 1.0 recovery metadata is read back and never overwritten", async () => {
  let payload,
    reads = 0,
    writes = 0;
  const query = async (sql, params) => {
    assert.equal(params[0], EMERGENCY_KEY);
    if (sql.startsWith("INSERT")) {
      writes++;
      payload = params[1];
    }
    return { results: payload ? [{ payload }] : [] };
  };
  const options = {
    query,
    active: {
      id: "old",
      version: {
        annotations: { "workers/message": `Approved code-only 1.0 ${sha}` },
      },
    },
    readPublic: async () => {
      reads++;
      return { version: "1.0", commit: sha };
    },
  };
  await rememberEmergencyVersion(options);
  await rememberEmergencyVersion(options);
  assert.equal(writes, 1);
  assert.equal(reads, 1);
  assert.equal(JSON.parse(payload).commit, sha);
});
test("tested artifact verification rejects a different SHA, altered file or extra build file", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-ci-build-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "dist/server"), { recursive: true });
  fs.mkdirSync(path.join(root, "dist/client"), { recursive: true });
  fs.writeFileSync(path.join(root, "package-lock.json"), "lock");
  fs.writeFileSync(path.join(root, "dist/server/index.js"), "worker");
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  const evidence = path.join(root, "build.json");
  fs.writeFileSync(
    evidence,
    JSON.stringify({
      actualCheckout: sha,
      githubSha: sha,
      gitTree: "5".repeat(40),
      packageLockSha256: hash("lock"),
      buildHashes: { "dist/server/index.js": hash("worker") },
    }),
  );
  assert.equal(verifyTestedBuild({ sha, evidence, root }).files, 1);
  assert.equal(
    verifyTestedBuild({ sha, tree: "5".repeat(40), evidence, root }).files,
    1,
  );
  assert.throws(() =>
    verifyTestedBuild({ sha, tree: "6".repeat(40), evidence, root }),
  );
  assert.throws(() =>
    verifyTestedBuild({ sha: "4".repeat(40), evidence, root }),
  );
  fs.writeFileSync(path.join(root, "dist/server/index.js"), "altered");
  assert.throws(() => verifyTestedBuild({ sha, evidence, root }));
  fs.writeFileSync(path.join(root, "dist/server/index.js"), "worker");
  fs.writeFileSync(path.join(root, "dist/client/extra.js"), "extra");
  assert.throws(() => verifyTestedBuild({ sha, evidence, root }));
});
test("first smoke source uses real PDF upload and recognition, confirms no tasks, and reads real initial questions", async () => {
  const seen = [];
  const json = async (route, input) => {
    seen.push(route.split("?")[0]);
    if (route.endsWith("/courses"))
      return input
        ? {
            course: {
              courseId: "course",
              academicYear: "2026-2027",
              term: "other",
            },
          }
        : { courses: [] };
    if (route.includes("/status?"))
      return {
        state: "awaiting_confirmation",
        intakeId: "intake",
        revision: "recognized",
        receipt: { accountId: smokeId },
        draft: {
          revision: "draft",
          value: {
            classification: {
              title: "Opportunity cost",
              courseId: null,
              academicYear: null,
              term: null,
            },
          },
        },
      };
    if (route.endsWith("/confirm")) {
      assert.deepEqual(input.tasks, []);
      assert.equal(input.classification.courseId, "course");
      assert.equal(input.classification.academicYear, "2026-2027");
      assert.equal(input.classification.term, "other");
      return { saved: true, materialVersionId: "material" };
    }
    if (route.includes("/initial-questions?"))
      return { questions: [{ questionId: "question" }] };
    throw new Error("Unexpected route");
  };
  const set = await prepareSmokeSource({
    json,
    accountId: smokeId,
    wait: async () => {},
    call: async (route, form) => {
      assert.equal(route, "/api/local/v2/intake/upload");
      assert.ok(form instanceof FormData);
      const pdf = await form.get("file").text();
      assert.match(pdf, /Opportunity cost is the value/);
      assert.match(pdf, /^%PDF-1.4/);
      return Response.json({ state: "staged", intakeId: "intake" });
    },
  });
  assert.equal(set.questions[0].questionId, "question");
  assert.ok(
    !seen.includes("/api/local/v2/intake/draft") &&
      seen.indexOf("/api/local/v2/intake/status") <
        seen.indexOf("/api/local/v2/intake/confirm"),
  );
});
test("ordinary publish uses the quick deployment without historical release selection", () => {
  const workflow = fs.readFileSync(
    new URL("../../../.github/workflows/publish-site.yml", import.meta.url),
    "utf8",
  );
  const publishJob = workflow.slice(
    workflow.indexOf("\n  publish:\n"),
    workflow.indexOf("\n  large-health:\n"),
  );
  assert.ok(publishJob.includes("inputs.release_kind == 'code'"));
  assert.match(publishJob, /npm run deploy:quick/);
  assert.doesNotMatch(
    publishJob,
    /download-artifact|release-validation\.mjs validate|personal-release-workflow/,
  );
});
test("emergency one-click recovery uses the saved point even when deploy response is lost", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-emergency-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const id = "12345678-1234-1234-1234-123456789abc";
  let maintenancePayload = "{}",
    selected;
  const query = async (sql, params) => {
    if (params[0] === EMERGENCY_KEY)
      return {
        results: [
          {
            payload: JSON.stringify({
              version: "1.0",
              versionId: id,
              commit: sha,
            }),
          },
        ],
      };
    if (sql.startsWith("INSERT")) maintenancePayload = params[1];
    return { results: [{ payload: maintenancePayload }] };
  };
  const result = await emergencyRollback({
    directory,
    query,
    assertLease: async () => {},
    read: async () => ({
      annotations: { "workers/message": `Approved code-only 1.0 ${sha}` },
    }),
    select: async (value) => {
      selected = value;
      throw new Error("lost response");
    },
    active: async () => ({ id: selected }),
    readPublic: async ({ expectedCommit }) => {
      assert.equal(expectedCommit, sha);
    },
  });
  assert.equal(result.status, "emergency-1.0-restored");
  assert.equal(JSON.parse(maintenancePayload).enabled, false);
});

function retainedUploadFixture(t) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-retained-upload-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.mkdirSync(path.join(directory, "server"));
  fs.mkdirSync(path.join(directory, "client/_next/static"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(directory, "server/index.js"),
    "export default {fetch(){return new Response('release')}};",
  );
  for (const [name, value] of Object.entries({
    "_next/static/app.js": "export default 1",
    "favicon.svg": "<svg/>",
    "pdf.worker.min.mjs": "export default 1",
    "pdfjs-LICENSE.txt": "license",
  }))
    fs.writeFileSync(path.join(directory, "client", name), value);
  const configPath = path.join(directory, "server/wrangler.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      name: "unncstudy-workbench",
      main: "index.js",
      no_bundle: true,
      find_additional_modules: true,
      compatibility_date: "2026-05-15",
      assets: {
        directory: "../client",
        binding: "ASSETS",
        run_worker_first: true,
      },
      d1_databases: [
        {
          binding: "DB",
          database_name: "synthetic",
          database_id: "invalid-local-fixture",
        },
      ],
      vars: { LOCAL_FIXTURE: "must-not-upload" },
    }),
  );
  const names = [
    "ACCOUNTS_ENABLED",
    "ASSETS",
    "DB",
    "GRADER_API_KEY",
    "GRADER_MODEL",
    "IMPORT_ROUTINE_TOKEN",
    "LOGIN_PASSWORD_HASH",
    "MATERIAL_CLEAN",
    "MATERIAL_ORIGINALS",
    "PREVIEW_PASSWORD_HASH",
    "REGISTRATION_PASSWORD_HASH",
    "ROUTINE_FIRE",
    "SESSION_SECRET",
    "STAGE2_ACCESS_ENABLED",
    "STAGE2_MAINTENANCE_ENABLED",
  ];
  const active = {
    id: "active",
    version: {
      resources: {
        bindings: names.map((name) =>
          name === "DB"
            ? {
                name,
                type: "d1",
                id: "SYNTHETIC_DB",
                database_id: "SYNTHETIC_DB",
              }
            : name.startsWith("MATERIAL_")
              ? { name, type: "r2_bucket", bucket_name: "SYNTHETIC_" + name }
              : { name, type: name === "ASSETS" ? "assets" : "secret_text" },
        ),
        script_runtime: { assets: {} },
      },
    },
  };
  return { active, configPath, names };
}
const candidateId = "11111111-2222-4333-8444-555555555555";
const missingCandidate = () =>
  Object.assign(new ReleaseOperationError("not readable"), {
    httpStatus: 404,
    serviceCodes: [100146],
  });
test("real Wrangler serialization retains assets and inherits every existing binding without four-addition logic", async (t) => {
  const { active, configPath, names } = retainedUploadFixture(t);
  patchConfig({ configPath });
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.equal(config.routes.length, 3);
  assert.deepEqual(config.routes[2], {
    pattern: "an.unncstudy.online/*",
    zone_name: "unncstudy.online",
  });
  assert.deepEqual(config.triggers, { crons: [] });
  const currentEmail = [
    {
      name: "EMAIL",
      type: "send_email",
      allowed_sender_addresses: ["noreply@unncstudy.online"],
    },
    {
      name: "EMAIL_FROM",
      type: "plain_text",
      text: "noreply@unncstudy.online",
    },
    { name: "EMAIL_VERIFICATION_ENABLED", type: "plain_text", text: "true" },
  ];
  active.version.resources.bindings.push(...currentEmail);
  names.push(...currentEmail.map((r) => r.name));
  const calls = [],
    logs = [],
    waits = [];
  let reads = 0;
  const id = await uploadRetained({
    active,
    sha,
    configPath,
    wait: async (ms) => waits.push(ms),
    log: (record) => logs.push(record),
    read: async (_route, init) => {
      calls.push({ route: _route, method: init?.method ?? "GET" });
      if (!init) {
        if (++reads < 3) throw missingCandidate();
        return {
          resources: {
            bindings: [
              ...active.version.resources.bindings.map((row) =>
                Object.hasOwn(releaseVariables, row.name)
                  ? {
                      name: row.name,
                      type: "plain_text",
                      text: releaseVariables[row.name],
                    }
                  : row,
              ),
              { name: "MODEL_PROVIDER", type: "plain_text", text: "deepseek" },
            ],
            script_runtime: { assets: { run_worker_first: true } },
          },
        };
      }
      assert.equal(init.method, "POST");
      const form = await new Response(init.body, {
        headers: { "Content-Type": init.headers["Content-Type"] },
      }).formData();
      const metadata = JSON.parse(form.get("metadata"));
      assert.equal(metadata.keep_assets, true);
      assert.equal(metadata.assets.config.run_worker_first, true);
      assert.equal(Object.hasOwn(metadata, "routes"), false);
      assert.equal(Object.hasOwn(metadata, "triggers"), false);
      assert.deepEqual(metadata.bindings, [
        ...names
          .filter((name) => !Object.hasOwn(releaseVariables, name))
          .map((name) => ({ name, type: "inherit" })),
        ...Object.entries(releaseVariables).map(([name, text]) => ({
          name,
          type: "plain_text",
          text,
        })),
        { name: "MODEL_PROVIDER", type: "plain_text", text: "deepseek" },
      ]);
      assert.equal(JSON.stringify(metadata).includes("LOCAL_FIXTURE"), false);
      return { id: candidateId };
    },
  });
  assert.equal(id, candidateId);
  assert.deepEqual(
    calls.map((row) => row.method),
    ["POST", "GET", "GET", "GET"],
  );
  assert.equal(new Set(calls.slice(1).map((row) => row.route)).size, 1);
  assert.equal(calls[1].route.endsWith(`/versions/${candidateId}`), true);
  assert.deepEqual(waits, [1000, 2000]);
  assert.deepEqual(logs, [
    {
      event: "retained-version-uploaded",
      candidateVersionId: candidateId,
      sourceSha: sha,
    },
  ]);
  const observed = await readActiveVersion(async (route) =>
    route.endsWith("/deployments")
      ? {
          deployments: [
            { versions: [{ version_id: "active", percentage: 100 }] },
          ],
        }
      : active.version,
  );
  assert.equal(observed.id, "active");
});
test("real retained upload prepares a closed browser binding and verifies readback", async (t) => {
  const { active, configPath } = retainedUploadFixture(t);
  const browser = { name: "RANGE_BROWSER", type: "browser" };
  const versionMetadata = {
    name: "WORKER_VERSION_METADATA",
    type: "version_metadata",
  };
  const flag = {
    name: "LARGE_RANGE_UPLOADS_ENABLED",
    type: "plain_text",
    text: "false",
  };
  let posts = 0;
  const result = await uploadRetained({
    active,
    sha,
    configPath,
    prepareRangeBrowser: true,
    log: () => {},
    read: async (_route, init) => {
      if (init) {
        posts++;
        const form = await new Response(init.body, {
          headers: { "Content-Type": init.headers["Content-Type"] },
        }).formData();
        const metadata = JSON.parse(form.get("metadata"));
        assert.deepEqual(
          metadata.bindings.find((row) => row.name === browser.name),
          browser,
        );
        assert.deepEqual(
          metadata.bindings.find((row) => row.name === flag.name),
          flag,
        );
        assert.deepEqual(
          metadata.bindings.find((row) => row.name === versionMetadata.name),
          versionMetadata,
        );
        return { id: candidateId };
      }
      return {
        annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
        resources: {
          bindings: [
            ...active.version.resources.bindings.map((row) =>
              Object.hasOwn(releaseVariables, row.name)
                ? {
                    name: row.name,
                    type: "plain_text",
                    text: releaseVariables[row.name],
                  }
                : row,
            ),
            browser,
            flag,
            ...[
              "LARGE_UPLOADS_ENABLED",
              "LARGE_OFFICE_UPLOADS_ENABLED",
              "LARGE_IMAGE_UPLOADS_ENABLED",
            ].map((name) => ({ name, type: "plain_text", text: "false" })),
            versionMetadata,
          ],
          script_runtime: { assets: { run_worker_first: true } },
        },
      };
    },
  });
  assert.equal(result, candidateId);
  assert.equal(posts, 1);
});
test("Cloudflare errors expose only structured status and codes, never response bodies", async () => {
  await assert.rejects(
    cloudflare("/synthetic", {}, async () =>
      Response.json(
        {
          success: false,
          errors: [{ code: 100146, message: "private-secret" }],
          result: { binding: "private-value" },
        },
        { status: 404 },
      ),
    ),
    (error) => {
      assert.equal(error instanceof ReleaseOperationError, true);
      assert.equal(error.httpStatus, 404);
      assert.deepEqual(error.serviceCodes, [100146]);
      assert.equal(JSON.stringify(error).includes("private"), false);
      assert.equal(error.message.includes("private"), false);
      return true;
    },
  );
});
test("candidate visibility waits stop after five reads of the same ID", async () => {
  const routes = [],
    waits = [],
    error = missingCandidate();
  await assert.rejects(
    readUploadedCandidate(candidateId, {
      read: async (route) => {
        routes.push(route);
        throw error;
      },
      wait: async (ms) => waits.push(ms),
    }),
    (actual) => actual === error,
  );
  assert.equal(routes.length, 5);
  assert.equal(new Set(routes).size, 1);
  assert.deepEqual(waits, [1000, 2000, 4000, 8000]);
});
test("candidate reads never retry authentication, other errors, mixed codes or uncertain responses", async () => {
  for (const error of [
    Object.assign(missingCandidate(), { httpStatus: 401 }),
    Object.assign(missingCandidate(), { httpStatus: 403 }),
    Object.assign(missingCandidate(), { httpStatus: 500 }),
    Object.assign(missingCandidate(), { serviceCodes: [100147] }),
    Object.assign(missingCandidate(), { serviceCodes: [100146, 100147] }),
    Object.assign(new Error("404"), {
      httpStatus: 404,
      serviceCodes: [100146],
    }),
    new DOMException("timeout", "TimeoutError"),
  ]) {
    let reads = 0;
    await assert.rejects(
      readUploadedCandidate(candidateId, {
        read: async () => {
          reads++;
          throw error;
        },
        wait: async () => assert.fail("must not wait"),
      }),
      (actual) => actual === error,
    );
    assert.equal(reads, 1);
  }
});
test("candidate reads reject unsafe IDs before any request", async () => {
  for (const id of [
    undefined,
    "candidate",
    `${candidateId}/private`,
    `${candidateId}\nsecret`,
  ])
    await assert.rejects(
      readUploadedCandidate(id, {
        read: async () => assert.fail("must not read"),
      }),
      /no candidate ID/,
    );
});
test("uncertain upload responses never repeat POST or attempt readback", async (t) => {
  const { active, configPath } = retainedUploadFixture(t);
  let posts = 0;
  const error = new DOMException("uncertain", "TimeoutError");
  await assert.rejects(
    uploadRetained({
      active,
      sha,
      configPath,
      read: async (_route, init) => {
        assert.equal(init.method, "POST");
        posts++;
        throw error;
      },
      log: () => assert.fail("must not log"),
      wait: () => assert.fail("must not wait"),
    }),
    (actual) => actual === error,
  );
  assert.equal(posts, 1);
});
test("unsafe upload IDs never enter logs or readback", async (t) => {
  const { active, configPath } = retainedUploadFixture(t);
  let posts = 0;
  await assert.rejects(
    uploadRetained({
      active,
      sha,
      configPath,
      read: async (_route, init) => {
        assert.equal(init.method, "POST");
        posts++;
        return { id: "private-binding-value" };
      },
      log: () => assert.fail("must not log"),
    }),
    /no candidate ID/,
  );
  assert.equal(posts, 1);
});
test("a visible candidate still must pass the unchanged configuration guard", async (t) => {
  const { active, configPath } = retainedUploadFixture(t);
  const calls = [];
  await assert.rejects(
    uploadRetained({
      active,
      sha,
      configPath,
      log: () => {},
      read: async (_route, init) => {
        calls.push(init?.method ?? "GET");
        return init ? { id: candidateId } : active.version;
      },
    }),
    /configuration did not read back/,
  );
  assert.deepEqual(calls, ["POST", "GET"]);
});
test("the automatically uploaded smoke PDF is readable by the actual production text parser", async (t) => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-smoke-pdf-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const outfile = path.join(directory, "parser.mjs");
  await build({
    entryPoints: [
      new URL("../lib/intake/parsing.ts", import.meta.url).pathname,
    ],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["pdfjs-dist/legacy/build/pdf.mjs"],
  });
  const parser = await import(pathToFileURL(outfile));
  const pdfjs = await import(
    pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs"))
  );
  const read = await parser
    .createPdfDocumentParser({ loadPdfJs: async () => pdfjs })
    .parse(smokeSourcePdf(), "release-smoke.pdf");
  assert.equal(read.pages.length, 1);
  assert.ok(read.pages[0].text.length > 400);
  assert.match(
    read.pages[0].text,
    /Opportunity cost is the value of the next best alternative/,
  );
});

test("PR52 preserves the complete maintenance setting on success and failure without account cleanup", async (t) => {
  const before = process.env.RELEASE_UNVALIDATED_TIMEOUT_UI;
  process.env.RELEASE_UNVALIDATED_TIMEOUT_UI = "true";
  t.after(() =>
    before === undefined
      ? delete process.env.RELEASE_UNVALIDATED_TIMEOUT_UI
      : (process.env.RELEASE_UNVALIDATED_TIMEOUT_UI = before),
  );
  for (const enabled of [true, false])
    for (const outcome of [
      "success",
      "upload",
      "select",
      "changed",
      "invalid",
      "missing",
    ]) {
      const run = publication(t, { previous11: true });
      const original = JSON.stringify({
        enabled,
        message: "网站正在升级",
        estimatedRestoreAt: "今晚",
        retryAfter: 123,
        ownerExtra: "retain",
      });
      let payload =
        outcome === "invalid" ? "private invalid metadata" : original;
      run.options.query = async (sql, params) => {
        assert.match(sql, /^SELECT payload FROM task_sync_state/);
        assert.deepEqual(params, ["site:maintenance"]);
        return outcome === "missing" ? {} : { results: [{ payload }] };
      };
      for (const key of [
        "maintenance",
        "bindOwner",
        "prepareSmoke",
        "cleanupSmoke",
        "smoke",
      ])
        run.options[key] = async () =>
          assert.fail(
            "PR52 must not write maintenance or account state or run AI",
          );
      const upload = run.options.upload,
        select = run.options.select;
      run.options.upload = async (...args) => {
        if (outcome === "upload") throw Error("Upload response lost");
        return upload(...args);
      };
      run.options.select = async (...args) => {
        if (outcome === "select") throw Error("Selection response lost");
        await select(...args);
        if (outcome === "changed")
          payload = JSON.stringify({
            enabled: !enabled,
            message: "owner changed it",
          });
      };
      if (outcome === "success") {
        const result = await publishRelease(run.options);
        assert.equal(result.maintenance, enabled ? "enabled" : "disabled");
        assert.equal(result.maintenancePreserved, true);
        assert.equal(result.cleanup, "not-created");
        assert.equal(result.testsRun, false);
      } else
        await assert.rejects(publishRelease(run.options), (error) => {
          assert.equal(error.release.cleanup, "not-created");
          assert.equal(
            error.release.maintenancePreserved,
            !["changed", "invalid", "missing"].includes(outcome),
          );
          return true;
        });
      assert.equal(
        payload,
        outcome === "changed"
          ? JSON.stringify({ enabled: !enabled, message: "owner changed it" })
          : outcome === "invalid"
            ? "private invalid metadata"
            : original,
      );
    }
});

test("email opt-in serializes only the approved sender and synthetic test recipient", async (t) => {
  const { active, configPath } = retainedUploadFixture(t);
  const recipient = "person@synthetic.invalid";
  const email = {
    name: "EMAIL",
    type: "send_email",
    allowed_sender_addresses: ["noreply@unncstudy.online"],
    allowed_destination_addresses: [recipient],
  };
  const from = {
    name: "EMAIL_FROM",
    type: "plain_text",
    text: "noreply@unncstudy.online",
  };
  let posted = 0;
  const id = await uploadRetained({
    active,
    sha,
    configPath,
    addEmailBinding: true,
    emailRecipient: recipient,
    log: () => {},
    read: async (_route, init) => {
      if (init) {
        posted++;
        const form = await new Response(init.body, {
          headers: { "Content-Type": init.headers["Content-Type"] },
        }).formData();
        const metadata = JSON.parse(form.get("metadata"));
        assert.deepEqual(
          metadata.bindings.find((b) => b.name === "EMAIL"),
          email,
        );
        assert.deepEqual(
          metadata.bindings.find((b) => b.name === "EMAIL_FROM"),
          from,
        );
        return { id: candidateId };
      }
      return {
        resources: {
          bindings: [
            ...active.version.resources.bindings.map((row) =>
              Object.hasOwn(releaseVariables, row.name)
                ? {
                    name: row.name,
                    type: "plain_text",
                    text: releaseVariables[row.name],
                  }
                : row,
            ),
            email,
            from,
            { name: "MODEL_PROVIDER", type: "plain_text", text: "deepseek" },
          ],
          script_runtime: { assets: { run_worker_first: true } },
        },
      };
    },
  });
  assert.equal(id, candidateId);
  assert.equal(posted, 1);
});
