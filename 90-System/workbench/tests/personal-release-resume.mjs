// Real disposable SQLite migration; every external operation is an injected port.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
import { migrationDataSnapshot } from "../scripts/production-migration-ledger.mjs";
import {
  resumePersonalDeployment,
  verifyOriginalPersonalRun,
} from "../scripts/personal-release-resume.mjs";
import { publishRelease } from "../scripts/release-1-1.mjs";
import { releaseVariables } from "../scripts/release-candidate-config.mjs";
const sha = "d".repeat(40),
  mainSha = "a".repeat(40),
  tree = "b".repeat(40);
const candidate = "11111111-2222-4333-8444-555555555555";
async function fixture(t) {
  const f = await personalReleaseFixture(t);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "personal-resume-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const before = await migrationDataSnapshot(f.db);
  fs.writeFileSync(
    path.join(directory, "database.sql"),
    "SYNTHETIC_PRIVATE_EXPORT",
  );
  f.options.recovery.artifactSha256 = createHash("sha256")
    .update("SYNTHETIC_PRIVATE_EXPORT")
    .digest("hex");
  const receipt = await f.runner().apply();
  const validation = { sha, mainSha, tree, runId: 90, artifactId: 91 };
  const saved = {
    contextVersion: 2,
    sha,
    mainSha,
    tree,
    buildHash: "f".repeat(64),
    runId: f.lease.runId,
    lease: f.lease,
    recovery: f.options.recovery,
    phase: "migration-confirmed",
    validation,
    migrationReceipt: structuredClone(receipt),
    originalPayload: '{"enabled":false}',
  };
  const save = () =>
    fs.writeFileSync(
      path.join(directory, "personal-context.json"),
      JSON.stringify(saved),
    );
  save();
  const calls = [];
  const options = {
    source: { sha, mainSha, tree },
    buildHash: saved.buildHash,
    directory,
    root: directory,
    runId: "987-1",
    owner: "publish-987-1",
    env: {
      PERSONAL_RESUME_RUN_ID: f.lease.runId,
      GITHUB_REPOSITORY: "provestx/unnc-year1",
    },
    database: async () => f.db,
    snapshot: migrationDataSnapshot,
    exportSnapshot: async () => before,
    verifyOriginalRun: async () => {
      calls.push("read-original-run");
      return { backupArtifactId: 12 };
    },
    verifyArtifact: () => {},
    verifyMain: async () => {
      calls.push("verify-main");
      return validation;
    },
    runner: (args) => ({
      inspect: () => f.runner(args).inspect(),
      apply: () => assert.fail("A continuation must never replay SQL"),
    }),
    studyLease: async (action, owner) => {
      calls.push(action);
      assert.equal(owner, "publish-987-1");
      if (action === "acquire") {
        const expiresAt = Date.now() + 600000;
        await f.db
          .prepare(
            "UPDATE study_writer_lease SET owner=?,expires_at=? WHERE id='study'",
          )
          .bind(owner, expiresAt)
          .run();
        return { held: true, expiresAt };
      }
      return { held: true };
    },
    publish: async (args) => {
      calls.push("publish");
      await args.assertLease();
      return {
        status: "published-read-only-verified",
        commit: sha,
        promotedMainSha: mainSha,
        sourceTree: tree,
        maintenance: "enabled",
      };
    },
  };
  return { f, saved, save, options, calls, directory };
}
test("confirmed migration continues upload under a fresh lease and keeps the original backup immutable", async (t) => {
  const f = await fixture(t);
  const original = fs.readFileSync(
    path.join(f.directory, "personal-context.json"),
    "utf8",
  );
  // The historical lease can be expired: only inspect uses it, never apply.
  f.options.runner = (args) => ({
    inspect: () =>
      f.f.runner({ ...args, now: () => Date.now() + 3600000 }).inspect(),
    apply: () => assert.fail("must never replay"),
  });
  const result = await resumePersonalDeployment(f.options);
  assert.equal(result.migrationReplayed, false);
  assert.deepEqual(f.calls, [
    "read-original-run",
    "verify-main",
    "acquire",
    "publish",
    "renew",
    "release",
  ]);
  const continuation = JSON.parse(
    fs.readFileSync(path.join(f.directory, "personal-continuation-987-1.json")),
  );
  assert.equal(continuation.originalRunId, "123456-1");
  assert.equal(continuation.originalBackup.runId, "123456-1");
  assert.equal(continuation.lease.owner, "publish-987-1");
  assert.equal(
    fs.readFileSync(path.join(f.directory, "personal-context.json"), "utf8"),
    original,
  );
});
test("uncertain receipt, incompatible schema, changed data, expired artifact and stale main stop before lease acquisition", async (t) => {
  for (const variant of [
    "receipt",
    "schema",
    "data",
    "artifact",
    "main",
    "unknown-upload",
  ]) {
    const f = await fixture(t);
    if (variant === "receipt")
      f.saved.migrationReceipt.operationHash = "0".repeat(64);
    if (variant === "schema")
      await f.f.db.prepare("CREATE TABLE incompatible_future(id TEXT)").run();
    if (variant === "data")
      await f.f.db
        .prepare("INSERT INTO task_sync_state VALUES('unexpected','changed')")
        .run();
    if (variant === "artifact")
      f.options.verifyOriginalRun = async () => {
        throw Error("artifact expired");
      };
    if (variant === "main")
      f.options.verifyMain = async () => ({
        ...f.saved.validation,
        mainSha: tree,
      });
    if (variant === "unknown-upload") f.saved.phase = "upload-started";
    f.save();
    await assert.rejects(
      resumePersonalDeployment(f.options),
      undefined,
      variant,
    );
    assert.equal(f.calls.includes("acquire"), false, variant);
    assert.equal(f.calls.includes("publish"), false, variant);
  }
});
test("continuation releases its own lease after deployment failure and never reuses the original owner", async (t) => {
  const f = await fixture(t);
  f.options.publish = async () => {
    throw Error("injected upload failure");
  };
  await assert.rejects(
    resumePersonalDeployment(f.options),
    /injected upload failure/,
  );
  assert.equal(f.calls.at(-1), "release");
});
test("original Actions identity and artifact are read only and reject an expired artifact or active run", async () => {
  const saved = { runId: "123-1", mainSha };
  for (const variant of [
    "valid",
    "expired",
    "active",
    "wrong-sha",
    "ambiguous",
  ]) {
    const binding = await verifyOriginalPersonalRun({
      saved,
      env: {},
      request: async (url, init) => {
        assert.equal(init.method, undefined);
        return Response.json(
          url.includes("/artifacts?")
            ? {
                total_count: 1,
                artifacts: Array.from(
                  { length: variant === "ambiguous" ? 2 : 1 },
                  () => ({
                    id: 12,
                    name: "release-backup-123",
                    expired: variant === "expired",
                  }),
                ),
              }
            : {
                id: 123,
                run_attempt: 1,
                path: ".github/workflows/publish-site.yml",
                event: "workflow_dispatch",
                head_branch: "main",
                head_sha: variant === "wrong-sha" ? sha : mainSha,
                status: variant === "active" ? "in_progress" : "completed",
                conclusion: "failure",
              },
        );
      },
    }).then(
      (value) => value,
      (error) => error,
    );
    assert.equal(binding instanceof Error, variant !== "valid", variant);
  }
});
function version() {
  return {
    annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
    resources: {
      bindings: Object.entries(releaseVariables).map(([name, text]) => ({
        name,
        type: "plain_text",
        text,
      })),
      script_runtime: { assets: { run_worker_first: true } },
    },
  };
}
test("saved candidate is read exactly; already selected traffic skips upload and selection", async (t) => {
  for (const activeCandidate of [false, true]) {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "candidate-resume-"),
    );
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const calls = [],
      phases = [];
    let active = activeCandidate ? candidate : "previous";
    const result = await publishRelease({
      sha,
      mainSha,
      tree,
      backupDirectory: directory,
      readOnly: true,
      assertLease: async () => {},
      resumeCandidate: candidate,
      previousVersionId: "previous",
      readCandidate: async (id) => {
        assert.equal(id, candidate);
        calls.push("read-exact-candidate");
        return version();
      },
      readActive: async () => {
        calls.push("read-active");
        return { id: active, version: version() };
      },
      upload: async () => assert.fail("Do not upload a saved candidate again"),
      select: async (id) => {
        calls.push("select");
        active = id;
        throw Error("lost traffic response");
      },
      assertMain: async () => ({ sha, mainSha, tree }),
      maintenance: async () => {},
      recordEmergency: async () => {},
      readPublic: async () => ({ commit: sha }),
      readOnlySmoke: async () => ({ ai: "not-run" }),
      checkpoint: async (state) => phases.push(state.phase),
    });
    assert.equal(result.status, "published-read-only-verified");
    assert.equal(
      calls.filter((c) => c === "select").length,
      activeCandidate ? 0 : 1,
    );
    assert.ok(
      calls.indexOf("read-active") < calls.indexOf("read-exact-candidate"),
    );
    assert.ok(phases.includes("traffic-selected"));
  }
});
test("a lost migration response requires the exact committed receipt and never delivers SQL again", async (t) => {
  for (const committed of [false, true]) {
    const f = await fixture(t);
    f.saved.phase = "migration-started";
    delete f.saved.migrationReceipt;
    f.save();
    if (!committed)
      f.options.runner = () => ({
        inspect: async () => ({ complete: false }),
        apply: () => assert.fail("Never redeliver uncertain migration SQL"),
      });
    if (committed)
      assert.equal(
        (await resumePersonalDeployment(f.options)).migrationReplayed,
        false,
      );
    else {
      await assert.rejects(
        resumePersonalDeployment(f.options),
        /MIGRATION_RECEIPT_UNCONFIRMED/,
      );
      assert.equal(f.calls.includes("acquire"), false);
    }
  }
});
test("the exact uploaded ID is checkpointed before a failed candidate read, without repeating upload or selecting traffic", async (t) => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "candidate-checkpoint-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const checkpoints = [];
  let uploads = 0;
  await assert.rejects(
    publishRelease({
      sha,
      mainSha,
      tree,
      backupDirectory: directory,
      readOnly: true,
      assertLease: async () => {},
      maintenance: async () => {},
      recordEmergency: async () => {},
      readActive: async () => ({ id: "previous", version: version() }),
      upload: async (options) => {
        uploads++;
        await options.onUploadStarted();
        await options.onUploaded(candidate);
        throw Error("injected candidate GET response loss");
      },
      select: async () =>
        assert.fail("Unverified candidate must not select traffic"),
      checkpoint: async (value) => checkpoints.push(value),
    }),
    (error) => error.release.phase === "upload-retained-version",
  );
  assert.equal(uploads, 1);
  assert.deepEqual(checkpoints.at(-1), {
    phase: "candidate-uploaded",
    candidateVersionId: candidate,
  });
});
test("an unexpected active version is never overwritten by a saved continuation", async (t) => {
  for (const resumeCandidate of [undefined, candidate]) {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "candidate-conflict-"),
    );
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    await assert.rejects(
      publishRelease({
        sha,
        mainSha,
        tree,
        backupDirectory: directory,
        readOnly: true,
        resumeCandidate,
        previousVersionId: "previous",
        assertLease: async () => {},
        maintenance: async () => {},
        readActive: async () => ({
          id: "unexpected-operator-version",
          version: version(),
        }),
        readCandidate: async () =>
          assert.fail("unexpected active version must stop first"),
        upload: async () => assert.fail("must not upload"),
        select: async () => assert.fail("must not override traffic"),
        readPublic: async () => ({ commit: sha }),
        checkpoint: async () =>
          assert.fail("must not replace the saved previous version"),
      }),
      (error) => error.release.phase === "verify-saved-traffic",
    );
  }
});
