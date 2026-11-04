// Actual configured production assembly with disposable local D1/R2 and a fake
// supplier. Counts describe local executed SQL/reads, never live performance.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { COURSE, textPdf } from "./fixtures/stage2-dataset.mjs";

const contractVersion = "unnc-stage2-v1";
const baseline = process.env.LEARNING_REVALIDATION_BASELINE === "1";
const mutation = (value) => ({
  contractVersion,
  operationId: crypto.randomUUID(),
  ...value,
});
const sourceSql = (sql) => sql.includes("AS completionPayload");
const lifecycleSql = (sql) =>
  sql.startsWith("SELECT revision,state FROM material_lifecycle");
const prose =
  "Opportunity cost is the value of the next best alternative forgone. Scarcity requires choices because resources have alternative uses.";

async function configured(t, { gradeContent = (raw) => raw } = {}) {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/production-assembly.ts";export * from "./cloud/production-deepseek.ts";',
  });
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    enabled: false,
    r2Buckets: ["MATERIAL_ORIGINALS", "MATERIAL_CLEAN"],
    origin: "https://runtime.example.invalid",
  });
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
    "0012-ai-daily-usage.sql",
  ])
    for (const sql of stage3SchemaPlan(name).statements) await f.run(sql);
  await f.run("DELETE FROM course_catalog");
  const monetaryPolicy = { ...api.RUNTIME_PLATFORM_BUDGET_POLICY };
  delete monetaryPolicy.intakeIds;
  delete monetaryPolicy.resourceScopes;
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    "stage2-budget:platform-ai-budget",
    JSON.stringify({
      schemaVersion: "platform-ai-budget-v2",
      policyHash: await api.requestHash(monetaryPolicy),
      revision: 0,
      reservations: [],
    }),
  );
  const trace = [];
  let phase = "setup",
    beforeRead,
    beforeSql;
  const originals = f.r2.MATERIAL_ORIGINALS;
  const originalBucket = new Proxy(originals, {
    get(target, key) {
      if (key === "get")
        return async (...args) => {
          trace.push({ phase, type: "r2OriginalGet" });
          const object = await target.get(...args);
          await beforeRead?.(args[0]);
          return object;
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const prepare = f.DB.prepare,
    batch = f.DB.batch;
  const native = new WeakMap();
  const wrap = (statement, sql, bindings = []) => {
    const proxy = new Proxy(statement, {
      get(target, key) {
        if (key === "bind")
          return (...values) => wrap(target.bind(...values), sql, values);
        if (["first", "all", "run", "raw"].includes(key))
          return async (...args) => {
            const type = /^\s*(SELECT|WITH)\b/.test(sql)
              ? sourceSql(sql)
                ? "sourceSelect"
                : lifecycleSql(sql)
                  ? "lifecycleSelect"
                  : "otherSelect"
              : "write";
            trace.push({ phase, type });
            await beforeSql?.({ sql, bindings, method: key });
            return target[key](...args);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    native.set(proxy, { statement, sql, bindings });
    return proxy;
  };
  f.DB.prepare = (sql) => wrap(prepare(sql), sql);
  f.DB.batch = async (statements) => {
    for (const statement of statements) {
      const { sql = "", bindings = [] } = native.get(statement) ?? {};
      trace.push({
        phase,
        type: /^\s*(SELECT|WITH)\b/.test(sql)
          ? sourceSql(sql)
            ? "sourceSelect"
            : lifecycleSql(sql)
              ? "lifecycleSelect"
              : "otherSelect"
          : "write",
      });
      await beforeSql?.({ sql, bindings, method: "batch" });
    }
    return batch(
      statements.map(
        (statement) => native.get(statement)?.statement ?? statement,
      ),
    );
  };
  const sends = [];
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async (url, init) => {
    assert.equal(
      url,
      "https://api.deepseek.com/chat/completions",
      "external network forbidden",
    );
    assert.match(
      init.headers.Authorization ?? init.headers.authorization,
      /SYNTHETIC_ONLY/,
    );
    const body = JSON.parse(init.body);
    const input = JSON.parse(JSON.parse(body.messages[1].content).source);
    sends.push(input.domain);
    let output;
    if (input.domain === "unnc-intake-model-v1") {
      const evidence = [{ page: 1, excerpt: input.extractedPages[0].text }];
      output = {
        schemaVersion: contractVersion,
        classification: {
          courseId: input.courses[0].courseId,
          academicYear: input.courses[0].academicYear,
          term: input.courses[0].term,
          officialWeek: null,
          materialType: "lecture",
          title: "Synthetic revalidation source",
          confidence: "high",
          evidence,
        },
        tasks: [],
        warnings: [],
        recallQuestions: [
          { prompt: "Define opportunity cost.", sources: evidence },
        ],
      };
    } else {
      assert.equal(input.domain, "unnc-learning-model-v1");
      assert.ok(
        input.answers.every((answer) => !Object.hasOwn(answer, "condition")),
      );
      phase = "afterSupplier";
      output = {
        schemaVersion: "unnc-private-grade-v1",
        items: input.answers.map((answer) => ({
          answerId: answer.answerId,
          questionId: answer.questionId,
          verdict: "correct",
          errorKind: "none",
          feedback: "Synthetic controlled local grade.",
          nextPrompt: "Apply the concept to another choice.",
          sources: input.source.questions.find(
            (question) => question.questionId === answer.questionId,
          ).sources,
        })),
      };
    }
    return Response.json({
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            content:
              input.domain === "unnc-intake-model-v1"
                ? JSON.stringify(output)
                : gradeContent(JSON.stringify(output)),
          },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
    });
  };
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: "true",
    MATERIAL_ORIGINALS: originalBucket,
    MATERIAL_CLEAN: f.r2.MATERIAL_CLEAN,
    GRADER_API_KEY: "SYNTHETIC_ONLY",
  });
  const runtime = await api.ensureConfiguredProductionRuntime(f.env);
  const request = async (actor, route, options) => {
    const req = await f.request(actor, route, options);
    req.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(actor));
    if (route.startsWith("/learning/") && req.method === "POST")
      req.headers.set("X-Guided-Answer-Contract", "2");
    return runtime.request(req);
  };
  const call = async (actor, route, options) => {
    const response = await request(actor, route, options);
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  await call(ALICE, "/courses", {
    method: "POST",
    input: mutation({
      name: COURSE.name,
      code: COURSE.code,
      academicYear: COURSE.academicYear,
      term: COURSE.term,
    }),
  });
  const form = new FormData();
  form.set("contractVersion", contractVersion);
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "synthetic-revalidation.pdf");
  form.set("file", new Blob([textPdf(prose)]), "synthetic-revalidation.pdf");
  const uploaded = await call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  const queued = await call(ALICE, "/intake/draft", {
    method: "POST",
    input: mutation({
      intakeId: uploaded.intakeId,
      expectedRevision: uploaded.revision,
    }),
  });
  assert.equal(queued.modelJob.state, "queued");
  const draft = await call(ALICE, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion,
      intakeId: queued.intakeId,
      expectedRevision: queued.revision,
      operationId: queued.modelJob.operationId,
    },
  });
  assert.equal(draft.modelJob.state, "complete");
  const receipt = await call(ALICE, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(draft),
  });
  const set = await call(
    ALICE,
    "/materials/initial-questions?materialVersionId=" +
      receipt.materialVersionId,
  );
  const source = {
    materialVersionId: receipt.materialVersionId,
    setId: set.setId,
    setRevision: set.revision,
    questionIds: [set.questions[0].questionId],
  };
  const prepared = async (condition) => {
    const opened = await call(ALICE, "/learning/open", {
      method: "POST",
      input: mutation({ source }),
    });
    const saved = await call(ALICE, "/learning/answer", {
      method: "POST",
      input: mutation({
        sessionId: opened.receipt.sessionId,
        expectedRevision: opened.receipt.revision,
        questionId: source.questionIds[0],
        answer: "Synthetic saved answer: the next best alternative forgone.",
        ...(condition ? { condition } : {}),
      }),
    });
    return mutation({
      sessionId: opened.receipt.sessionId,
      expectedRevision: saved.receipt.revision,
    });
  };
  return {
    ...f,
    runtime,
    call,
    request,
    source,
    receipt,
    prepared,
    sends,
    trace,
    reset() {
      trace.length = 0;
      phase = "beforeSupplier";
    },
    beforeRead(fn) {
      beforeRead = fn;
    },
    beforeSql(fn) {
      beforeSql = fn;
    },
  };
}

test("configured local grade keeps condition for exact authorization but omits it from provider input", async (t) => {
  const f = await configured(t);
  const sendsBefore = f.sends.length;
  for (const condition of [undefined, "unknown", "independent", "hinted"]) {
    const input = await f.prepared(condition);
    await f.call(ALICE, "/learning/grade", { method: "POST", input });
    const saved = (
      await f.call(ALICE, "/learning/session?sessionId=" + input.sessionId)
    ).session;
    assert.equal(saved.answers[0].condition, condition);
    assert.equal(saved.answers[0].grade.verdict, "correct");
  }
  assert.equal(f.sends.length - sendsBefore, 4);
});

test("configured grade refuses changed answer condition before sending", async (t) => {
  const f = await configured(t),
    input = await f.prepared("independent"),
    sendsBefore = f.sends.length;
  let injected = false,
    runningReads = 0;
  f.beforeSql(async ({ sql, method }) => {
    if (
      injected ||
      method !== "first" ||
      !sql.startsWith(
        "SELECT owner_id,session_id,revision,state,created_at,updated_at,payload FROM private_learning_sessions",
      )
    )
      return;
    const row = await f.DB.prepare(
      "SELECT json_extract(payload,'$.job.state') AS state FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
    )
      .bind(ALICE, input.sessionId)
      .first();
    if (row?.state !== "running") return;
    if (++runningReads < 2) return;
    injected = true;
    await f.run(
      "UPDATE private_learning_sessions SET payload=json_set(payload,'$.answers[0].condition','hinted') WHERE owner_id=? AND session_id=?",
      ALICE,
      input.sessionId,
    );
  });
  const response = await f.request(ALICE, "/learning/grade", {
    method: "POST",
    input,
  });
  assert.equal(injected, true);
  assert.equal(response.status, 403);
  assert.equal(f.sends.length, sendsBefore);
});
function summary(trace) {
  const result = { total: {}, phases: {} };
  for (const { phase, type } of trace) {
    result.total[type] = (result.total[type] ?? 0) + 1;
    const row = (result.phases[phase] ??= {});
    row[type] = (row[type] ?? 0) + 1;
  }
  return result;
}

test("configured full grade reads one execution source and retains fresh atomic source assertions", async (t) => {
  const f = await configured(t);
  const input = await f.prepared();
  const sendsBefore = f.sends.length;
  f.reset();
  await f.call(ALICE, "/learning/grade", { method: "POST", input });
  const counts = summary(f.trace);
  const session = await f.call(
    ALICE,
    "/learning/session?sessionId=" + input.sessionId,
  );
  assert.equal(session.session.job.state, "complete");
  assert.equal(session.session.answers[0].grade.verdict, "correct");
  assert.equal(f.sends.length - sendsBefore, 1);
  if (!baseline) {
    assert.equal(counts.total.r2OriginalGet, 1, JSON.stringify(counts));
    assert.ok(counts.total.sourceSelect > 1, "fresh metadata checks remain");
    assert.equal(
      counts.phases.afterSupplier.r2OriginalGet ?? 0,
      0,
      "completion reuses this execution's verified content",
    );
  }
  console.log(
    JSON.stringify({
      scope: "configured-full-grade-local-D1-R2-fake-supplier",
      baseline,
      ...counts,
      fakeSupplierCalls: 1,
      realAiCalls: 0,
      productionReads: 0,
    }),
  );
});

test("configured local D1 saves fenced grading feedback and reads/replays without another provider call", async (t) => {
  const f = await configured(t, {
    gradeContent: (raw) => "\uFEFF \n```json\n" + raw + "\n```",
  });
  const input = await f.prepared(),
    sendsBefore = f.sends.length;
  await f.call(ALICE, "/learning/grade", { method: "POST", input });
  const route = "/learning/session?sessionId=" + input.sessionId;
  const first = (await f.call(ALICE, route)).session;
  assert.equal(first.job.state, "complete");
  assert.equal(
    first.answers[0].text,
    "Synthetic saved answer: the next best alternative forgone.",
  );
  assert.equal(first.answers[0].grade.verdict, "correct");
  await f.call(ALICE, "/learning/grade", { method: "POST", input });
  assert.deepEqual((await f.call(ALICE, route)).session, first);
  assert.equal(f.sends.length - sendsBefore, 1);
});

test("configured grade blocks cross-account access before private reads or supplier entry", async (t) => {
  const f = await configured(t),
    input = await f.prepared(),
    sendsBefore = f.sends.length;
  f.reset();
  const response = await f.request(BOB, "/learning/grade", {
    method: "POST",
    input,
  });
  assert.ok([403, 404].includes(response.status), await response.text());
  assert.equal(f.sends.length, sendsBefore);
  assert.equal(f.trace.filter((row) => row.type === "r2OriginalGet").length, 0);
});

test("configured grade refuses changed original bytes before supplier entry", async (t) => {
  const f = await configured(t),
    input = await f.prepared(),
    sendsBefore = f.sends.length;
  const original = await f.DB.prepare(
    "SELECT payload FROM material_originals WHERE owner_id=?",
  )
    .bind(ALICE)
    .first();
  const ref = JSON.parse(original.payload).original.privateStorageKey;
  await f.r2.MATERIAL_ORIGINALS.put(
    ref,
    textPdf(prose.replace("best", "last")),
  );
  f.reset();
  const response = await f.request(ALICE, "/learning/grade", {
    method: "POST",
    input,
  });
  assert.ok([403, 409, 503].includes(response.status), await response.text());
  assert.equal(f.sends.length, sendsBefore);
});

test("source receipt revocation during verified original read still blocks before supplier", async (t) => {
  const f = await configured(t),
    input = await f.prepared(),
    sendsBefore = f.sends.length;
  let revoked = false;
  f.beforeRead(async () => {
    if (revoked) return;
    revoked = true;
    await f.run(
      "UPDATE material_upload_receipts SET revoked_at=? WHERE owner_id=? AND version_id=?",
      new Date().toISOString(),
      ALICE,
      f.source.materialVersionId,
    );
  });
  f.reset();
  const response = await f.request(ALICE, "/learning/grade", {
    method: "POST",
    input,
  });
  assert.ok([403, 409, 503].includes(response.status), await response.text());
  assert.equal(revoked, true);
  assert.equal(f.sends.length, sendsBefore);
});

test("receipt revoked after dispatch intent is rejected by the final source authorization", async (t) => {
  const f = await configured(t),
    input = await f.prepared(),
    sendsBefore = f.sends.length;
  let intentObserved = false,
    revoked = false;
  f.beforeSql(async ({ sql, bindings, method }) => {
    if (
      bindings.some(
        (value) =>
          typeof value === "string" &&
          value.includes('"state":"dispatch_intent"'),
      )
    )
      intentObserved = true;
    if (!intentObserved || revoked || method !== "batch" || !sourceSql(sql))
      return;
    revoked = true;
    await f.run(
      "UPDATE material_upload_receipts SET revoked_at=? WHERE owner_id=? AND version_id=?",
      new Date().toISOString(),
      ALICE,
      f.source.materialVersionId,
    );
  });
  f.reset();
  const response = await f.request(ALICE, "/learning/grade", {
    method: "POST",
    input,
  });
  const body = await response.json();
  assert.equal(
    intentObserved,
    true,
    "test reaches dispatch intent before injection",
  );
  assert.equal(
    revoked,
    true,
    "test injects after intent and before an actual final atomic check",
  );
  assert.ok([403, 409, 503].includes(response.status), JSON.stringify(body));
  assert.equal(
    f.sends.length,
    sendsBefore,
    "latest receipt revocation prevents supplier entry",
  );
});

for (const kind of [
  "source text changed",
  "current job cancelled",
  "auth session expired",
]) {
  test(`post-snapshot race: ${kind} blocks sending and retains audit/reservation`, async (t) => {
    const f = await configured(t),
      input = await f.prepared(),
      sendsBefore = f.sends.length;
    let intentObserved = false,
      injected = false;
    f.beforeSql(async ({ sql, bindings, method }) => {
      if (
        bindings.some(
          (v) =>
            typeof v === "string" && v.includes('"state":"dispatch_intent"'),
        )
      )
        intentObserved = true;
      if (!intentObserved || injected || method !== "batch" || !sourceSql(sql))
        return;
      injected = true;
      if (kind === "source text changed")
        await f.run(
          "UPDATE material_intakes SET payload=json_set(payload,'$.pages[0].text',?) WHERE intake_id=(SELECT intake_id FROM material_upload_receipts WHERE owner_id=? AND version_id=?)",
          "Changed source after the initial verified read.",
          ALICE,
          f.source.materialVersionId,
        );
      else if (kind === "current job cancelled")
        await f.run(
          "UPDATE private_learning_sessions SET payload=json_set(payload,'$.job.state','cancelled') WHERE owner_id=? AND session_id=?",
          ALICE,
          input.sessionId,
        );
      else
        await f.run(
          "UPDATE auth_sessions SET expires_at=0 WHERE user_id=?",
          ALICE,
        );
    });
    f.reset();
    const response = await f.request(ALICE, "/learning/grade", {
      method: "POST",
      input,
    });
    const body = await response.json();
    assert.equal(
      intentObserved,
      true,
      "reaches actual dispatch intent before injection",
    );
    assert.equal(
      injected,
      true,
      "mutation precedes actual final atomic assertions",
    );
    assert.ok(
      [401, 403, 409, 503].includes(response.status),
      JSON.stringify(body),
    );
    assert.equal(
      f.sends.length,
      sendsBefore,
      "no supplier entry after latest-state mutation",
    );
    const held = await f.DB.prepare(
      "SELECT u.state,u.reserved_cost_micros AS reserved,u.charged_cost_micros AS charged,c.state AS auditState FROM ai_daily_usage u JOIN private_learning_model_calls c USING(attempt_id) WHERE c.owner_id=? AND c.session_id=?",
    )
      .bind(ALICE, input.sessionId)
      .first();
    assert.ok(held, "durable financial and model-call audit rows remain");
    assert.ok(
      ["reserved", "sent", "unknown"].includes(held.state),
      JSON.stringify(held),
    );
    assert.ok(held.reserved > 0, JSON.stringify(held));
    assert.equal(held.charged, null, "never invent settlement or refund");
    assert.ok(
      ["pending", "unknown"].includes(held.auditState),
      JSON.stringify(held),
    );
  });
}
