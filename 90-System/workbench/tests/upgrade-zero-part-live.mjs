import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { upgradeZeroPartLive } from "../scripts/upgrade-zero-part-live.mjs";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upgrade-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "server"));
  fs.mkdirSync(path.join(dir, "client"));
  fs.writeFileSync(path.join(dir, "server/wrangler.json"), "{}");
  const sha = "b".repeat(40),
    old = "a".repeat(40),
    oldId = "11111111-1111-4111-8111-111111111111",
    candidateId = "22222222-2222-4222-8222-222222222222";
  const checkpoint = {
    phase: "activation-live-unverified",
    sourceSha: old,
    activationVersionId: oldId,
    activationRunId: "42",
    activationOwner: "old",
    zeroPartResumeRunId: "43",
  };
  const bindings = [
    ...[
      "ACCOUNTS_ENABLED",
      "STAGE2_ACCESS_ENABLED",
      "STAGE2_MAINTENANCE_ENABLED",
      "LARGE_UPLOADS_ENABLED",
      "LARGE_OFFICE_UPLOADS_ENABLED",
      "LARGE_IMAGE_UPLOADS_ENABLED",
      "LARGE_RANGE_UPLOADS_ENABLED",
    ].map((name) => ({
      name,
      type: "plain_text",
      text: name === "STAGE2_MAINTENANCE_ENABLED" ? "false" : "true",
    })),
    { name: "WORKER_VERSION_METADATA", type: "version_metadata" },
    { name: "RANGE_BROWSER", type: "browser" },
  ];
  const version = (hash) => ({
    annotations: { "workers/message": `UNNC Study 1.1 ${hash}` },
    resources: {
      bindings,
      script_runtime: { assets: { run_worker_first: true } },
    },
  });
  const oldVersion = version(old),
    newVersion = version(sha);
  let active = { id: oldId, version: oldVersion },
    stored = JSON.stringify(checkpoint),
    selected = 0,
    rebound = 0,
    calls = [];
  const deps = {
    checkpoint,
    sourceSha: sha,
    runId: "44",
    leaseOwner: "new",
    buildDir: dir,
    assertLease: async () => {},
    query: async (sql, args) => {
      if (sql.startsWith("UPDATE task_sync_state")) {
        assert.equal(args[1], stored);
        stored = args[0];
        return { results: [] };
      }
      if (sql.startsWith("SELECT payload"))
        return { results: [{ payload: stored }] };
      throw Error("unexpected query");
    },
    verifyBackup: async () => calls.push("backup"),
    verifyEnded: async () => {},
    verifyResume: async () => {},
    verifyCompatible: async () => {},
    verifyFence: async () => true,
    readActive: async () => active,
    readCandidate: async () => newVersion,
    makeRoute:
      ({ candidateVersionId }) =>
      async () => {
        if (active.id !== candidateVersionId) throw Error("route changed");
      },
    upload: async (options) => {
      calls.push("upload");
      await options.onUploadStarted();
      await options.onUploaded(candidateId);
      return candidateId;
    },
    select: async () => {
      selected++;
      active = { id: candidateId, version: newVersion };
    },
    rebind: async (options) => {
      if (options.checkOnly) {
        calls.push("check");
        return {};
      }
      rebound++;
      assert.equal(options.replacement.candidateVersionId, candidateId);
      return {
        sourceSha: sha,
        candidateVersionId: candidateId,
        operationId: "same-operation",
        runId: "42",
      };
    },
    finish: async ({ bound }) => {
      assert.equal(bound.operationId, "same-operation");
      return { verified: true };
    },
  };
  return {
    deps,
    calls,
    candidateId,
    get state() {
      return JSON.parse(stored);
    },
    get selected() {
      return selected;
    },
    get rebound() {
      return rebound;
    },
    setActive(value) {
      active = value;
    },
    setCheckpoint(value) {
      deps.checkpoint = value;
      stored = JSON.stringify(value);
    },
  };
}
test("replacement records upload and selection and resumes the same operation", async (t) => {
  const f = fixture(t);
  assert.deepEqual(await upgradeZeroPartLive(f.deps), { verified: true });
  assert.deepEqual(f.calls, ["backup", "check", "upload", "check"]);
  assert.equal(f.selected, 1);
  assert.equal(f.rebound, 1);
  assert.equal(f.state.workerRepair.phase, "selected");
});
test("uncertain upload is not resent or selected", async (t) => {
  const f = fixture(t);
  f.deps.upload = async (o) => {
    await o.onUploadStarted();
    throw Error("response lost");
  };
  await assert.rejects(upgradeZeroPartLive(f.deps), /response lost/);
  assert.equal(f.state.workerRepair.phase, "upload-starting");
  assert.equal(f.selected, 0);
  assert.equal(f.rebound, 0);
});
test("uncertain selection with old active version does not retry or rebind", async (t) => {
  const f = fixture(t);
  f.deps.select = async () => {
    throw Error("response lost");
  };
  await assert.rejects(upgradeZeroPartLive(f.deps), /selection unconfirmed/);
  assert.equal(f.state.workerRepair.phase, "selection-starting");
  assert.equal(f.rebound, 0);
});
test("zero-part guard failure stops before Worker upload", async (t) => {
  const f = fixture(t);
  f.deps.rebind = async () => {
    throw Error("part found");
  };
  await assert.rejects(upgradeZeroPartLive(f.deps), /part found/);
  assert.equal(f.calls.includes("upload"), false);
});
test("invalid fence stops before Worker upload", async (t) => {
  const f = fixture(t);
  f.deps.verifyFence = async () => false;
  await assert.rejects(upgradeZeroPartLive(f.deps), /fence unconfirmed/);
  assert.equal(f.calls.includes("upload"), false);
});
test("a candidate with a disabled upload flag is never selected", async (t) => {
  const f = fixture(t);
  const read = f.deps.readCandidate;
  f.deps.readCandidate = async () => {
    const candidate = structuredClone(await read());
    candidate.resources.bindings.find(
      (b) => b.name === "LARGE_UPLOADS_ENABLED",
    ).text = "false";
    return candidate;
  };
  await assert.rejects(upgradeZeroPartLive(f.deps), /candidate differs/);
  assert.equal(f.selected, 0);
  assert.equal(f.rebound, 0);
});
test("a confirmed prior selection is retained in the next repair journal", async (t) => {
  const f = fixture(t),
    old = f.deps.checkpoint;
  const priorRepair = {
    phase: "selected",
    runId: old.zeroPartResumeRunId,
    sourceSha: old.sourceSha,
    candidateVersionId: old.activationVersionId,
    previousVersionId: "33333333-3333-4333-8333-333333333333",
  };
  f.setCheckpoint({ ...old, workerRepair: priorRepair });
  f.deps.verifyEnded = async () =>
    assert.fail("prior original source is not the active version");
  await upgradeZeroPartLive(f.deps);
  assert.deepEqual(f.state.workerRepair.priorRepair, priorRepair);
});
test("an unconfirmed prior selection cannot start another upload", async (t) => {
  const f = fixture(t);
  f.setCheckpoint({
    ...f.deps.checkpoint,
    workerRepair: { phase: "selection-starting" },
  });
  await assert.rejects(upgradeZeroPartLive(f.deps), /authority unavailable/);
  assert.equal(f.calls.includes("upload"), false);
});
test("unstarted acceptance carries its existing operation through the guarded upgrade", async (t) => {
  const f = fixture(t),
    original = f.deps.rebind;
  f.deps.reuseUnstarted = true;
  f.deps.rebind = async (input) => {
    assert.equal(input.replacement.unstarted, true);
    assert.equal(input.replacement.newOperationId, undefined);
    return original(input);
  };
  assert.equal((await upgradeZeroPartLive(f.deps)).verified, true);
});
test("published acceptance uses its existing operation and rejects ambiguous recovery modes", async (t) => {
  const f = fixture(t),
    original = f.deps.rebind;
  f.deps.reusePublished = true;
  f.deps.rebind = async (input) => {
    assert.equal(input.replacement.published, true);
    assert.equal(input.replacement.newOperationId, undefined);
    return original(input);
  };
  assert.equal((await upgradeZeroPartLive(f.deps)).verified, true);
  const conflict = fixture(t);
  conflict.deps.reusePublished = true;
  conflict.deps.reuseUnstarted = true;
  await assert.rejects(
    upgradeZeroPartLive(conflict.deps),
    /authority unavailable/,
  );
});
