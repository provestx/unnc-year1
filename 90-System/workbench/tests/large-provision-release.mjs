import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { accountId } from "../scripts/release-backup.mjs";
import { prepareContainerApplicationRequests } from "../scripts/large-container-application-candidate.mjs";
import {
  runLargeProvisionRelease,
  verifyRejectedContainerRun,
} from "../scripts/run-large-provision-release.mjs";

const sha = "a".repeat(40);
test("historical response proof requires the exact failed run and 400 stage", () => {
  const prior = { runId: "122", sourceSha: sha };
  const metadata = {
    status: "completed",
    conclusion: "failure",
    event: "workflow_dispatch",
    workflowName: "Publish site",
    headSha: sha,
    jobs: [{ name: "large-provision", conclusion: "failure" }],
  };
  const log =
    'large-provision\tjob\t{"event":"release-step","phase":"container-create","outcome":"started"}\nlarge-provision\tjob\t{"event":"release-step","phase":"container-create","outcome":"failed","code":"PROVIDER_HTTP_400"}';
  const run = (_file, args) =>
    args[0] === "api"
      ? JSON.stringify({ run_attempt: 1, head_sha: sha })
      : args.includes("--json")
        ? JSON.stringify(metadata)
        : log;
  verifyRejectedContainerRun(prior, { run });
  assert.throws(() =>
    verifyRejectedContainerRun(prior, {
      run: (_file, args) =>
        args[0] === "api"
          ? JSON.stringify({ run_attempt: 1, head_sha: sha })
          : args.includes("--json")
            ? JSON.stringify(metadata)
            : log.replace("400", "403"),
    }),
  );
  assert.throws(() =>
    verifyRejectedContainerRun(
      { ...prior, sourceSha: "b".repeat(40) },
      { run },
    ),
  );
  const rejected = {
    ...prior,
    phase: "container-create-rejected",
    rejectedContainerRecovery: { recoverySourceSha: sha },
  };
  const recordedRun = (_file, args) =>
    args[0] === "api"
      ? JSON.stringify({ run_attempt: 1, head_sha: sha })
      : args.includes("--json")
        ? JSON.stringify(metadata)
        : log.replace(
            '"PROVIDER_HTTP_400"}',
            '"PROVIDER_HTTP_400","providerCodes":[1607]}',
          );
  verifyRejectedContainerRun(rejected, { run: recordedRun });
  assert.throws(() => verifyRejectedContainerRun(rejected, { run }));
});
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "1",
  GH_TOKEN: "fixture",
};
const before = {
  resources: {
    bindings: [],
    script_runtime: { assets: { foo: "retained", run_worker_first: true } },
  },
};
const after = {
  annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
  resources: {
    bindings: [
      ["PDF", "Pdf"],
      ["OFFICE", "Office"],
      ["IMAGE", "Image"],
    ].map(([name, type], i) => ({
      name: `LARGE_${name}_CONTAINER`,
      type: "durable_object_namespace",
      class_name: `Large${type}Container`,
      namespace_id: String(i + 1).repeat(32),
    })),
    script_runtime: { assets: { foo: "retained", run_worker_first: true } },
  },
};
function fixture({ failCreate = false } = {}) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
  );
  const events = [];
  let selected = false;
  const query = async (statement, params = []) => {
    const parsed = sql.prepare(statement);
    return {
      results: /^SELECT/.test(statement)
        ? parsed.all(...params)
        : (parsed.run(...params), []),
    };
  };
  const lock = async (action, owner) => {
    events.push(action);
    if (action === "acquire") {
      sql
        .prepare(
          "INSERT INTO study_writer_lease VALUES('study',?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at",
        )
        .run(owner, Date.now() + 60000);
      return { held: true };
    }
    if (action === "release")
      sql.prepare("DELETE FROM study_writer_lease WHERE owner=?").run(owner);
    return { held: true };
  };
  const options = {
    env,
    query,
    lock,
    checkout: () => sha,
    verifySource: async () => events.push("source"),
    stage: async ({ checkpoint }) => {
      events.push("stage");
      await checkpoint({ phase: "image-build-starting" });
      return {
        sourceSha: sha,
        images: { pdf: "p", office: "o", image: "i" },
        featureSwitchChanged: false,
      };
    },
    upload: async ({ checkpoint }) => {
      events.push("upload");
      await checkpoint({
        phase: "candidate-bindings-verified",
        activeVersionId: "initial",
        candidateVersionId: "candidate",
      });
      return {
        candidateVersionId: "candidate",
        featureEnabled: false,
        trafficSelected: false,
      };
    },
    active: async () => ({
      id: selected ? "candidate" : "initial",
      version: selected ? after : before,
    }),
    candidate: async () => after,
    create: async ({ checkpoint }) => {
      events.push("create");
      await checkpoint({ phase: "container-create-starting" });
      if (failCreate) throw Error("response lost");
      return {
        applications: [{ kind: "pdf" }, { kind: "office" }, { kind: "image" }],
        featureEnabled: false,
      };
    },
    verifyApps: async () => events.push("verify-apps"),
    select: async () => {
      events.push("select");
      selected = true;
    },
    health: async () => {
      events.push("health");
      return {
        allPrivateContainersReady: true,
        uploadEnabled: false,
        fullUploadVerified: false,
      };
    },
  };
  return { options, events, sql };
}
test("confirmed 400 recovery preserves evidence and makes a single coordinated attempt", async () => {
  for (const mode of [
    "success",
    "unknown",
    "evidence",
    "version",
    "missing-hash",
    "legacy-unverified",
    "wrong-hash",
    "retry-1607",
    "retry-denied",
    "retry-duplicate",
    "retry-changed-hash",
  ]) {
    const f = fixture();
    const previous = "11111111-1111-4111-8111-111111111111";
    const current = "22222222-2222-4222-8222-222222222222";
    const images = Object.fromEntries(
      ["pdf", "office", "image"].map((kind) => [
        kind,
        `registry.cloudflare.com/${accountId}/unnc-${kind}@sha256:${"b".repeat(64)}`,
      ]),
    );
    const request = prepareContainerApplicationRequests({
      version: after,
      images,
    })[0].request;
    const prior = {
      phase: "container-create-starting",
      kind: "pdf",
      name: "unnc-study-large-pdf",
      runId: "122",
      owner: "old",
      sourceSha: sha,
      activeVersionId: previous,
      candidateVersionId: current,
      images,
      requestSha256: createHash("sha256")
        .update(JSON.stringify(request))
        .digest("hex"),
    };
    if (["missing-hash", "legacy-unverified"].includes(mode))
      delete prior.requestSha256;
    if (mode === "wrong-hash") prior.requestSha256 = "f".repeat(64);
    if (mode.startsWith("retry-")) {
      const original = { ...prior };
      delete original.requestSha256;
      Object.assign(prior, {
        phase: "container-create-rejected",
        httpStatus: mode === "retry-denied" ? 403 : 400,
        providerCodes: mode === "retry-denied" ? [10000] : [1607],
        rejectedContainerRecovery: {
          status: 400,
          recoveryRunId: prior.runId,
          recoverySourceSha: sha,
          priorCheckpoint: original,
          originalRequestHashRecorded: false,
          requestEvidenceMethod: "legacy-source-reconstruction",
          reconstructedRequestSha256:
            mode === "retry-changed-hash"
              ? "f".repeat(64)
              : prior.requestSha256,
          ...(mode === "retry-duplicate" ? { additionalRetry: true } : {}),
        },
      });
    }
    f.sql
      .prepare("INSERT INTO task_sync_state VALUES(?,?)")
      .run("release:large-container-provision:v1", JSON.stringify(prior));
    f.sql
      .prepare("INSERT INTO task_sync_state VALUES('site:maintenance',?)")
      .run('{"enabled":true}');
    let calls = 0;
    f.options.env = {
      ...env,
      OFFICIAL_DO_MIGRATION_ENABLED: "true",
      RECOVER_REJECTED_CONTAINER: "true",
      FAILED_PROVISION_RUN_ID: "122",
      UNNC_LEASE_OWNER: "release:123",
      RELEASE_BACKUP_ARTIFACT_ID: "456",
      RELEASE_BACKUP_DIR: "synthetic",
    };
    f.options.verifyBackup = async () => {};
    f.options.verifyRejectedRun = async (record) => {
      if (mode === "evidence") throw Error("prior response unknown");
      assert.deepEqual(record, prior);
    };
    f.options.verifyContainerInputs = async () => {};
    f.options.verifyLegacyContainer = async () => {
      if (mode === "legacy-unverified") throw Error("legacy contract changed");
    };
    f.options.verifyRecoveryImages = async () => true;
    f.options.verifyContainers = async () => true;
    f.options.verifyEmptyContainers = async () => true;
    f.options.officialReadState = async () => ({
      active: { id: current, version: after },
      latestVersionId: mode === "version" ? previous : current,
      migrationTag: "v4-large-image",
    });
    f.options.candidate = async (id) => (id === previous ? before : after);
    f.options.active = async () => ({ id: current, version: after });
    f.options.create = async ({ checkpoint }) => {
      calls++;
      await checkpoint({
        phase: "container-create-starting",
        kind: "pdf",
        name: "unnc-study-large-pdf",
      });
      if (mode === "unknown") throw Error("response lost");
      return {
        applications: [{ kind: "pdf" }, { kind: "office" }, { kind: "image" }],
        featureEnabled: false,
      };
    };
    if (!["success", "missing-hash", "retry-1607"].includes(mode))
      await assert.rejects(runLargeProvisionRelease(f.options));
    else
      assert.equal(
        (await runLargeProvisionRelease(f.options)).containerHealthVerified,
        true,
      );
    const saved = JSON.parse(
      f.sql
        .prepare("SELECT payload FROM task_sync_state WHERE id=?")
        .get("release:large-container-provision:v1").payload,
    );
    if (
      [
        "evidence",
        "version",
        "legacy-unverified",
        "wrong-hash",
        "retry-denied",
        "retry-duplicate",
        "retry-changed-hash",
      ].includes(mode)
    ) {
      assert.deepEqual(saved, prior);
      assert.equal(calls, 0);
    } else {
      assert.deepEqual(
        saved.rejectedContainerRecovery.priorCheckpoint,
        mode === "retry-1607"
          ? prior.rejectedContainerRecovery.priorCheckpoint
          : prior,
      );
      assert.equal(saved.rejectedContainerRecovery.status, 400);
      assert.equal(
        saved.rejectedContainerRecovery.originalRequestHashRecorded,
        !["missing-hash", "retry-1607"].includes(mode),
      );
      assert.equal(
        saved.rejectedContainerRecovery.reconstructedRequestSha256,
        createHash("sha256").update(JSON.stringify(request)).digest("hex"),
      );
      assert.equal(calls, 1);
      if (mode === "retry-1607") {
        assert.equal(saved.rejectedContainerRecovery.additionalRetry, true);
        assert.deepEqual(
          saved.rejectedContainerRecovery.previousRejectedCheckpoint,
          prior,
        );
      }
    }
    if (mode === "unknown") {
      await assert.rejects(runLargeProvisionRelease(f.options));
      assert.equal(calls, 1);
    }
    f.sql.close();
  }
});
test("one coordinated run checkpoints each phase and leaves uploads closed", async () => {
  const f = fixture();
  assert.deepEqual(await runLargeProvisionRelease(f.options), {
    containerHealthVerified: true,
    featureEnabled: false,
    migration0024Verified: false,
    fullUploadVerified: false,
  });
  assert.ok(f.events.indexOf("verify-apps") < f.events.indexOf("select"));
  assert.ok(f.events.indexOf("select") < f.events.indexOf("health"));
  assert.equal(
    JSON.parse(
      f.sql.prepare("SELECT payload FROM task_sync_state").get().payload,
    ).phase,
    "container-health-verified",
  );
  await assert.rejects(
    runLargeProvisionRelease(f.options),
    (error) => error.phase === "checkpoint-write",
  );
  assert.equal(f.events.filter((event) => event === "stage").length, 1);
});
test("uncertain container creation blocks selection and later reruns", async () => {
  const f = fixture({ failCreate: true });
  await assert.rejects(
    runLargeProvisionRelease(f.options),
    (error) => error.phase === "container-create",
  );
  assert.equal(
    JSON.parse(
      f.sql.prepare("SELECT payload FROM task_sync_state").get().payload,
    ).phase,
    "container-create-starting",
  );
  await assert.rejects(
    runLargeProvisionRelease(f.options),
    (error) => error.phase === "checkpoint-write",
  );
  assert.equal(f.events.includes("select"), false);
});

test("changed candidate assets or enabled upload stop before container creation", async () => {
  for (const mutation of [
    (value) => {
      value.resources.script_runtime.assets.foo = "changed";
    },
    (value) => {
      value.resources.bindings.push({
        name: "LARGE_UPLOADS_ENABLED",
        type: "plain_text",
        text: "true",
      });
    },
  ]) {
    const f = fixture();
    const modified = structuredClone(after);
    mutation(modified);
    f.options.candidate = async () => modified;
    await assert.rejects(runLargeProvisionRelease(f.options));
    assert.equal(f.events.includes("create"), false);
    assert.equal(f.events.includes("select"), false);
  }
});

test("failed health leaves the closed version selected and blocks ordinary deployment", async () => {
  const f = fixture();
  f.options.health = async () => {
    throw Error("container not ready");
  };
  await assert.rejects(
    runLargeProvisionRelease(f.options),
    (error) => error.phase === "health",
  );
  const record = JSON.parse(
    f.sql.prepare("SELECT payload FROM task_sync_state").get().payload,
  );
  assert.equal(record.phase, "container-health-failed");
  assert.equal(record.activeVersionId, "initial");
  assert.equal(record.candidateVersionId, "candidate");
  assert.equal((await f.options.active()).id, "candidate");
  const { assertNoUnfinishedLargeRelease } =
    await import("../scripts/large-release-interlock.mjs");
  await assert.rejects(
    assertNoUnfinishedLargeRelease({ query: f.options.query }),
    /reconciliation/,
  );
});

test("official migration path preserves the closed selected worker and runs application health checks", async () => {
  const f = fixture();
  f.options.env = {
    ...env,
    OFFICIAL_DO_MIGRATION_ENABLED: "true",
    UNNC_LEASE_OWNER: "release:123",
    RELEASE_BACKUP_ARTIFACT_ID: "456",
    RELEASE_BACKUP_DIR: "synthetic",
  };
  f.sql
    .prepare("INSERT INTO task_sync_state VALUES('site:maintenance',?)")
    .run('{"enabled":true}');
  let calls = 0;
  f.options.officialReadState = async () => ({});
  f.options.verifyBackup = async () => {};
  f.options.officialMigrate = async ({
    checkpoint,
    assertMaintenance,
    verifyBackup,
  }) => {
    calls++;
    await assertMaintenance();
    await verifyBackup();
    await checkpoint.update({
      phase: "official-migration-selected",
      activeVersionId: "initial",
      candidateVersionId: "candidate",
    });
    await f.options.select();
    return {
      candidateVersionId: "candidate",
      previousActive: { id: "initial", version: before },
      featureEnabled: false,
      trafficSelected: true,
    };
  };
  const result = await runLargeProvisionRelease(f.options);
  assert.equal(result.containerHealthVerified, true);
  assert.equal(result.featureEnabled, false);
  assert.equal(calls, 1);
  assert.ok(f.events.indexOf("create") < f.events.indexOf("health"));
  assert.equal(f.events.filter((event) => event === "select").length, 1);
});

test("official path never starts after an unresolved previous upload", async () => {
  const f = fixture();
  f.options.env = {
    ...env,
    OFFICIAL_DO_MIGRATION_ENABLED: "true",
    UNNC_LEASE_OWNER: "release:123",
    RELEASE_BACKUP_ARTIFACT_ID: "456",
  };
  f.sql
    .prepare(
      "INSERT INTO task_sync_state VALUES('release:large-container-provision:v1',?)",
    )
    .run(JSON.stringify({ phase: "upload-starting" }));
  let calls = 0;
  f.options.officialMigrate = async () => {
    calls++;
  };
  await assert.rejects(
    runLargeProvisionRelease(f.options),
    (error) => error.phase === "checkpoint-validate",
  );
  assert.equal(calls, 0);
  assert.equal(f.events.includes("stage"), false);
});

test("official provision rejects missing backup and open maintenance before building images", async () => {
  for (const mode of ["backup", "maintenance"]) {
    const f = fixture();
    f.options.env = {
      ...env,
      OFFICIAL_DO_MIGRATION_ENABLED: "true",
      UNNC_LEASE_OWNER: "release:123",
      RELEASE_BACKUP_ARTIFACT_ID: "456",
    };
    f.sql
      .prepare("INSERT INTO task_sync_state VALUES('site:maintenance',?)")
      .run(JSON.stringify({ enabled: mode !== "maintenance" }));
    f.options.verifyBackup = async () => {
      if (mode === "backup") throw Error("backup missing");
    };
    await assert.rejects(runLargeProvisionRelease(f.options));
    assert.equal(f.events.includes("stage"), false);
    assert.equal(
      f.sql
        .prepare(
          "SELECT count(*) n FROM task_sync_state WHERE id='release:large-container-provision:v1'",
        )
        .get().n,
      0,
    );
  }
});

test("explicit recovery preserves unknown upload evidence and uses a distinct official deployment", async () => {
  const f = fixture(),
    oldId = "11111111-1111-4111-8111-111111111111",
    newId = "22222222-2222-4222-8222-222222222222",
    oldSha = "ec11424af44cd02cdb99e3dfb4fefccb82c4ab2f";
  const { accountId } = await import("../scripts/release-backup.mjs");
  const images = Object.fromEntries(
    ["pdf", "office", "image"].map((kind) => [
      kind,
      `registry.cloudflare.com/${accountId}/unnc-${kind}@sha256:${"a".repeat(64)}`,
    ]),
  );
  const original = {
    phase: "upload-starting",
    sourceSha: oldSha,
    runId: "122",
    owner: "old",
    activeVersionId: oldId,
    images,
  };
  f.sql
    .prepare(
      "INSERT INTO task_sync_state VALUES('release:large-container-provision:v1',?)",
    )
    .run(JSON.stringify(original));
  f.sql
    .prepare("INSERT INTO task_sync_state VALUES('site:maintenance',?)")
    .run('{"enabled":true}');
  f.options.env = {
    ...env,
    OFFICIAL_DO_MIGRATION_ENABLED: "true",
    RECOVER_UNKNOWN_UPLOAD: "true",
    UNNC_LEASE_OWNER: "release:123",
    RELEASE_BACKUP_ARTIFACT_ID: "456",
    FAILED_PROVISION_RUN_ID: "122",
    EXPECTED_ACTIVE_VERSION: oldId,
  };
  let selected = false,
    official = 0;
  const oldVersion = {
    ...before,
    annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
  };
  f.options.active = async () => ({
    id: selected ? newId : oldId,
    version: selected ? after : oldVersion,
  });
  f.options.candidate = async () => after;
  f.options.officialReadState = async () => ({
    active: { id: oldId, version: oldVersion },
    latestVersionId: oldId,
    migrationTag: "v1",
  });
  f.options.verifyLegacy = () => true;
  f.options.verifyRecoveryImages = async () => true;
  f.options.verifyContainers = async () => true;
  f.options.verifyBackup = async () => {};
  f.options.officialMigrate = async ({ checkpoint }) => {
    official++;
    const snapshot = checkpoint.state();
    assert.equal(snapshot.recoveredUnknownUpload.outcome, "unknown");
    assert.deepEqual(snapshot.recoveredUnknownUpload.checkpoint, original);
    await checkpoint.update({
      phase: "official-migration-selected",
      activeVersionId: oldId,
      candidateVersionId: newId,
    });
    selected = true;
    return {
      candidateVersionId: newId,
      previousActive: { id: oldId, version: oldVersion },
      featureEnabled: false,
      trafficSelected: true,
    };
  };
  f.options.select = async () =>
    assert.fail("old version-upload must not be selected or retried");
  const result = await runLargeProvisionRelease(f.options);
  assert.equal(result.containerHealthVerified, true);
  assert.equal(official, 1);
  assert.equal(f.events.includes("stage"), false);
  const final = JSON.parse(
    f.sql
      .prepare(
        "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
      )
      .get().payload,
  );
  assert.deepEqual(final.recoveredUnknownUpload.checkpoint, original);
});
