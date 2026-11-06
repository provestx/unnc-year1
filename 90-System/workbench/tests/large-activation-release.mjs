import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { closedWorkerSource } from "../scripts/large-closed-source.mjs";
import { runLargeActivation } from "../scripts/run-large-activation-release.mjs";
import { personalReleaseTargets as target } from "../scripts/personal-release-targets.mjs";
import {
  assertNoUnfinishedLargeRelease,
  largeReleaseCheckpointKey,
} from "../scripts/large-release-interlock.mjs";

const sha = "a".repeat(40),
  closed = "11111111-1111-4111-8111-111111111111",
  enabled = "22222222-2222-4222-8222-222222222222";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: sha,
  EXPECTED_RELEASE_SHA: sha,
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "1",
  GH_TOKEN: "synthetic",
};
function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
  );
  const version = {
    annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
    resources: {
      script_runtime: { assets: { hash: "synthetic", run_worker_first: true } },
      bindings: [
        ...[
          ["PDF", "Pdf"],
          ["OFFICE", "Office"],
          ["IMAGE", "Image"],
        ].map(([name, cls]) => ({
          name: `LARGE_${name}_CONTAINER`,
          type: "durable_object_namespace",
          class_name: `Large${cls}Container`,
          namespace_id: name,
        })),
        {
          name: "MATERIAL_ORIGINALS",
          type: "r2_bucket",
          bucket_name: "synthetic",
        },
        {
          name: "STAGE2_MAINTENANCE_ENABLED",
          type: "plain_text",
          text: "true",
        },
      ],
    },
  };
  const candidate = structuredClone(version);
  for (const name of [
    "LARGE_UPLOADS_ENABLED",
    "LARGE_OFFICE_UPLOADS_ENABLED",
    "LARGE_IMAGE_UPLOADS_ENABLED",
  ])
    candidate.resources.bindings.push({
      name,
      type: "plain_text",
      text: "true",
    });
  const checkpoint = {
    phase: "container-health-verified",
    sourceSha: sha,
    candidateVersionId: closed,
    images: {},
    applications: [{}, {}, {}],
  };
  db.prepare("INSERT INTO task_sync_state VALUES(?,?)").run(
    largeReleaseCheckpointKey,
    JSON.stringify(checkpoint),
  );
  const query = async (sql, params = []) => {
    const s = db.prepare(sql);
    return {
      results: /^SELECT/.test(sql) ? s.all(...params) : (s.run(...params), []),
    };
  };
  let selected = false,
    posts = 0;
  const args = {
    env,
    query,
    checkout: () => sha,
    verifySource: async () => {},
    lock: async (action, owner) => {
      if (action === "acquire") {
        db.prepare("INSERT INTO study_writer_lease VALUES('study',?,?)").run(
          owner,
          Date.now() + 60000,
        );
        return { held: true };
      }
      if (action === "release")
        db.prepare("DELETE FROM study_writer_lease").run();
      return { held: true };
    },
    readActive: async () => ({
      id: selected ? enabled : closed,
      version: structuredClone(selected ? candidate : version),
    }),
    dbFactory: async () => ({}),
    migration: async (_db, options) => {
      assert.equal(options.readOnly, true);
      return {
        state: "already-applied-readback-confirmed",
        migration: "0024",
        sourceRevision: sha,
      };
    },
    verifyApps: async () => {},
    health: async () => ({
      allPrivateContainersReady: true,
      uploadEnabled: false,
      fullUploadVerified: false,
    }),
    build: async () => ({
      deployable: false,
      activeVersionId: closed,
      bytes: new Uint8Array([1]),
      contentType: "multipart/form-data; boundary=synthetic",
    }),
    post: async () => {
      posts++;
      return { id: enabled };
    },
    readCandidate: async () => structuredClone(candidate),
    select: async () => {
      selected = true;
    },
    request: async () => ({ status: 200 }),
  };
  return {
    args,
    version,
    candidate,
    query,
    checkpoint: async () =>
      JSON.parse(
        (
          await query("SELECT payload FROM task_sync_state WHERE id=?", [
            largeReleaseCheckpointKey,
          ])
        ).results[0].payload,
      ),
    posts: () => posts,
  };
}
test("activates only after read-only preflight and records final state", async () => {
  const x = fixture();
  assert.deepEqual(await runLargeActivation(x.args), {
    sourceSha: sha,
    candidateVersionId: enabled,
    featureEnabled: true,
    fullUploadVerified: false,
  });
  assert.equal((await x.checkpoint()).phase, "activation-verified");
  await assertNoUnfinishedLargeRelease({ query: x.query });
  assert.equal(x.posts(), 1);
});
test("activation binds a recovered old worker to the exact current release", async () => {
  const x = fixture(),
    old = "b".repeat(40);
  const prior = {
    phase: "container-create-starting",
    requestSha256: "d".repeat(64),
    sourceSha: old,
    candidateVersionId: closed,
    kind: "pdf",
    name: "unnc-study-large-pdf",
  };
  const checkpoint = await x.checkpoint();
  Object.assign(checkpoint, {
    sourceSha: old,
    rejectedContainerRecovery: {
      status: 400,
      originalRequestHashRecorded: true,
      requestEvidenceMethod: "recorded-hash",
      reconstructedRequestSha256: "d".repeat(64),
      recoverySourceSha: sha,
      recoveryRunId: "122",
      priorCheckpoint: prior,
    },
  });
  await x.query("UPDATE task_sync_state SET payload=? WHERE id=?", [
    JSON.stringify(checkpoint),
    largeReleaseCheckpointKey,
  ]);
  x.version.annotations["workers/message"] = `UNNC Study 1.1 ${old}`;
  x.args.closedSource = (record, current) =>
    closedWorkerSource(record, current, { run: () => "" });
  assert.equal((await runLargeActivation(x.args)).sourceSha, sha);
  assert.equal((await x.checkpoint()).activatedFromSourceSha, old);
});
test("uncertain upload is not retried and blocks ordinary deployment", async () => {
  const x = fixture();
  x.args.post = async () => {
    throw Error("lost response");
  };
  await assert.rejects(runLargeActivation(x.args));
  assert.equal((await x.checkpoint()).phase, "activation-upload-starting");
  await assert.rejects(assertNoUnfinishedLargeRelease({ query: x.query }));
  await assert.rejects(runLargeActivation(x.args));
});
test("changed maintenance or failed health prevents selection", async () => {
  const x = fixture();
  x.candidate.resources.bindings.find(
    (x) => x.name === "STAGE2_MAINTENANCE_ENABLED",
  ).text = "false";
  let selected = false;
  x.args.select = async () => {
    selected = true;
  };
  await assert.rejects(runLargeActivation(x.args), /candidate readback/);
  assert.equal(selected, false);
  assert.equal((await x.checkpoint()).phase, "activation-uploaded");
  const y = fixture();
  y.args.health = async () => ({ allPrivateContainersReady: false });
  await assert.rejects(runLargeActivation(y.args));
  assert.equal(y.posts(), 0);
});
test("uncertain selection retains durable intent", async () => {
  const x = fixture();
  x.args.select = async () => {
    throw Error("unknown");
  };
  await assert.rejects(runLargeActivation(x.args), /selection outcome/);
  assert.equal((await x.checkpoint()).phase, "activation-selection-starting");
  await assert.rejects(assertNoUnfinishedLargeRelease({ query: x.query }));
});
test("homepage failure keeps activation unresolved after selection", async () => {
  const x = fixture();
  x.args.request = async () => ({ status: 503 });
  await assert.rejects(runLargeActivation(x.args), /homepage unavailable/);
  assert.equal((await x.checkpoint()).phase, "activation-selection-starting");
  await assert.rejects(assertNoUnfinishedLargeRelease({ query: x.query }));
});

async function cutoverFixture() {
  const x = fixture();
  x.args.env = {
    ...env,
    SCAN_CUTOVER_ENABLED: "true",
    UNNC_LEASE_OWNER: "release:123",
    RELEASE_BACKUP_ARTIFACT_ID: "456",
    RELEASE_BACKUP_DIR: "synthetic",
  };
  x.candidate.resources.bindings.push({
    name: "WORKER_VERSION_METADATA",
    type: "version_metadata",
  });
  await x.query("INSERT INTO task_sync_state VALUES('site:maintenance',?)", [
    '{"enabled":true}',
  ]);
  x.args.stageZero = async (options) => {
    await options.assertBackup();
    await options.assertMaintenance();
    await options.verifyCandidate();
    await options.recordDispatch();
  };
  x.args.readStaged = async () => ({
    candidate: { id: enabled, version: x.candidate },
  });
  x.args.verifyBackup = async () => "b".repeat(64);
  x.args.recordEvidence = async () => ({
    candidateId: enabled,
    sourceSha: sha,
    backupSha256: "b".repeat(64),
    artifactId: "456",
    runId: "123",
    leaseOwner: "release:123",
  });
  x.args.confirmFence = async () => true;
  x.args.pause = async () => {};
  return x;
}

async function rangeCutoverFixture() {
  const x = await cutoverFixture();
  x.args.request = async () => ({
    status: 503,
    headers: new Headers({ "X-Workbench-Maintenance": "1" }),
  });
  x.args.env.RANGE_ACTIVATION_ENABLED = "true";
  x.args.verifyRangeEndToEnd = async () => ({
    sourceSha: sha,
    uploadBytes: 90_000_000,
    archived: true,
    retrieved: true,
    localBrowser: true,
    rangeConfiguration: true,
    syntheticModel: true,
  });
  x.args.verifyCandidateAcceptance = async ({
    sourceSha,
    candidateVersionId,
    activeVersionId,
    leaseOwner,
    runId,
  }) => ({
    sourceSha,
    candidateVersionId,
    activeVersionId,
    leaseOwner,
    runId,
    actualCandidateVerified: true,
    uploadBytes: 90_000_000,
    archived: true,
    retrieved: true,
  });
  x.version.resources.bindings = [
    {
      name: "DB",
      type: "d1",
      id: target.databaseId,
      database_id: target.databaseId,
    },
    {
      name: "MATERIAL_ORIGINALS",
      type: "r2_bucket",
      bucket_name: target.originals,
    },
    { name: "MATERIAL_CLEAN", type: "r2_bucket", bucket_name: target.clean },
    { name: "ASSETS", type: "assets" },
    { name: "RANGE_BROWSER", type: "browser" },
    { name: "LARGE_RANGE_UPLOADS_ENABLED", type: "plain_text", text: "false" },
    { name: "STAGE2_MAINTENANCE_ENABLED", type: "plain_text", text: "true" },
  ];
  x.candidate.resources.bindings = [
    ...structuredClone(
      x.version.resources.bindings.filter(
        (b) => b.name !== "LARGE_RANGE_UPLOADS_ENABLED",
      ),
    ),
    ...[
      "LARGE_UPLOADS_ENABLED",
      "LARGE_OFFICE_UPLOADS_ENABLED",
      "LARGE_IMAGE_UPLOADS_ENABLED",
      "LARGE_RANGE_UPLOADS_ENABLED",
    ].map((name) => ({ name, type: "plain_text", text: "true" })),
    { name: "WORKER_VERSION_METADATA", type: "version_metadata" },
  ];
  await x.query("UPDATE task_sync_state SET payload=? WHERE id=?", [
    JSON.stringify({
      phase: "range-ready",
      sourceSha: sha,
      candidateVersionId: closed,
    }),
    largeReleaseCheckpointKey,
  ]);
  x.args.verifyRangeAcceptance = async () => ({
    sourceSha: sha,
    activeVersionId: closed,
    pdf: true,
    office: true,
    image: true,
    remote: true,
  });
  x.args.verifyApps = async () =>
    assert.fail("range must not call container verification");
  x.args.health = async () =>
    assert.fail("range must not call container health");
  return x;
}

test("range cutover uses verified browser evidence, 0024 and fence without container calls", async () => {
  const x = await rangeCutoverFixture();
  const result = await runLargeActivation(x.args);
  assert.equal(result.featureEnabled, true);
  assert.equal(result.fullUploadVerified, false);
  assert.equal((await x.checkpoint()).phase, "activation-verified");
  assert.equal(x.posts(), 1);
});
test("explicit zero-part resume calls the existing-operation coordinator without uploading a Worker", async () => {
  const x = await rangeCutoverFixture();
  x.args.env.LIVE_BEFORE_ACCEPTANCE = "true";
  x.args.env.RESUME_ZERO_PART_RUN_ID = "42";
  await x.query("UPDATE task_sync_state SET payload=? WHERE id=?", [
    JSON.stringify({
      phase: "activation-live-unverified",
      sourceSha: sha,
      activationRunId: "42",
      activationVersionId: enabled,
      activationOwner: "old:42",
    }),
    largeReleaseCheckpointKey,
  ]);
  x.args.verifyRangeEndToEnd = async () =>
    assert.fail("no repeated synthetic probe");
  x.args.build = async () => assert.fail("no new Worker upload");
  x.args.resumeZeroPart = async (input) => {
    assert.equal(input.checkpoint.activationRunId, "42");
    assert.equal(input.runId, "123");
    return { featureEnabled: true, fullUploadVerified: true };
  };
  assert.equal((await runLargeActivation(x.args)).fullUploadVerified, true);
  assert.equal(x.posts(), 0);
});
test("explicit zero-part replacement enters only the reviewed replacement coordinator", async () => {
  const x = await rangeCutoverFixture();
  x.args.env.LIVE_BEFORE_ACCEPTANCE = "true";
  x.args.env.UPGRADE_ZERO_PART_RUN_ID = "42";
  x.args.env.UPGRADE_PUBLISHED_UPLOAD = "true";
  await x.query("UPDATE task_sync_state SET payload=? WHERE id=?", [
    JSON.stringify({
      phase: "activation-live-unverified",
      sourceSha: sha,
      activationRunId: "42",
      activationVersionId: enabled,
      activationOwner: "old:42",
      zeroPartResumeRunId: "43",
    }),
    largeReleaseCheckpointKey,
  ]);
  x.args.verifyRangeEndToEnd = async () =>
    assert.fail("no repeated synthetic probe");
  x.args.build = async () => assert.fail("coordinator owns the replacement");
  x.args.upgradeZeroPart = async (input) => {
    assert.equal(input.checkpoint.zeroPartResumeRunId, "43");
    assert.equal(input.runId, "123");
    assert.equal(input.reusePublished, true);
    assert.equal(typeof input.verifyBackup, "function");
    return { fullUploadVerified: true };
  };
  assert.equal((await runLargeActivation(x.args)).fullUploadVerified, true);
  assert.equal(x.posts(), 0);
});
test("live-first publishes unverified until the exact live receipt succeeds", async () => {
  const x = await rangeCutoverFixture();
  x.args.env.LIVE_BEFORE_ACCEPTANCE = "true";
  x.args.verifyCandidateAcceptance = async (ctx) => {
    assert.equal((await x.checkpoint()).phase, "activation-live-unverified");
    assert.equal(ctx.live, true);
    return {
      ...ctx,
      actualCandidateVerified: true,
      uploadBytes: 90_000_000,
      archived: true,
      retrieved: true,
    };
  };
  const result = await runLargeActivation(x.args);
  assert.equal(result.fullUploadVerified, true);
  assert.equal((await x.checkpoint()).phase, "activation-verified");
});
test("failed or mismatched live acceptance keeps ordinary publishing interlocked", async () => {
  for (const receipt of [null, { actualCandidateVerified: true }]) {
    const x = await rangeCutoverFixture();
    x.args.env.LIVE_BEFORE_ACCEPTANCE = "true";
    x.args.verifyCandidateAcceptance = async () => receipt;
    await assert.rejects(
      runLargeActivation(x.args),
      /Live acceptance unconfirmed/,
    );
    assert.equal((await x.checkpoint()).phase, "activation-live-unverified");
  }
});
test("live-first mode still requires the installed fence and exact range mode", async () => {
  const x = await rangeCutoverFixture();
  x.args.env.LIVE_BEFORE_ACCEPTANCE = "true";
  x.args.confirmFence = async () => false;
  await assert.rejects(
    runLargeActivation(x.args),
    /Owner fence installation not confirmed/,
  );
  assert.notEqual((await x.checkpoint()).phase, "activation-live-unverified");
  const invalid = await rangeCutoverFixture();
  invalid.args.env.LIVE_BEFORE_ACCEPTANCE = "true";
  invalid.args.env.RANGE_ACTIVATION_ENABLED = "false";
  await assert.rejects(
    runLargeActivation(invalid.args),
    /requires range activation/,
  );
});

test("range cutover rejects an unexpectedly open maintenance homepage", async () => {
  const x = await rangeCutoverFixture();
  x.args.request = async () => ({ status: 200, headers: new Headers() });
  await assert.rejects(
    runLargeActivation(x.args),
    /Activated homepage unavailable/,
  );
  assert.equal((await x.checkpoint()).phase, "activation-selection-starting");
});

test("range cutover stops before upload when remote acceptance is missing or wrong", async () => {
  for (const evidence of [
    undefined,
    {
      sourceSha: sha,
      activeVersionId: closed,
      pdf: true,
      office: true,
      image: true,
      remote: false,
    },
  ]) {
    const x = await rangeCutoverFixture();
    x.args.verifyRangeAcceptance =
      evidence === undefined ? null : async () => evidence;
    await assert.rejects(
      runLargeActivation(x.args),
      /Range activation evidence unavailable|Remote range acceptance unconfirmed/,
    );
    assert.equal(x.posts(), 0);
    assert.equal((await x.checkpoint()).phase, "range-ready");
  }
});

test("range cutover cannot use capability probe as end-to-end acceptance", async () => {
  const x = await rangeCutoverFixture();
  x.args.verifyRangeEndToEnd = null;
  await assert.rejects(
    runLargeActivation(x.args),
    /end-to-end acceptance unconfirmed/,
  );
  assert.equal(x.posts(), 0);
  assert.equal((await x.checkpoint()).phase, "range-ready");
});

test("range cutover leaves 0% staged when candidate acceptance is missing or mismatched", async () => {
  for (const acceptance of [
    async () => ({ actualCandidateVerified: true, candidateVersionId: closed }),
  ]) {
    const x = await rangeCutoverFixture();
    x.args.verifyCandidateAcceptance = acceptance;
    let selected = false;
    x.args.select = async () => {
      selected = true;
    };
    await assert.rejects(
      runLargeActivation(x.args),
      /candidate acceptance (unavailable|unconfirmed)/,
    );
    assert.equal(selected, false);
    assert.equal((await x.checkpoint()).phase, "cutover-fence-confirmed");
  }
});

test("missing credential-free candidate acceptance stops before production writes", async () => {
  const x = await rangeCutoverFixture();
  delete x.args.verifyCandidateAcceptance;
  await assert.rejects(
    runLargeActivation(x.args),
    /Credential-free staged candidate acceptance unavailable/,
  );
  assert.equal(x.posts(), 0);
  assert.equal((await x.checkpoint()).phase, "range-ready");
});

test("range cutover requires a matching closed checkpoint and parallel cutover", async () => {
  const withoutFence = await rangeCutoverFixture();
  withoutFence.args.env.SCAN_CUTOVER_ENABLED = "false";
  await assert.rejects(
    runLargeActivation(withoutFence.args),
    /requires the parallel cutover/,
  );
  assert.equal(withoutFence.posts(), 0);

  const wrongCheckpoint = await rangeCutoverFixture();
  await wrongCheckpoint.query(
    "UPDATE task_sync_state SET payload=? WHERE id=?",
    [
      JSON.stringify({
        phase: "range-ready",
        sourceSha: "b".repeat(40),
        candidateVersionId: closed,
      }),
      largeReleaseCheckpointKey,
    ],
  );
  await assert.rejects(
    runLargeActivation(wrongCheckpoint.args),
    /checkpoint unconfirmed/,
  );
  assert.equal(wrongCheckpoint.posts(), 0);
});

test("range cutover rejects changed retained resources before selection", async () => {
  const x = await rangeCutoverFixture();
  x.candidate.resources.bindings.find(
    (b) => b.name === "MATERIAL_ORIGINALS",
  ).bucket_name = "other";
  await assert.rejects(
    runLargeActivation(x.args),
    /Range activation retained bindings changed/,
  );
  assert.equal((await x.checkpoint()).phase, "activation-uploaded");
});

test("range cutover resumes verified zero-traffic candidate without re-uploading", async () => {
  const x = await rangeCutoverFixture();
  x.args.confirmFence = async () => false;
  await assert.rejects(
    runLargeActivation(x.args),
    /Owner fence installation not confirmed/,
  );
  assert.equal((await x.checkpoint()).phase, "cutover-zero-selected");
  x.args.env = {
    ...x.args.env,
    GITHUB_RUN_ID: "124",
    UNNC_LEASE_OWNER: "release:124",
    RELEASE_BACKUP_ARTIFACT_ID: "457",
  };
  x.args.readStaged = async () => ({
    active: await x.args.readActive(),
    candidate: { id: enabled, version: x.candidate },
  });
  x.args.recordEvidence = async () => ({
    candidateId: enabled,
    sourceSha: sha,
    backupSha256: "c".repeat(64),
    artifactId: "457",
    runId: "124",
    leaseOwner: "release:124",
  });
  x.args.stageZero = async () => assert.fail("must not restage");
  x.args.confirmFence = async () => true;
  await runLargeActivation(x.args);
  assert.equal(x.posts(), 1);
  const checkpoint = await x.checkpoint();
  assert.equal(checkpoint.phase, "activation-verified");
  assert.equal(checkpoint.cutoverResumeHistory[0].runId, "123");
});

test("range resume refuses missing remote acceptance and does not select", async () => {
  const x = await rangeCutoverFixture();
  x.args.confirmFence = async () => false;
  await assert.rejects(
    runLargeActivation(x.args),
    /Owner fence installation not confirmed/,
  );
  x.args.env = {
    ...x.args.env,
    GITHUB_RUN_ID: "124",
    UNNC_LEASE_OWNER: "release:124",
    RELEASE_BACKUP_ARTIFACT_ID: "457",
  };
  x.args.readStaged = async () => ({
    active: await x.args.readActive(),
    candidate: { id: enabled, version: x.candidate },
  });
  x.args.verifyRangeAcceptance = null;
  x.args.select = async () => assert.fail("must not select");
  await assert.rejects(runLargeActivation(x.args), /evidence unavailable/);
  assert.equal(x.posts(), 1);
  assert.equal((await x.checkpoint()).phase, "cutover-zero-selected");
});
test("cutover activates only after staged version, backup and owner fence confirmation", async () => {
  const x = await cutoverFixture(),
    calls = [];
  const oldStage = x.args.stageZero,
    oldSelect = x.args.select;
  x.args.stageZero = async (options) => {
    calls.push("stage");
    return oldStage(options);
  };
  x.args.confirmFence = async () => {
    calls.push("fence");
    return true;
  };
  x.args.select = async (...args) => {
    calls.push("select");
    return oldSelect(...args);
  };
  const result = await runLargeActivation(x.args);
  assert.equal(result.candidateVersionId, enabled);
  assert.ok(calls.indexOf("stage") < calls.indexOf("fence"));
  assert.ok(calls.lastIndexOf("fence") < calls.indexOf("select"));
});
test("cutover never selects when backup, version or owner fence cannot be confirmed", async () => {
  for (const failure of ["backup", "version", "fence"]) {
    const x = await cutoverFixture();
    let selected = false;
    x.args.select = async () => {
      selected = true;
    };
    if (failure === "backup")
      x.args.verifyBackup = async () => {
        throw Error("missing backup");
      };
    if (failure === "version")
      x.args.readStaged = async () => {
        throw Error("staged version changed");
      };
    if (failure === "fence") x.args.confirmFence = async () => false;
    await assert.rejects(runLargeActivation(x.args));
    assert.equal(selected, false, failure);
  }
});

test("fence changing immediately before selection prevents cutover", async () => {
  const x = await cutoverFixture();
  let checks = 0,
    selected = false;
  x.args.confirmFence = async () => ++checks < 3;
  x.args.select = async () => {
    selected = true;
  };
  await assert.rejects(runLargeActivation(x.args), /Fence changed/);
  assert.equal(selected, false);
  assert.equal((await x.checkpoint()).phase, "activation-selection-starting");
});

test("0024 becoming unconfirmed after fence installation prevents traffic selection", async () => {
  const x = await cutoverFixture();
  let fenceChecks = 0,
    selected = false;
  x.args.confirmFence = async () => {
    fenceChecks++;
    return true;
  };
  x.args.migration = async (_db, options) => {
    assert.equal(options.readOnly, true);
    return fenceChecks >= 2
      ? { state: "unconfirmed", migration: "0024" }
      : {
          state: "already-applied-readback-confirmed",
          migration: "0024",
          sourceRevision: sha,
        };
  };
  x.args.select = async () => {
    selected = true;
  };
  await assert.rejects(runLargeActivation(x.args), /migration unconfirmed/);
  assert.equal(selected, false);
});

test("a fresh run safely resumes a timed-out zero-traffic candidate without re-uploading", async () => {
  const x = await cutoverFixture();
  x.args.confirmFence = async () => false;
  await assert.rejects(
    runLargeActivation(x.args),
    /Owner fence installation not confirmed/,
  );
  assert.equal((await x.checkpoint()).phase, "cutover-zero-selected");
  assert.equal(x.posts(), 1);
  x.args.env = {
    ...x.args.env,
    GITHUB_RUN_ID: "124",
    UNNC_LEASE_OWNER: "release:124",
    RELEASE_BACKUP_ARTIFACT_ID: "457",
  };
  x.args.readStaged = async () => ({
    active: await x.args.readActive(),
    candidate: { id: enabled, version: x.candidate },
  });
  x.args.recordEvidence = async () => ({
    candidateId: enabled,
    sourceSha: sha,
    backupSha256: "c".repeat(64),
    artifactId: "457",
    runId: "124",
    leaseOwner: "release:124",
  });
  x.args.stageZero = async () => assert.fail("must not restage");
  x.args.confirmFence = async () => true;
  await runLargeActivation(x.args);
  assert.equal(x.posts(), 1);
  const checkpoint = await x.checkpoint();
  assert.equal(checkpoint.phase, "activation-verified");
  assert.equal(checkpoint.cutoverResumeHistory[0].runId, "123");
});

test("a new run refuses an uncertain final selection and never retries traffic", async () => {
  const x = await cutoverFixture();
  x.args.select = async () => {
    throw Error("lost selection response");
  };
  await assert.rejects(runLargeActivation(x.args), /selection outcome/);
  assert.equal((await x.checkpoint()).phase, "activation-selection-starting");
  x.args.env = {
    ...x.args.env,
    GITHUB_RUN_ID: "124",
    UNNC_LEASE_OWNER: "release:124",
    RELEASE_BACKUP_ARTIFACT_ID: "457",
  };
  let selected = false;
  x.args.select = async () => {
    selected = true;
  };
  await assert.rejects(runLargeActivation(x.args));
  assert.equal(selected, false);
  assert.equal(x.posts(), 1);
});
