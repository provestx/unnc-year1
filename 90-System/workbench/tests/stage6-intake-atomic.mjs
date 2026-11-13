// Synthetic regression for atomic resume capacity and concurrent operation replay.
import { after, afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  fixtureSchema,
  sqliteD1,
  principal,
  course,
  source,
  draft,
  pdfBytes,
  memoryStorage,
  taskAdapter,
  aliceId,
} from "./stage2-intake-storage-helper.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-stage6-intake-atomic-"),
);
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
for (const [entry, name] of [
  ["cloud/intake/service.ts", "service"],
  ["cloud/intake/repository.ts", "repo"],
  ["lib/intake/validation.ts", "validation"],
])
  await build({
    entryPoints: [path.join(app, entry)],
    outfile: path.join(temp, name + ".mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
  });
const { IntakeService } = await import(
  pathToFileURL(path.join(temp, "service.mjs"))
);
const { IntakeRepository } = await import(
  pathToFileURL(path.join(temp, "repo.mjs"))
);
const { draftValidator } = await import(
  pathToFileURL(path.join(temp, "validation.mjs"))
);
let d1, repo, storage, service, calls, mf, provider, dispatches;
beforeEach(async () => {
  if (process.env.STAGE6_INTAKE_D1 === "true") {
    const { Miniflare } = require("miniflare");
    mf = new Miniflare({
      modules: true,
      host: "127.0.0.1",
      port: 0,
      compatibilityDate: "2026-05-15",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: ["DB"],
      d1Persist: false,
      script:
        "export default { fetch() { return new Response('synthetic local audit'); } };",
      outboundService: () => {
        throw new Error("outbound disabled for synthetic audit");
      },
    });
    d1 = await mf.getD1Database("DB");
    await d1.batch(
      fixtureSchema
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => d1.prepare(s)),
    );
    await d1
      .prepare("INSERT INTO course_catalog VALUES(?,?)")
      .bind(course.courseId, JSON.stringify(course))
      .run();
  } else {
    d1 = sqliteD1();
    d1.db.exec(fixtureSchema);
    d1.db
      .prepare("INSERT INTO course_catalog VALUES(?,?)")
      .run(course.courseId, JSON.stringify(course));
  }
  repo = new IntakeRepository(d1);
  storage = memoryStorage();
  calls = 0;
  dispatches = 0;
  provider = {
    provider: "deepseek",
    mode: "synthetic",
    async classify() {
      calls++;
      return draft();
    },
  };
  const tasks = d1.db
    ? taskAdapter(d1.db)
    : {
        async prepare() {
          throw new Error("unused confirmation port");
        },
        checks() {
          return [];
        },
      };
  service = new IntakeService({
    repository: repo,
    storage,
    parser: {
      async parse() {
        return {
          mediaType: "application/pdf",
          pages: [{ page: 1, text: source }],
        };
      },
    },
    provider,
    validator: draftValidator,
    tasks,
    taskChecks: (plan) => tasks.checks(plan),
    dispatcher: {
      async enqueue() {
        dispatches++;
      },
    },
    now: () => new Date(FIXTURE_NOW),
  });
});
afterEach(async () => {
  if (mf) {
    await mf.dispose();
    mf = null;
  } else d1.db.close();
});
const FIXTURE_NOW = "2026-10-13T03:00:00.000Z";
const operation = (status) => ({
  contractVersion: "unnc-stage2-v1",
  operationId: crypto.randomUUID(),
  expectedRevision: status.revision,
  intakeId: status.intakeId,
});
const upload = () =>
  service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes: pdfBytes,
  });
async function ready() {
  const s = await upload();
  await service.process({
    intakeId: s.intakeId,
    revision: s.revision,
    attempt: s.attempt,
  });
  return service.status(principal(), s.intakeId);
}
function fulfilled(results) {
  return results.map((r) =>
    r.status === "fulfilled"
      ? { status: r.status, state: r.value.state }
      : { status: r.status, code: r.reason.code },
  );
}
// Force the legal D1 scheduling where both readers have the same pre-CAS row.
// The actual repository, SQL transaction, provider, and services remain in use.
function synchronizeFirstTwoLoads(intakeId) {
  const load = repo.load.bind(repo);
  let readers = 0,
    release;
  const barrier = new Promise((resolve) => {
    release = resolve;
  });
  repo.load = async (id) => {
    const value = await load(id);
    if (id === intakeId && readers < 2) {
      readers++;
      if (readers === 2) release();
      await barrier;
    }
    return value;
  };
}

test("same-operation concurrent draft returns a receipt or pending state for both callers", async () => {
  const s = await ready(),
    op = operation(s);
  synchronizeFirstTwoLoads(s.intakeId);
  const results = await Promise.allSettled([
    service.draft(principal(), op),
    service.draft(principal(), op),
  ]);
  console.log(
    "AUDIT same-draft",
    JSON.stringify({
      results: fulfilled(results),
      calls,
      operationState: (
        await repo.operation(aliceId, "/intake/draft", op.operationId)
      )?.state,
    }),
  );
  assert.equal(
    results.filter((r) => r.status === "rejected").length,
    0,
    "an identical in-flight operation must not be reported as a revision conflict",
  );
  assert.equal(calls, 1);
});

test("same-operation concurrent cancel returns the original cancellation receipt to both callers", async () => {
  const s = await ready(),
    op = operation(s);
  synchronizeFirstTwoLoads(s.intakeId);
  const results = await Promise.allSettled([
    service.cancel(principal(), op),
    service.cancel(principal(), op),
  ]);
  console.log(
    "AUDIT same-cancel",
    JSON.stringify({
      results: fulfilled(results),
      current: (await repo.load(s.intakeId)).status.state,
    }),
  );
  assert.equal(results.filter((r) => r.status === "rejected").length, 0);
  assert.deepEqual(results[0].value, results[1].value);
});

test("same-operation concurrent resume returns the original resume receipt to both callers", async () => {
  const cancelled = await service.cancel(principal(), operation(await ready()));
  const op = operation(cancelled);
  synchronizeFirstTwoLoads(cancelled.intakeId);
  const results = await Promise.allSettled([
    service.resume(principal(), op),
    service.resume(principal(), op),
  ]);
  console.log(
    "AUDIT same-resume",
    JSON.stringify({
      results: fulfilled(results),
      current: (await repo.load(cancelled.intakeId)).status.state,
    }),
  );
  assert.equal(results.filter((r) => r.status === "rejected").length, 0);
  assert.deepEqual(results[0].value, results[1].value);
});

test("resuming a cancelled intake cannot exceed the twenty-pending-intake bound", async () => {
  const cancelled = await service.cancel(principal(), operation(await ready()));
  for (let i = 0; i < 20; i++) await upload();
  const before = await repo.usage(aliceId, "2026-10-13", FIXTURE_NOW);
  let result, error;
  try {
    result = await service.resume(principal(), operation(cancelled));
  } catch (e) {
    error = e;
  }
  const after = await repo.usage(aliceId, "2026-10-13", FIXTURE_NOW);
  console.log(
    "AUDIT capacity-resume",
    JSON.stringify({
      before,
      after,
      resultState: result?.state,
      errorCode: error?.code,
    }),
  );
  assert.ok(
    error,
    "the resume that would create a twenty-first pending intake must be rejected atomically",
  );
  assert.equal(error.code, "INVALID_INPUT");
  assert.equal(error.status, 413);
  assert.equal(error.retryable, false);
  assert.equal(after.active, 20);
  assert.deepEqual(
    await service.status(principal(), cancelled.intakeId),
    cancelled,
  );
});

async function cancelled() {
  return service.cancel(principal(), operation(await ready()));
}
async function fill(count) {
  for (let i = 0; i < count; i++) await upload();
}
async function active() {
  return (await repo.usage(aliceId, "2026-10-13", FIXTURE_NOW)).active;
}
async function operationCount(route, id) {
  return (
    await d1
      .prepare(
        "SELECT count(*) n FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=?",
      )
      .bind(aliceId, route, id)
      .first()
  ).n;
}
function quotaLoser(result) {
  assert.equal(result.status, "rejected");
  assert.equal(result.reason.code, "INVALID_INPUT");
  assert.equal(result.reason.status, 413);
  assert.equal(result.reason.retryable, false);
}
function waitGate() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
// Pause at the local repository methods, before their real D1/SQLite batches.
// Both services finish their reads first; transactional guards select the
// winner. Remote Miniflare proxies cannot serve as mutable scheduling hooks.
function orderTwoMutations(firstKind) {
  const change = repo.change.bind(repo),
    create = repo.create.bind(repo),
    both = waitGate(),
    firstDone = waitGate();
  let arrivals = 0;
  const scheduled = async (kind, write) => {
    if (arrivals >= 2) return write();
    const index = arrivals++;
    if (arrivals === 2) both.release();
    await both.promise;
    if (firstKind ? kind !== firstKind : index === 1) await firstDone.promise;
    try {
      return await write();
    } finally {
      if (firstKind ? kind === firstKind : index === 0) firstDone.release();
    }
  };
  repo.change = (...args) => scheduled("resume", () => change(...args));
  repo.create = (...args) => scheduled("upload", () => create(...args));
}

test("full capacity rejects a failed intake resume without changing its row or operation", async () => {
  const uploaded = await upload(),
    record = await repo.load(uploaded.intakeId);
  const failed = structuredClone(record);
  failed.status.state = "failed";
  failed.status.revision = crypto.randomUUID();
  failed.status.failure = { code: "INVALID_INPUT", retryable: false };
  assert.equal(await repo.change(record, failed), true);
  await fill(20);
  const op = operation(failed.status),
    beforeDispatches = dispatches;
  await assert.rejects(service.resume(principal(), op), {
    code: "INVALID_INPUT",
    status: 413,
    retryable: false,
  });
  assert.deepEqual(await repo.load(uploaded.intakeId), failed);
  assert.equal(await operationCount("/intake/resume", op.operationId), 0);
  assert.equal(await active(), 20);
  assert.equal(dispatches, beforeDispatches);
});

test("two distinct resumes compete atomically for the last active slot", async () => {
  const a = await cancelled(),
    b = await cancelled(),
    inputs = [operation(a), operation(b)];
  await fill(19);
  orderTwoMutations();
  const results = await Promise.allSettled(
    inputs.map((input) => service.resume(principal(), input)),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(await active(), 20);
  for (const [i, result] of results.entries()) {
    if (result.status === "fulfilled") {
      assert.equal(result.value.state, "validating");
      assert.equal(
        await operationCount("/intake/resume", inputs[i].operationId),
        1,
      );
    } else {
      quotaLoser(result);
      assert.deepEqual(
        await service.status(principal(), inputs[i].intakeId),
        [a, b][i],
      );
      assert.equal(
        await operationCount("/intake/resume", inputs[i].operationId),
        0,
      );
    }
  }
});

for (const firstKind of ["resume", "upload"]) {
  test(`resume and upload share the last slot when ${firstKind} commits first`, async () => {
    const old = await cancelled(),
      input = operation(old);
    await fill(19);
    const objectCount = storage.objects.size,
      beforeDispatches = dispatches;
    orderTwoMutations(firstKind);
    const results = await Promise.allSettled([
      service.resume(principal(), input),
      upload(),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(await active(), 20);
    const winner = firstKind === "resume" ? 0 : 1,
      loser = 1 - winner;
    assert.equal(results[winner].status, "fulfilled");
    if (loser === 0) quotaLoser(results[loser]);
    else {
      assert.equal(results[loser].status, "rejected");
      assert.equal(results[loser].reason.code, "USAGE_LIMIT");
      assert.equal(results[loser].reason.status, 429);
      assert.equal(results[loser].reason.retryable, false);
      assert.deepEqual(results[loser].reason.diagnostic, {
        reason: "ACTIVE_INTAKES",
        stage: "after_write_failure",
      });
    }
    assert.equal(storage.objects.size, objectCount + (winner === 1 ? 1 : 0));
    assert.equal(dispatches, beforeDispatches + 1);
    if (loser === 0) {
      assert.deepEqual(await service.status(principal(), old.intakeId), old);
      assert.equal(
        await operationCount("/intake/resume", input.operationId),
        0,
      );
    }
  });
}

test("identical resumes take one last slot and replay before the full-capacity refusal", async () => {
  const old = await cancelled(),
    input = operation(old);
  await fill(19);
  synchronizeFirstTwoLoads(old.intakeId);
  const beforeDispatches = dispatches,
    results = await Promise.all([
      service.resume(principal(), input),
      service.resume(principal(), input),
    ]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(await active(), 20);
  assert.equal(await operationCount("/intake/resume", input.operationId), 1);
  assert.equal(dispatches, beforeDispatches + 1);
  assert.deepEqual(await service.resume(principal(), input), results[0]);
  assert.equal(dispatches, beforeDispatches + 1);
});

test("a concurrent draft claim loser returns verified pending status and never calls a second provider", async () => {
  const s = await ready(),
    input = operation(s),
    called = waitGate(),
    finish = waitGate();
  provider.classify = async () => {
    calls++;
    called.release();
    await finish.promise;
    return draft();
  };
  synchronizeFirstTwoLoads(s.intakeId);
  const requests = [
    service.draft(principal(), input),
    service.draft(principal(), input),
  ];
  await called.promise;
  try {
    const pending = await Promise.race(requests);
    assert.equal(pending.modelJob.state, "running");
    assert.equal(pending.modelJob.operationId, input.operationId);
    assert.equal(pending.modelJob.revision, pending.revision);
    assert.equal(pending.modelJob.attempt, pending.attempt);
    assert.equal(pending.draft, null);
    assert.equal(calls, 1);
  } finally {
    finish.release();
    await Promise.allSettled(requests);
  }
  const complete = await service.draft(principal(), input);
  assert.equal(complete.modelJob.state, "complete");
  assert.deepEqual(await service.draft(principal(), input), complete);
  assert.equal(calls, 1);
});

// The operation read captured null before the winner committed, but returns
// that snapshot afterwards. This covers the pre-CAS stale-revision window too.
for (const action of ["draft", "cancel", "resume"]) {
  test(`${action} replays when its first empty operation read arrives after the winner`, async () => {
    const s = action === "resume" ? await cancelled() : await ready(),
      input = operation(s),
      captured = waitGate(),
      release = waitGate(),
      lookup = repo.operation.bind(repo);
    let held = false;
    repo.operation = async (...args) => {
      const value = await lookup(...args);
      if (
        !held &&
        args[1] === `/intake/${action}` &&
        args[2] === input.operationId
      ) {
        held = true;
        captured.release();
        await release.promise;
      }
      return value;
    };
    const late = service[action](principal(), input);
    await captured.promise;
    let winner;
    try {
      winner = await service[action](principal(), input);
    } finally {
      release.release();
    }
    assert.deepEqual(await late, winner);
    assert.equal(calls, action === "draft" ? 1 : 0);
  });
}

for (const action of ["draft", "cancel", "resume"]) {
  test(`${action} keeps distinct-operation revision conflicts explicit`, async () => {
    const s = action === "resume" ? await cancelled() : await ready(),
      a = operation(s),
      b = operation(s);
    synchronizeFirstTwoLoads(s.intakeId);
    const results = await Promise.allSettled([
      service[action](principal(), a),
      service[action](principal(), b),
    ]);
    if (action === "cancel") {
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
      assert.ok(
        results.every(
          (result) =>
            result.status === "fulfilled" && result.value.state === "cancelled",
        ),
      );
      assert.equal(calls, 0);
      return;
    }
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    const loser = results.findIndex((r) => r.status === "rejected");
    assert.equal(results[loser].reason.code, "REVISION_CONFLICT");
    assert.equal(results[loser].reason.status, 409);
    assert.equal(
      await operationCount(`/intake/${action}`, [a, b][loser].operationId),
      0,
    );
    assert.equal(calls, action === "draft" ? 1 : 0);
  });
  test(`${action} rejects concurrent changed payload under the same operation ID`, async () => {
    const first = action === "resume" ? await cancelled() : await ready(),
      second = action === "resume" ? await cancelled() : await ready(),
      a = operation(first),
      b = { ...operation(second), operationId: a.operationId };
    orderTwoMutations();
    const results = await Promise.allSettled([
      service[action](principal(), a),
      service[action](principal(), b),
    ]);
    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[1].status, "rejected");
    assert.equal(results[1].reason.code, "IDEMPOTENCY_CONFLICT");
    assert.equal(results[1].reason.status, 409);
    await assert.rejects(service[action](principal(), b), {
      code: "IDEMPOTENCY_CONFLICT",
      status: 409,
    });
    assert.deepEqual(
      await service.status(principal(), second.intakeId),
      second,
    );
    assert.equal(calls, action === "draft" ? 1 : 0);
  });
}

test("completed replay validates the stored original receipt and operation intake link", async () => {
  const s = await ready(),
    input = operation(s),
    saved = await service.cancel(principal(), input),
    bad = structuredClone(saved);
  bad.receipt.serverSha256 = "0".repeat(64);
  await d1
    .prepare(
      "UPDATE material_intake_operations SET receipt=? WHERE actor_id=? AND route=? AND operation_id=?",
    )
    .bind(JSON.stringify(bad), aliceId, "/intake/cancel", input.operationId)
    .run();
  await assert.rejects(service.cancel(principal(), input), {
    code: "UNAVAILABLE",
  });
  await d1
    .prepare(
      "UPDATE material_intake_operations SET receipt=?,intake_id=? WHERE actor_id=? AND route=? AND operation_id=?",
    )
    .bind(
      JSON.stringify(saved),
      crypto.randomUUID(),
      aliceId,
      "/intake/cancel",
      input.operationId,
    )
    .run();
  await assert.rejects(service.cancel(principal(), input), {
    code: "UNAVAILABLE",
  });
  assert.deepEqual(await service.status(principal(), s.intakeId), saved);
});

test("explicit 422 confirmation rejection stays before all formal writes", async () => {
  const s = await ready(),
    input = {
      ...operation(s),
      draftRevision: s.revision,
      classification: { ...draft(false).classification, title: "   " },
      tasks: [],
    };
  await assert.rejects(service.confirm(principal(), input), {
    code: "INVALID_INPUT",
    status: 422,
    retryable: false,
  });
  assert.equal(await operationCount("/intake/confirm", input.operationId), 0);
  assert.equal(
    (await d1.prepare("SELECT count(*) n FROM material_versions").first()).n,
    0,
  );
  assert.deepEqual(await service.status(principal(), s.intakeId), s);
  assert.equal(storage.objects.size, 1);
  assert.equal(calls, 0);
});
