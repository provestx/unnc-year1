// Actual public handler, A+B services, generated PDF, isolated storage and D1.
// The only model is an explicitly synthetic provider; no external paid calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import {
  syntheticProvider,
  officeSample,
  screenshotPng,
  textPdf,
} from "./fixtures/stage2-dataset.mjs";

test("actual shared readers require exact committed uploads, reuse existing verified initial questions and reject altered clean bytes", async (t) => {
  const api = await stage2Api(t);
  const proofs = new Map();
  const questionSets = new Map();
  let cleaningCalls = 0;
  const cleanBytes = textPdf("SYNTHETIC_INDEPENDENT_TRUSTED_BASE");
  const cleanHash = await api.bytesHash(cleanBytes);
  const excerptHash = await api.bytesHash(
    new TextEncoder().encode("SYNTHETIC_INDEPENDENT_TRUSTED_BASE"),
  );
  const adapters = {
    async prepareClean(version) {
      cleaningCalls++;
      const cleanRef = `clean/${version.materialVersionId}/${version.revision}/1/${cleanHash}`;
      return {
        manifest: {
          materialVersionId: version.materialVersionId,
          revision: version.revision,
          sanitizerVersion: "synthetic-independent-proof-only",
          state: "ready",
          pages: [{ page: 1, state: "verified", cleanRef, reason: null }],
        },
        artifacts: [
          { page: 1, cleanRef, bytes: cleanBytes, sha256: cleanHash },
        ],
      };
    },
    async initialCandidates(version) {
      if (questionSets.has(version.materialVersionId))
        return questionSets.get(version.materialVersionId);
      const existing = {
        setId: crypto.randomUUID(),
        materialVersionId: version.materialVersionId,
        revision: "synthetic-existing-1",
        provenance: "existing_verified",
        questions: [
          {
            questionId: "synthetic-q1",
            prompt: "What does the verified synthetic source say?",
            sources: [{ page: 1, excerptHash, unit: "page" }],
          },
        ],
      };
      proofs.set(version.materialVersionId, {
        materialVersionId: version.materialVersionId,
        manifestRevision: version.revision,
        questionSetSha256: await api.requestHash(existing),
        pages: [
          {
            materialVersionId: version.materialVersionId,
            manifestRevision: version.revision,
            page: 1,
            cleanPageSha256: cleanHash,
            excerptHashes: [excerptHash],
          },
        ],
      });
      const result = [
        {
          ...existing,
          setId: crypto.randomUUID(),
          provenance: "generated_verified",
        },
        existing,
      ];
      questionSets.set(version.materialVersionId, result);
      return result;
    },
    initialEvidence: api.questionEvidenceVerifier(
      async (id) => proofs.get(id) ?? null,
    ),
  };
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    materialAdapters: adapters,
    async beforeRuntime({ DB }) {
      for (const name of [
        "0009-private-learning.sql",
        "0010-owner-material-lifecycle.sql",
      ])
        for (const sql of stage3SchemaPlan(name).statements)
          await DB.prepare(sql).run();
    },
    extendModules(ports, options, { DB }) {
      // Exercise the same lifecycle guard enabled by production assembly.
      return api.createStage2Modules(DB, ports, {
        ...options,
        materialLifecycle: true,
      });
    },
  });
  const status = await f.upload();
  const response = await f.call(ALICE, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(status),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const receipt = await response.json();
  const version = receipt.materialVersionId;
  const eligibilityInput = {
    contractVersion: "unnc-stage2-v1",
    materialVersionId: version,
  };
  const eligible = await (
    await f.call(ALICE, "/materials/eligibility", {
      method: "POST",
      input: eligibilityInput,
    })
  ).json();
  assert.equal(eligible.eligible, true);
  assert.equal(eligible.initialQuestions, "ready");
  assert.deepEqual(eligible.availablePages, [1]);
  const clean = await f.call(
    ALICE,
    `/materials/clean-page?materialVersionId=${version}&page=1`,
  );
  assert.equal(clean.status, 200);
  assert.deepEqual(new Uint8Array(await clean.arrayBuffer()), cleanBytes);
  const initial = await (
    await f.call(
      ALICE,
      "/materials/initial-questions?materialVersionId=" + version,
    )
  ).json();
  assert.equal(initial.provenance, "existing_verified");
  assert.equal("answer" in initial.questions[0], false);
  assert.deepEqual(
    JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_initial_questions WHERE version_id=? AND revision=?",
        )
          .bind(version, initial.revision)
          .first()
      ).payload,
    ),
    initial,
  );
  await f.run(
    "UPDATE material_versions SET payload=json_set(payload,'$.initial',NULL) WHERE version_id=?",
    version,
  );
  assert.deepEqual(
    await (
      await f.call(
        ALICE,
        "/materials/initial-questions?materialVersionId=" + version,
      )
    ).json(),
    initial,
  );
  const denied = await (
    await f.call(BOB, "/materials/eligibility", {
      method: "POST",
      input: eligibilityInput,
    })
  ).json();
  assert.equal(denied.eligible, false);
  assert.deepEqual(denied.availablePages, []);
  for (const path of [
    `/materials/clean-page?materialVersionId=${version}&page=1`,
    `/materials/initial-questions?materialVersionId=${version}`,
  ]) {
    const refused = await f.call(BOB, path);
    assert.equal(refused.status, 403, path);
    assert.equal((await refused.json()).error.code, "UPLOAD_REQUIRED");
  }
  const other = await f.upload(BOB);
  const saved = await f.call(BOB, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(other),
  });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal((await saved.json()).materialVersionId, version);
  assert.equal(cleaningCalls, 1);
  assert.deepEqual(
    await (
      await f.call(
        BOB,
        "/materials/initial-questions?materialVersionId=" + version,
      )
    ).json(),
    initial,
  );
  assert.equal(
    (
      await f.call(
        BOB,
        `/materials/clean-page?materialVersionId=${version}&page=1`,
      )
    ).status,
    200,
  );
  const stored = JSON.parse(
    (await f.DB.prepare("SELECT payload FROM material_versions").first())
      .payload,
  );
  await f.storage.put(
    stored.manifest.pages[0].cleanRef,
    textPdf("SYNTHETIC_PRIVATE_NOTES_MUST_NEVER_FALLBACK"),
  );
  const failed = await f.call(
    ALICE,
    `/materials/clean-page?materialVersionId=${version}&page=1`,
  );
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /PRIVATE_NOTES/);
  stored.manifest.state = "failed";
  stored.manifest.pages[0] = {
    page: 1,
    state: "failed",
    cleanRef: status.receipt.originalId,
    reason: "bad fallback",
  };
  stored.version.canonicalSha256 = null;
  await f.run(
    "UPDATE material_versions SET payload=? WHERE version_id=?",
    JSON.stringify(stored),
    version,
  );
  assert.equal(
    (
      await f.call(
        ALICE,
        `/materials/clean-page?materialVersionId=${version}&page=1`,
      )
    ).status,
    503,
  );
});

const operation = (status) => ({
  contractVersion: "unnc-stage2-v1",
  operationId: crypto.randomUUID(),
  intakeId: status.intakeId,
  expectedRevision: status.revision,
});
const statusOf = async (f, id) =>
  (await f.call(ALICE, "/intake/status?intakeId=" + id)).json();

test("queue consumer acknowledges invalid/stale messages and requests bounded retry when runtime is unavailable", async (t) => {
  const f = await runtimeFixture(t);
  const staged = await f.stage();
  const job = f.jobs[0];
  await f.flush();
  let acks = 0;
  const retries = [];
  const message = (body) => ({
    body,
    ack() {
      acks++;
    },
    retry(value) {
      retries.push(value);
    },
  });
  await f.api.consumeStage2ParseBatch(
    {
      messages: [
        message({ ...job, privateStorageKey: "SYNTHETIC_MUST_NOT_BE_A_JOB" }),
        message(job),
      ],
    },
    f.env,
  );
  assert.equal(acks, 2);
  assert.deepEqual(retries, []);
  const disabled = await runtimeFixture(t, { enabled: false });
  await disabled.api.consumeStage2ParseBatch(
    {
      messages: [
        message({
          kind: "parse",
          intakeId: staged.intakeId,
          revision: staged.revision,
          attempt: staged.attempt,
        }),
      ],
    },
    disabled.env,
  );
  assert.deepEqual(retries, [{ delaySeconds: 60 }]);
});

test("D1: concurrent different owners confirming identical bytes create one shared version/contributor and isolated tasks", async (t) => {
  const f = await runtimeFixture(t, { runtime: "D1" });
  const alice = await f.upload();
  const bob = await f.upload(BOB);
  const replies = await Promise.all(
    [
      [ALICE, alice],
      [BOB, bob],
    ].map(([actor, status]) =>
      f.call(actor, "/intake/confirm", {
        method: "POST",
        input: f.confirmation(status),
      }),
    ),
  );
  const receipts = [];
  for (const reply of replies) {
    assert.equal(reply.status, 200, await reply.clone().text());
    receipts.push(await reply.json());
  }
  assert.equal(receipts[0].materialVersionId, receipts[1].materialVersionId);
  assert.deepEqual(receipts[0].contributor, receipts[1].contributor);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_contributors").first())
      .n,
    1,
  );
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_versions").first()).n,
    1,
  );
  for (const actor of [ALICE, BOB]) {
    const own = await (await f.call(actor, "/api/local/data")).json();
    assert.equal(own.tasks.length, 1);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT owner_id FROM account_task_content WHERE task_key=?",
        )
          .bind(own.tasks[0].id)
          .first()
      ).owner_id,
      actor,
    );
  }
});

test("D1: a winner between B receipt lookup and native A prepare returns that exact immutable receipt", async (t) => {
  let entered, release;
  const started = new Promise((r) => {
    entered = r;
  });
  const gate = new Promise((r) => {
    release = r;
  });
  let calls = 0;
  const f = await runtimeFixture(t, {
    runtime: "D1",
    async beforeTaskPrepare() {
      if (++calls === 1) {
        entered();
        await gate;
      }
    },
  });
  const status = await f.upload();
  const input = f.confirmation(status);
  const loser = f.call(ALICE, "/intake/confirm", { method: "POST", input });
  await started;
  try {
    const winner = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
    });
    assert.equal(winner.status, 200, await winner.clone().text());
    const receipt = await winner.json();
    release();
    const result = await loser;
    assert.equal(result.status, 200, await result.clone().text());
    assert.deepEqual(await result.json(), receipt);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_task_content",
        ).first()
      ).n,
      1,
    );
  } finally {
    release();
    await loser;
  }
});

test("request-local background errors log the failed phase without private exception fields or model retries", async (t) => {
  for (const phase of ["parse", "draft"]) {
    await t.test(phase, async (t) => {
      let calls = 0;
      const f = await runtimeFixture(t, {
        runtime: "SQLite",
        provider: {
          ...syntheticProvider,
          async classify(input) {
            calls++;
            return syntheticProvider.classify(input);
          },
        },
      });
      const process = f.instance.process;
      f.instance.process = async (job) => {
        if (job.kind === phase)
          throw Object.assign(new Error("PRIVATE_SOURCE_AND_PROVIDER_DETAIL"), {
            username: "PRIVATE_USER",
            credential: "PRIVATE_CREDENTIAL",
            toJSON() {
              assert.fail("Private errors must never be serialized");
            },
          });
        return process(job);
      };
      const form = new FormData();
      form.set("contractVersion", "unnc-stage2-v1");
      form.set("operationId", crypto.randomUUID());
      form.set("filename", "synthetic.pdf");
      form.set("file", new Blob([textPdf()]), "synthetic.pdf");
      const logs = [],
        pending = [];
      const original = console.error;
      console.error = (line) => logs.push(JSON.parse(line));
      let staged;
      try {
        const response = await f.api.cloudRequest(
          await f.request(ALICE, "/intake/upload", { method: "POST", form }),
          f.env,
          (work) => pending.push(work),
        );
        assert.equal(response.status, 200);
        staged = await response.json();
        await Promise.all(pending);
      } finally {
        console.error = original;
      }
      assert.deepEqual(logs, [
        {
          step: `intake_${phase}`,
          code: "UNAVAILABLE",
          intakeId: staged.intakeId,
        },
      ]);
      assert.equal(JSON.stringify(logs).includes("PRIVATE"), false);
      assert.equal(calls, 0);
      const status = await statusOf(f, staged.intakeId);
      assert.equal(
        status.state,
        phase === "parse" ? "staged" : "awaiting_confirmation",
      );
      assert.equal(status.draft, null);
    });
  }
});
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: simultaneous confirmation retries and duplicate uploader yield one version and first contributor`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const status = await f.upload();
    const input = f.confirmation(status);
    const replies = await Promise.all(
      [1, 2].map(() =>
        f.call(ALICE, "/intake/confirm", { method: "POST", input }),
      ),
    );
    assert.ok(replies.some((r) => r.status === 200));
    assert.ok(
      replies.every((r) => [200, 409].includes(r.status)),
      await Promise.all(replies.map((r) => r.clone().text())),
    );
    const receipt = await (
      await f.call(ALICE, "/intake/confirm", { method: "POST", input })
    ).json();
    const conflict = structuredClone(input);
    conflict.tasks[0].title = "Changed after receipt";
    assert.equal(
      (
        await f.call(ALICE, "/intake/confirm", {
          method: "POST",
          input: conflict,
        })
      ).status,
      409,
    );
    const duplicate = await f.upload(BOB);
    const other = await f.call(BOB, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(duplicate),
    });
    assert.equal(other.status, 200, await other.clone().text());
    const second = await other.json();
    assert.equal(second.materialVersionId, receipt.materialVersionId);
    assert.deepEqual(second.contributor, {
      accountId: ALICE,
      displayName: "Alice_Demo",
    });
    for (const [table, n] of [
      ["material_versions", 1],
      ["material_contributors", 1],
      ["material_task_links", 2],
    ])
      assert.equal(
        (await f.DB.prepare("SELECT count(*) n FROM " + table).first()).n,
        n,
      );
    assert.equal(
      (
        await f.call(
          BOB,
          "/materials/original?originalId=" + status.receipt.originalId,
        )
      ).status,
      404,
    );
    assert.equal(
      (await (await f.call(BOB, "/api/local/data")).json()).tasks.length,
      1,
    );
  });
  test(`${runtime}: cancel fences stale queue, replay stays idempotent, resume reparses and queues draft`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const staged = await f.stage();
    const oldJob = f.jobs.shift();
    const input = operation(staged);
    const response = await f.call(ALICE, "/intake/cancel", {
      method: "POST",
      input,
    });
    assert.equal(response.status, 200);
    const cancelled = await response.json();
    assert.equal(cancelled.state, "cancelled");
    assert.deepEqual(
      await (
        await f.call(ALICE, "/intake/cancel", { method: "POST", input })
      ).json(),
      cancelled,
    );
    assert.equal(await f.instance.process(oldJob), false);
    const resume = await f.call(ALICE, "/intake/resume", {
      method: "POST",
      input: operation(cancelled),
    });
    assert.equal(resume.status, 200);
    await f.flush();
    const status = await statusOf(f, staged.intakeId);
    assert.equal(status.state, "awaiting_confirmation");
    assert.equal(status.modelJob.state, "complete");
    assert.ok(status.draft);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      0,
    );
  });
  test(`${runtime}: durable outbox recovers lost parse and draft delivery without creating formal tasks`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const staged = await f.stage();
    f.jobs.length = 0;
    await f.instance.reconcile(false);
    assert.equal(f.jobs[0].kind, "parse");
    await f.instance.process(f.jobs.shift());
    assert.equal(f.jobs[0].kind, "draft");
    f.jobs.length = 0;
    await f.instance.reconcile(false);
    assert.equal(f.jobs[0].kind, "draft");
    await f.flush();
    const status = await statusOf(f, staged.intakeId);
    assert.ok(status.draft);
    assert.equal(status.modelJob.state, "complete");
    await f.instance.reconcile(false);
    assert.equal(f.jobs.length, 0);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_task_content",
        ).first()
      ).n,
      0,
    );
  });
  test(`${runtime}: request-local waitUntil completes this upload and resume without a queue or duplicate model calls`, async (t) => {
    let calls = 0;
    const f = await runtimeFixture(t, {
      runtime,
      provider: {
        ...syntheticProvider,
        async classify(input) {
          calls++;
          return syntheticProvider.classify(input);
        },
      },
      extendModules(ports, options, { api, DB }) {
        return api.createStage2Modules(DB, ports, {
          ...options,
          dispatcher: { async enqueue() {} },
          async enqueueWork() {},
        });
      },
    });
    const other = await f.stage(BOB);
    await f.instance.process({
      kind: "parse",
      intakeId: other.intakeId,
      revision: other.revision,
      attempt: other.attempt,
    });
    const template = JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_intakes WHERE intake_id=?",
        )
          .bind(other.intakeId)
          .first()
      ).payload,
    );
    for (let i = 1; i < 100; i++) {
      const queued = structuredClone(template);
      queued.status.intakeId = crypto.randomUUID();
      queued.status.modelJob.operationId = crypto.randomUUID();
      queued.original.intakeId = queued.status.intakeId;
      await f.run(
        "INSERT INTO material_intakes(intake_id,owner_id,state,revision,attempt,retention_until,payload) VALUES(?,?,?,?,?,?,?)",
        queued.status.intakeId,
        queued.ownerId,
        queued.status.state,
        queued.status.revision,
        queued.status.attempt,
        queued.status.retentionUntil,
        JSON.stringify(queued),
      );
    }
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "synthetic.pdf");
    form.set("file", new Blob([textPdf()]), "synthetic.pdf");
    const pending = [];
    const send = async (route, options, throws = false) => {
      const response = await f.api.cloudRequest(
        await f.request(ALICE, route, options),
        f.env,
        (work) => {
          pending.push(work);
          if (throws) throw new Error("Synthetic waitUntil registration error");
        },
      );
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const staged = await send("/intake/upload", { method: "POST", form });
    assert.equal(staged.state, "staged");
    assert.equal(pending.length, 1);
    await Promise.all(pending.splice(0));
    let status = await statusOf(f, staged.intakeId);
    assert.equal(status.modelJob.state, "complete");
    assert.ok(status.draft);
    assert.equal(calls, 1);
    assert.equal(f.jobs.length, 0);
    assert.equal(
      (
        await (
          await f.call(BOB, "/intake/status?intakeId=" + other.intakeId)
        ).json()
      ).state,
      "awaiting_confirmation",
    );
    await send("/intake/upload", { method: "POST", form });
    await Promise.all(pending.splice(0));
    assert.equal(calls, 1);
    const cancelled = await (
      await f.call(ALICE, "/intake/cancel", {
        method: "POST",
        input: operation(status),
      })
    ).json();
    const resume = { method: "POST", input: operation(cancelled) };
    await send("/intake/resume", resume, true);
    await Promise.all(pending.splice(0));
    status = await statusOf(f, staged.intakeId);
    assert.equal(status.modelJob.state, "complete");
    assert.ok(status.draft);
    assert.equal(calls, 2);
    await send("/intake/resume", resume);
    await Promise.all(pending.splice(0));
    assert.equal(calls, 2);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_task_content",
        ).first()
      ).n,
      0,
    );
  });
  test(`${runtime}: immediate model failure preserves the upload and stored status; uncertain work is not retried`, async (t) => {
    let calls = 0;
    const f = await runtimeFixture(t, {
      runtime,
      provider: {
        ...syntheticProvider,
        async classify() {
          calls++;
          throw new Error("Synthetic model failure");
        },
      },
      extendModules(ports, options, { api, DB }) {
        return api.createStage2Modules(DB, ports, {
          ...options,
          dispatcher: { async enqueue() {} },
          async enqueueWork() {},
        });
      },
    });
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "synthetic.pdf");
    form.set("file", new Blob([textPdf()]), "synthetic.pdf");
    const pending = [];
    const request = await f.request(ALICE, "/intake/upload", {
      method: "POST",
      form,
    });
    const response = await f.api.cloudRequest(request, f.env, (work) =>
      pending.push(work),
    );
    assert.equal(response.status, 200);
    const staged = await response.json();
    await Promise.all(pending.splice(0));
    const status = await statusOf(f, staged.intakeId);
    assert.equal(status.state, "awaiting_confirmation");
    assert.equal(status.modelJob.state, "failed");
    assert.equal(status.failure.code, "UNSAFE_OUTPUT");
    assert.equal(status.draft, null);
    assert.equal(calls, 1);
    assert.ok(f.objects.size);
    await f.instance.reconcile(false);
    assert.equal(f.jobs.length, 0);
    assert.equal(calls, 1);
    // Synthetic stored uncertain outcome: this is not a live provider call.
    await f.run(
      "UPDATE material_intakes SET payload=json_set(payload,'$.status.modelJob.state','unknown') WHERE intake_id=?",
      staged.intakeId,
    );
    await f.instance.reconcile(false);
    const replay = await f.api.cloudRequest(
      await f.request(ALICE, "/intake/upload", { method: "POST", form }),
      f.env,
      (work) => pending.push(work),
    );
    assert.equal(replay.status, 200);
    await Promise.all(pending.splice(0));
    assert.equal(
      (await statusOf(f, staged.intakeId)).modelJob.state,
      "unknown",
    );
    assert.equal(calls, 1);
    assert.equal(f.jobs.length, 0);
  });
  test(`${runtime}: public upload -> queue -> edited draft -> atomic confirmation -> own projection`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const status = await f.upload();
    assert.equal(status.state, "awaiting_confirmation");
    assert.equal(status.modelJob.state, "complete");
    assert.ok(status.draft);
    const input = f.confirmation(status);
    input.tasks[0].title = "Edited synthetic task";
    const response = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
    });
    assert.equal(response.status, 200, await response.clone().text());
    const receipt = await response.json();
    assert.equal(receipt.saved, true);
    assert.match(receipt.taskIds[0], /^site_/);
    const replay = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
    });
    assert.deepEqual(await replay.json(), receipt);
    const own = await (await f.call(ALICE, "/api/local/data")).json();
    assert.equal(own.tasks[0].title, "Edited synthetic task");
    assert.equal(
      (await (await f.call(BOB, "/api/local/data")).json()).tasks.length,
      0,
    );
    assert.equal(
      (await f.call(BOB, "/intake/status?intakeId=" + status.intakeId)).status,
      404,
    );
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_task_links").first())
        .n,
      1,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_contributors",
        ).first()
      ).n,
      1,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT payload FROM workbench_snapshot WHERE id='personal'",
        ).first()
      ).payload,
      '{"marker":"SYNTHETIC_LEGACY_UNCHANGED"}',
    );
    const eligibility = await (
      await f.call(ALICE, "/materials/eligibility", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          materialVersionId: receipt.materialVersionId,
        },
      })
    ).json();
    assert.equal(eligibility.eligible, true);
    assert.equal(eligibility.availablePages.length, 0);
    assert.equal(
      (
        await f.call(
          ALICE,
          "/materials/clean-page?materialVersionId=" +
            receipt.materialVersionId +
            "&page=1",
        )
      ).status,
      503,
    );
  });
  test(`${runtime}: ignored A task write rolls back B version/receipt/contribution as one batch`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const status = await f.upload();
    await f.run(
      `CREATE TRIGGER synthetic_ignore_task BEFORE INSERT ON workbench_snapshot WHEN NEW.id='site-tasks:${ALICE}' BEGIN SELECT RAISE(IGNORE); END`,
    );
    const response = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(status),
    });
    assert.equal(response.status, 503);
    for (const table of [
      "material_versions",
      "material_contributors",
      "material_task_links",
      "account_task_content",
      "account_access_operations",
    ])
      assert.equal(
        (await f.DB.prepare("SELECT count(*) n FROM " + table).first()).n,
        0,
      );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT version_id FROM material_upload_receipts",
        ).first()
      ).version_id,
      null,
    );
    assert.equal(
      (await f.DB.prepare("SELECT state FROM material_intakes").first()).state,
      "awaiting_confirmation",
    );
  });
}

test("in-flight draft receives abort, late result cannot overwrite cancellation or populate tasks", async (t) => {
  let start;
  const started = new Promise((r) => {
    start = r;
  });
  let abort = false;
  const provider = {
    ...syntheticProvider,
    async classify(input) {
      start();
      await new Promise((resolve, reject) => {
        input.signal.addEventListener(
          "abort",
          () => {
            abort = true;
            reject(new Error("synthetic aborted"));
          },
          { once: true },
        );
      });
    },
  };
  const f = await runtimeFixture(t, { provider, parseTimeoutMs: 1000 });
  const staged = await f.stage();
  await f.instance.process(f.jobs.shift());
  const processing = f.instance.process(f.jobs.shift()).catch((e) => e);
  await started;
  const running = await statusOf(f, staged.intakeId);
  assert.equal(running.modelJob.state, "running");
  const response = await f.call(ALICE, "/intake/cancel", {
    method: "POST",
    input: operation(running),
  });
  assert.equal(response.status, 200);
  await processing;
  assert.equal(abort, true);
  const cancelled = await statusOf(f, staged.intakeId);
  assert.equal(cancelled.state, "cancelled");
  assert.equal(cancelled.modelJob.state, "cancelled");
  assert.equal(cancelled.draft, null);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM account_task_content").first())
      .n,
    0,
  );
});

test("default model remains disabled and public routes fail closed without explicitly registered runtime", async (t) => {
  const f = await runtimeFixture(t, { provider: undefined, enabled: false });
  assert.equal((await f.call(ALICE, "/me")).status, 503);
  const disabled = {
    provider: "deepseek",
    mode: "disabled",
    async classify() {
      throw new Error("must not send");
    },
  };
  const on = await runtimeFixture(t, { provider: disabled });
  const status = await on.upload();
  assert.equal(status.modelJob, undefined);
  assert.equal(status.draft, null);
  const response = await on.call(ALICE, "/intake/draft", {
    method: "POST",
    input: operation(status),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).failure.code, "MODEL_DISABLED");
});

test("public Office uploads produce exact document/slide evidence; screenshots fail closed without OCR", async (t) => {
  const f = await runtimeFixture(t);
  for (const [format, unit] of [
    ["docx", "document"],
    ["pptx", "slide"],
  ]) {
    const status = await f.upload(
      ALICE,
      officeSample(format),
      "synthetic." + format,
    );
    assert.equal(status.state, "awaiting_confirmation", JSON.stringify(status));
    assert.equal(status.document.sourceUnit, unit);
    assert.equal(status.document.unitCount, 1);
    assert.equal(status.draft.value.tasks[0].evidence[0].unit, unit);
    const result = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(status),
    });
    assert.equal(result.status, 200, await result.clone().text());
  }
  const image = await f.upload(ALICE, screenshotPng(), "synthetic.png");
  assert.equal(image.state, "failed");
  assert.equal(image.failure.code, "MODEL_DISABLED");
  assert.equal(image.draft, null);
  assert.equal(image.receipt, null);
});

test("model attempt recovery preserves unknown billing/reservation, refuses wrong operation and accepts one late verified settlement", async (t) => {
  const f = await runtimeFixture(t);
  const status = await f.upload();
  const row = await f.DB.prepare(
    "SELECT payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(status.intakeId)
    .first();
  const record = JSON.parse(row.payload);
  const operationId = crypto.randomUUID();
  record.workDeadline = new Date(Date.now() + 60000).toISOString();
  record.status.modelJob = {
    operationId,
    state: "running",
    revision: status.revision,
    attempt: status.attempt,
  };
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(record),
    status.intakeId,
  );
  const ledger = new f.api.D1DraftAttemptLedger(f.DB);
  const start = {
    attemptId: crypto.randomUUID(),
    intakeId: status.intakeId,
    operationId,
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: new Date().toISOString(),
    approvalId: "synthetic_approval_only",
    reservedCostMicros: 100,
  };
  await assert.rejects(
    ledger.begin({ ...start, operationId: crypto.randomUUID() }),
  );
  await ledger.begin(start);
  assert.deepEqual(await ledger.recoverPending(), []);
  await f.call(ALICE, "/intake/cancel", {
    method: "POST",
    input: operation(status),
  });
  assert.deepEqual(await ledger.recoverPending(true), [start.attemptId]);
  assert.equal(
    (await f.DB.prepare("SELECT state FROM material_model_calls").first())
      .state,
    "pending",
  );
  await ledger.recoverPending(false);
  const unknown = await f.DB.prepare(
    "SELECT state,payload FROM material_model_calls",
  ).first();
  assert.equal(unknown.state, "unknown");
  assert.deepEqual(JSON.parse(unknown.payload), start);
  const result = {
    ...start,
    finishedAt: new Date().toISOString(),
    durationMs: 50,
    outcome: "failed",
    code: "UNAVAILABLE",
    billing: "unknown",
    usage: null,
    providerRequestId: null,
  };
  await ledger.finish(result);
  await ledger.finish(result);
  assert.equal(
    (await f.DB.prepare("SELECT state FROM material_model_calls").first())
      .state,
    "complete",
  );
  await assert.rejects(ledger.finish({ ...result, durationMs: 51 }));
  assert.equal((await statusOf(f, status.intakeId)).state, "cancelled");
});
