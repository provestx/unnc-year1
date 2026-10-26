import test from "node:test";
import assert from "node:assert/strict";
import {
  recoveryFixture,
  operation,
} from "./fixtures/legacy-recovery-fixture.mjs";
import { ALICE } from "./fixtures/stage2-runtime-fixture.mjs";

test("legacy saved draft confirms and replays after response loss without another model call or settlement", async (t) => {
  const f = await recoveryFixture(t),
    counts = { ...f.counters },
    fees = await f.fees();
  let lost = true;
  const inputs = [];
  const client = f.api.createIntakeClient({
    accountId: ALICE,
    csrfToken: await f.api.tokenHash("csrf:" + f.tokens.get(ALICE)),
    async fetch(url, init = {}) {
      const options =
        init.method === "POST"
          ? { method: "POST", input: JSON.parse(init.body) }
          : {};
      const request = await f.request(ALICE, url, options);
      // Preserve the actual client's format negotiation and CSRF headers;
      // dropping them would make the server return the legacy receipt shape.
      for (const [name, value] of new Headers(init.headers))
        request.headers.set(name, value);
      const response = await f.api.cloudRequest(request, f.env);
      if (url.endsWith("/confirm")) {
        inputs.push(options.input);
        if (lost && response.ok) {
          lost = false;
          throw TypeError("Synthetic lost confirmation response");
        }
      }
      return response;
    },
  });
  const session = new f.api.IntakeSession(client, {
    accountId: ALICE,
    courses: [f.course],
  });
  await session.load(f.draftedStatus.intakeId);
  await assert.rejects(session.confirm(), { code: "NETWORK_ERROR" });
  const pending = structuredClone(session.pendingConfirmation);
  const receipt = await session.confirm();
  assert.equal(receipt.saved, true);
  assert.deepEqual(inputs[0], inputs[1]);
  assert.deepEqual(inputs[0], pending);
  assert.equal((await f.status(f.draftedStatus.intakeId)).state, "committed");
  assert.equal(f.counters.models, counts.models);
  assert.equal(f.counters.parsers, counts.parsers);
  assert.deepEqual(await f.fees(), fees);
  assert.equal(
    (await f.read(f.draftedStatus.intakeId)).draft.value.classification.title,
    "Synthetic material",
  );
});

test("UNKNOWN reads do not resend; explicit cancellation preserves original bytes, uncertainty and fees", async (t) => {
  const f = await recoveryFixture(t),
    fees = await f.fees(),
    counts = { ...f.counters },
    old = await f.read(f.unknownStatus.intakeId),
    original = Uint8Array.from(f.objects.get(old.original.privateStorageKey));
  for (let index = 0; index < 3; index++) {
    const status = await f.status(old.status.intakeId);
    assert.equal(status.modelJob.operationId, old.status.modelJob.operationId);
    assert.equal(status.modelJob.state, "unknown");
  }
  const input = operation(old.status);
  const first = await f.success(
    await f.call(ALICE, "/intake/cancel", { method: "POST", input }),
  );
  const replay = await f.success(
    await f.call(ALICE, "/intake/cancel", { method: "POST", input }),
  );
  assert.deepEqual(replay, first);
  assert.equal(first.state, "cancelled");
  assert.equal(first.modelJob.state, "unknown");
  assert.equal(first.modelJob.operationId, old.status.modelJob.operationId);
  assert.deepEqual(await f.fees(), fees);
  assert.deepEqual(f.objects.get(old.original.privateStorageKey), original);
  assert.equal(f.counters.models, counts.models);
  assert.equal(f.counters.parsers, counts.parsers);
  assert.equal(
    (
      await f.call(ALICE, "/intake/resume", {
        method: "POST",
        input: operation(first),
      })
    ).status,
    409,
  );
});

test("a concurrent completed draft wins against stale cancellation and remains available for confirmation", async (t) => {
  const f = await recoveryFixture(t),
    old = await f.read(f.unknownStatus.intakeId),
    completed = structuredClone(await f.read(f.draftedStatus.intakeId));
  const next = structuredClone(old);
  next.status.revision = crypto.randomUUID();
  next.status.modelJob = {
    ...old.status.modelJob,
    state: "complete",
    revision: next.status.revision,
  };
  next.status.failure = null;
  next.draft = completed.draft;
  next.status.draft = completed.status.draft;
  await f.save(next);
  const before = await f.read(next.status.intakeId),
    fees = await f.fees();
  assert.equal(
    (
      await f.call(ALICE, "/intake/cancel", {
        method: "POST",
        input: operation(old.status),
      })
    ).status,
    409,
  );
  assert.deepEqual(await f.read(next.status.intakeId), before);
  assert.deepEqual(await f.fees(), fees);
});

test("unarchived review entries distinguish cancellable saved drafts from unknown recognition without another dispatch", async (t) => {
  const f = await recoveryFixture(t);
  const counts = { ...f.counters },
    fees = await f.fees();
  const drafted = await f.client.metadata(f.draftedStatus.intakeId);
  const unknown = await f.client.metadata(f.unknownStatus.intakeId);
  assert.equal(drafted.state, "awaiting_confirmation");
  assert.equal(drafted.hasMaterial, false);
  assert.equal(drafted.hasDraft, true);
  assert.equal(f.api.canCancelLegacyIntake(drafted), true);
  assert.equal(unknown.hasMaterial, false);
  assert.equal(unknown.modelState, "unknown");
  assert.equal(f.api.canCancelLegacyIntake(unknown), false);
  // Reading a pending upload is metadata recovery, not recognition of a file
  // to obtain another person's reading rights, and sends no new model request.
  const original = await f.read(unknown.intakeId);
  await f.client.metadata(unknown.intakeId);
  assert.deepEqual(await f.read(unknown.intakeId), original);
  assert.equal(f.counters.models, counts.models);
  assert.equal(f.counters.parsers, counts.parsers);
  assert.deepEqual(await f.fees(), fees);
});
