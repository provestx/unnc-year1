import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { syntheticProvider } from "./fixtures/stage2-dataset.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const code = await stage2Api(
  { after },
  {
    additionalExports:
      'export * from "./cloud/learning/private-source.ts"; export * from "./cloud/learning/source.ts";',
  },
);
async function setup(t, runtime, learning = {}) {
  let identity, modules;
  const f = await runtimeFixture(t, {
    runtime,
    api: code,
    provider: {
      ...syntheticProvider,
      async classify(input) {
        const draft = await syntheticProvider.classify(input);
        return {
          ...draft,
          tasks: [],
          recallQuestions: [
            {
              prompt: "What does the synthetic source tell you to review?",
              sources: draft.classification.evidence,
            },
          ],
        };
      },
    },
    async beforeRuntime({ DB }) {
      for (const migration of [
        "0009-private-learning.sql",
        "0010-owner-material-lifecycle.sql",
      ])
        for (const sql of stage3SchemaPlan(migration).statements)
          await DB.prepare(sql).run();
    },
    extendModules(ports, options, { DB, api }) {
      identity = ports.identity;
      modules = api.createStage2Modules(DB, ports, {
        ...options,
        materialLifecycle: true,
        learning,
        privateLearningSource: api.createD1PrivateLearningSource(
          DB,
          options.storage,
          { materialLifecycle: true },
        ),
      });
      return modules;
    },
  });
  const ready = await f.upload(ALICE);
  const response = await f.call(ALICE, "/intake/confirm", {
    method: "POST",
    input: { ...f.confirmation(ready), tasks: [] },
  });
  assert.equal(response.status, 200, await response.clone().text());
  const receipt = await response.json();
  const actor = await identity.resolve(
    await f.request(ALICE, "/learning/history"),
  );
  const other = await identity.resolve(
    await f.request(BOB, "/learning/history"),
  );
  const privateSource = code.createD1PrivateLearningSource(f.DB, f.storage, {
    materialLifecycle: true,
  });
  const initial = await privateSource.initialQuestions(
    actor,
    receipt.materialVersionId,
  );
  const selection = {
    materialVersionId: receipt.materialVersionId,
    setId: initial.setId,
    setRevision: initial.revision,
    questionIds: [initial.questions[0].questionId],
  };
  return { ...f, actor, other, selection, receipt, privateSource, modules };
}
function trace(f, interrupt = () => {}) {
  const counts = { snapshot: 0, lifecycle: 0, object: 0, other: 0 };
  const prepare = f.DB.prepare;
  f.DB.prepare = (sql) => {
    const kind = sql.includes("v.server_hash AS versionHash")
      ? "snapshot"
      : sql ===
          "SELECT revision,state FROM material_lifecycle WHERE owner_id=? AND version_id=?"
        ? "lifecycle"
        : "other";
    const wrap = (statement) =>
      new Proxy(statement, {
        get(target, key) {
          if (key === "bind") return (...args) => wrap(target.bind(...args));
          if (["first", "all", "run"].includes(key))
            return async (...args) => {
              counts[kind]++;
              const value = await target[key](...args);
              await interrupt(kind, counts[kind]);
              return value;
            };
          return target[key];
        },
      });
    return wrap(prepare(sql));
  };
  const get = f.storage.get.bind(f.storage);
  f.storage.get = async (key) => {
    counts.object++;
    const bytes = await get(key);
    await interrupt("object", counts.object);
    return bytes;
  };
  return counts;
}
const unavailable = { code: "UNAVAILABLE", status: 503 };
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: owned source lifecycle and display name reads overlap without changing source evidence`, async (t) => {
    const f = await setup(t, runtime);
    const version = f.receipt.materialVersionId;
    const baseline = await code.readPrivateOriginalSnapshot(
      f.DB,
      ALICE,
      version,
      { materialLifecycle: true },
    );
    let release, started;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const bothStarted = new Promise((resolve) => {
      started = resolve;
    });
    let lifecycleStarted = false,
      nameStarted = false;
    const prepare = f.DB.prepare;
    f.DB.prepare = (sql) => {
      const type = sql.includes("SELECT revision,state FROM material_lifecycle")
        ? "lifecycle"
        : sql.includes("SELECT display_name FROM material_display_names")
          ? "name"
          : "other";
      const wrap = (statement) =>
        new Proxy(statement, {
          get(target, key) {
            if (key === "bind") return (...args) => wrap(target.bind(...args));
            if (key === "first" && type !== "other")
              return async (...args) => {
                if (type === "lifecycle") lifecycleStarted = true;
                else nameStarted = true;
                if (lifecycleStarted && nameStarted) started();
                if (type === "lifecycle") await gate;
                return target.first(...args);
              };
            return target[key];
          },
        });
      return wrap(prepare(sql));
    };
    t.after(() => {
      f.DB.prepare = prepare;
    });
    const reading = code.readPrivateOriginalSnapshot(f.DB, ALICE, version, {
      materialLifecycle: true,
    });
    let timer, result;
    try {
      await Promise.race([
        bothStarted,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("source reads did not overlap")),
            10000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
      release();
      result = await reading;
    }
    assert.equal(result.sourceDigest, baseline.sourceDigest);
    assert.equal(result.lifecycleRevision, baseline.lifecycleRevision);
    assert.equal(result.title, baseline.title);
    assert.deepEqual(result.recallQuestions, baseline.recallQuestions);
  });
}
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: historical answers survive persisted material withdrawal without restoring source access`, async (t) => {
    const f = await setup(t, runtime, {
      model: {
        enabled: true,
        async grade() {
          throw new Error("Must not send model work for a withdrawn source");
        },
      },
    });
    const service = f.modules.learning;
    const opened = await service.open(f.actor, {
      operationId: crypto.randomUUID(),
      source: f.selection,
    });
    const saved = await service.saveAnswer(f.actor, {
      operationId: crypto.randomUUID(),
      sessionId: opened.sessionId,
      expectedRevision: opened.revision,
      questionId: f.selection.questionIds[0],
      answer: "Saved answer retained after material removal",
    });
    const stamp = new Date().toISOString();
    const revision = crypto.randomUUID();
    const lifecycle = {
      ownerId: ALICE,
      materialVersionId: f.selection.materialVersionId,
      revision,
      state: "withdrawn",
      withdrawnAt: stamp,
      retentionUntil: new Date(Date.now() + 86400000).toISOString(),
    };
    await f.run(
      "INSERT INTO material_lifecycle(owner_id,version_id,revision,state,withdrawn_at,retention_until,payload) VALUES(?,?,?,'withdrawn',?,?,?)",
      ALICE,
      f.selection.materialVersionId,
      revision,
      stamp,
      lifecycle.retentionUntil,
      JSON.stringify(lifecycle),
    );
    await assert.rejects(
      f.privateSource.learningSourceMetadata(
        f.actor,
        f.selection.materialVersionId,
      ),
      { code: "SOURCE_UNAVAILABLE" },
    );
    const current = await service.readSession(f.actor, saved.sessionId);
    assert.equal(current.readOnly, true);
    assert.equal(
      current.answers[0].text,
      "Saved answer retained after material removal",
    );
    const history = await service.readHistory(f.actor, 50, true);
    assert.equal(history[0].summary.materialTitle, null);
    assert.equal(history[0].summary.sourceAvailable, false);
    assert.equal(history[0].summary.readOnly, true);
    await assert.rejects(
      service.saveAnswer(f.actor, {
        operationId: crypto.randomUUID(),
        sessionId: saved.sessionId,
        expectedRevision: saved.revision,
        questionId: f.selection.questionIds[0],
        answer: "Must not restore a deleted source",
      }),
      { code: "SOURCE_UNAVAILABLE" },
    );
    await assert.rejects(
      service.requestGrade(f.actor, {
        operationId: crypto.randomUUID(),
        sessionId: saved.sessionId,
        expectedRevision: saved.revision,
      }),
      { code: "SOURCE_UNAVAILABLE" },
    );
    await assert.rejects(service.readSession(f.other, saved.sessionId), {
      code: "NOT_FOUND",
    });
    assert.deepEqual(await f.privateSource.library(f.actor), []);
  });
  test(`${runtime}: internal and public adapters each resolve one original, preserving the exact source`, async (t) => {
    const f = await setup(t, runtime);
    const old = await code.resolveLearningSource(
      {
        availability: f.privateSource.availability,
        initialQuestions: f.privateSource.initialQuestions,
        learningSourceRevision: f.privateSource.learningSourceRevision,
      },
      f.actor,
      f.selection,
    );
    const counts = trace(f);
    const service = await code.resolveLearningSource(
      f.modules.learning.deps.materials,
      f.actor,
      f.selection,
    );
    assert.deepEqual(service, old);
    assert.equal(counts.object, 1);
    assert.equal(counts.snapshot, 2);
    assert.equal(counts.lifecycle, 2);
    const egress = await code.resolveLearningSource(
      f.modules.materials,
      f.actor,
      f.selection,
    );
    assert.deepEqual(egress, old);
    assert.equal(counts.object, 2);
    assert.equal(counts.snapshot, 4);
    assert.equal(counts.lifecycle, 4);
  });
  test(`${runtime}: combined source remains owner scoped and is not cached after receipt revocation`, async (t) => {
    const f = await setup(t, runtime),
      counts = trace(f);
    assert.equal(
      await f.privateSource.learningSourceSnapshot(
        f.other,
        f.selection.materialVersionId,
      ),
      null,
    );
    assert.equal(counts.object, 0);
    await assert.rejects(
      code.resolveLearningSource(f.modules.materials, f.other, f.selection),
    );
    await code.resolveLearningSource(f.modules.materials, f.actor, f.selection);
    const previous = counts.object;
    const stamp = new Date().toISOString();
    await f.run(
      "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE owner_id=?",
      stamp,
      stamp,
      ALICE,
    );
    await assert.rejects(
      code.resolveLearningSource(f.modules.materials, f.actor, f.selection),
      { code: "SOURCE_UNAVAILABLE" },
    );
    assert.equal(counts.object, previous);
  });
  test(`${runtime}: withdrawal during original read prevents the public adapter returning text`, async (t) => {
    const f = await setup(t, runtime);
    trace(f, async (kind) => {
      if (kind !== "object") return;
      const value = {
        ownerId: ALICE,
        materialVersionId: f.selection.materialVersionId,
        revision: crypto.randomUUID(),
        state: "withdrawn",
        withdrawnAt: new Date().toISOString(),
        retentionUntil: new Date(Date.now() + 86400000).toISOString(),
      };
      await f.run(
        "INSERT INTO material_lifecycle(owner_id,version_id,revision,state,withdrawn_at,retention_until,payload) VALUES(?,?,?,'withdrawn',?,?,?)",
        ALICE,
        f.selection.materialVersionId,
        value.revision,
        value.withdrawnAt,
        value.retentionUntil,
        JSON.stringify(value),
      );
    });
    await assert.rejects(
      code.resolveLearningSource(f.modules.materials, f.actor, f.selection),
      { code: "SOURCE_UNAVAILABLE" },
    );
  });
  for (const [phase, ordinal, expected] of [
    ["before", 0, [0, 0, 0]],
    ["snapshot", 1, [1, 0, 0]],
    ["lifecycle", 1, [1, 1, 0]],
    ["object", 1, [1, 1, 1]],
    ["snapshot", 2, [2, 1, 1]],
    ["lifecycle", 2, [2, 2, 1]],
  ]) {
    test(`${runtime}: abort after ${phase} ${ordinal} prevents every subsequent source I/O`, async (t) => {
      const f = await setup(t, runtime),
        controller = new AbortController();
      const counts = trace(f, (kind, number) => {
        if (kind === phase && number === ordinal) controller.abort();
      });
      if (phase === "before") controller.abort();
      await assert.rejects(
        code.resolveLearningSource(
          f.modules.materials,
          f.actor,
          f.selection,
          controller.signal,
        ),
        unavailable,
      );
      assert.deepEqual(
        [counts.snapshot, counts.lifecycle, counts.object],
        expected,
      );
    });
  }
}

test("legacy material ports remain compatible and stop between I/O on abort", async () => {
  const controller = new AbortController(),
    calls = [];
  const materials = {
    async availability() {
      calls.push("availability");
      controller.abort();
      return { available: true };
    },
    async initialQuestions() {
      calls.push("questions");
      throw new Error("must not read");
    },
  };
  await assert.rejects(
    code.resolveLearningSource(
      materials,
      {},
      { materialVersionId: crypto.randomUUID() },
      controller.signal,
    ),
    unavailable,
  );
  assert.deepEqual(calls, ["availability"]);
});

test("repeated source text still validates every cited digest", async () => {
  const bytes = new TextEncoder().encode("same excerpt");
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  )
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const reference = { page: 1, excerptHash: hash };
  const question = {
    questionId: "Q1",
    prompt: "Question?",
    sources: [reference, reference],
    sourceText: [
      { ...reference, text: "same excerpt" },
      { ...reference, text: "same excerpt" },
    ],
  };
  await code.assertLearningSourceText([question], true);
  const wrong = "0".repeat(64);
  const bad = structuredClone(question);
  bad.sources[1].excerptHash = wrong;
  bad.sourceText[1].excerptHash = wrong;
  await assert.rejects(code.assertLearningSourceText([bad], true), {
    code: "SOURCE_UNAVAILABLE",
  });
});
