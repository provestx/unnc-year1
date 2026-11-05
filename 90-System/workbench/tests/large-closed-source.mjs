import test from "node:test";
import assert from "node:assert/strict";
import { closedWorkerSource } from "../scripts/large-closed-source.mjs";

test("recovered closed source requires bound evidence and only release files may differ", () => {
  const old = "a".repeat(40),
    current = "b".repeat(40),
    id = "candidate";
  const prior = {
    phase: "container-create-starting",
    requestSha256: "d".repeat(64),
    sourceSha: old,
    candidateVersionId: id,
    kind: "pdf",
    name: "unnc-study-large-pdf",
  };
  const checkpoint = {
    sourceSha: old,
    candidateVersionId: id,
    rejectedContainerRecovery: {
      status: 400,
      originalRequestHashRecorded: true,
      requestEvidenceMethod: "recorded-hash",
      reconstructedRequestSha256: "d".repeat(64),
      recoverySourceSha: current,
      recoveryRunId: "123",
      priorCheckpoint: prior,
    },
  };
  const runner = (files) => (_command, args) =>
    args[0] === "diff" ? files : "";
  assert.equal(
    closedWorkerSource(checkpoint, current, {
      run: runner(".github/workflows/publish-site.yml\0"),
    }),
    old,
  );
  const legacy = structuredClone(checkpoint);
  delete legacy.rejectedContainerRecovery.priorCheckpoint.requestSha256;
  legacy.rejectedContainerRecovery.originalRequestHashRecorded = false;
  legacy.rejectedContainerRecovery.requestEvidenceMethod =
    "legacy-source-reconstruction";
  assert.equal(closedWorkerSource(legacy, current, { run: runner("") }), old);
  legacy.rejectedContainerRecovery.originalRequestHashRecorded = true;
  assert.throws(() => closedWorkerSource(legacy, current, { run: runner("") }));
  assert.throws(() =>
    closedWorkerSource(checkpoint, current, {
      run: runner("90-System/workbench/app/page.tsx\0"),
    }),
  );
  assert.throws(() =>
    closedWorkerSource(
      { ...checkpoint, candidateVersionId: "other" },
      current,
      { run: runner("") },
    ),
  );
  assert.throws(() =>
    closedWorkerSource(checkpoint, "c".repeat(40), { run: runner("") }),
  );
  assert.throws(() =>
    closedWorkerSource(checkpoint, current, {
      run: () => {
        throw Error("history missing");
      },
    }),
  );
  assert.equal(closedWorkerSource({ sourceSha: old }, old), old);
});
