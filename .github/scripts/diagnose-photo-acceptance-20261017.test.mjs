import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import vm from "node:vm";

const source = fs.readFileSync(
  new URL("./diagnose-photo-acceptance-20261017.mjs", import.meta.url),
  "utf8",
);
const runtime = source.indexOf(
  "\ntry {\n  if (\n    process.env.GITHUB_ACTIONS",
);
assert.ok(runtime > 0);
const context = { process: { env: { DIAGNOSTIC_MODE: "acceptance" } } };
vm.runInNewContext(
  source.slice(0, runtime).replace(/^import .*;\n/gm, "") +
    "\nglobalThis.query = { acceptanceSql, acceptanceSpec, exact, queueSamples, queueAcceptance, readAcceptanceSample };",
  context,
);
const {
  acceptanceSql,
  acceptanceSpec,
  exact,
  queueSamples,
  queueAcceptance,
  readAcceptanceSample,
} = context.query;
const schema = `
  CREATE TABLE auth_users(id TEXT,username TEXT);
  CREATE TABLE material_intakes(intake_id TEXT,owner_id TEXT,payload TEXT,state TEXT,attempt INTEGER);
  CREATE TABLE material_intake_operations(intake_id TEXT,actor_id TEXT,route TEXT,operation_id TEXT,state TEXT,receipt TEXT);
  CREATE TABLE material_model_calls(intake_id TEXT,attempt_id TEXT,state TEXT,payload TEXT);
  CREATE TABLE material_upload_receipts(receipt_id TEXT,owner_id TEXT,intake_id TEXT,version_id TEXT,committed_at TEXT,revoked_at TEXT);
  CREATE TABLE material_versions(version_id TEXT,course_id TEXT,server_hash TEXT);
  CREATE TABLE workbench_snapshot(id TEXT,payload TEXT);
  CREATE TABLE ai_daily_usage(principal_key TEXT,budget_binding TEXT,attempt_id TEXT,state TEXT,sent_at TEXT,reserved_cost_micros INTEGER,charged_cost_micros INTEGER);
`;

test("only complete safe numeric output limits leave the fixed SELECT", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(schema);
  const retention = "2026-10-24T04:25:17.546Z";
  const intake = {
    ownerId: "owner-local",
    status: {
      intakeId: "intake-local",
      retentionUntil: retention,
      document: { mediaType: "image/jpeg", sourceUnit: "image", unitCount: 1 },
      modelJob: { state: "unknown", operationId: "op-local", attempt: 1 },
    },
    pages: [{ text: "local fixture" }],
    parseAttempts: 1,
  };
  db.prepare("INSERT INTO auth_users VALUES (?,?)").run(
    "owner-local",
    "provestx",
  );
  db.prepare("INSERT INTO material_intakes VALUES (?,?,?,?,?)").run(
    "intake-local",
    "owner-local",
    JSON.stringify(intake),
    "parsing",
    1,
  );
  db.prepare("INSERT INTO material_model_calls VALUES (?,?,?,?)").run(
    "intake-local",
    "attempt-local",
    "complete",
    JSON.stringify({
      usage: { reasoningTokens: 4096, completionTokens: 4096 },
    }),
  );
  const fixture = (maxOutputTokens) =>
    JSON.stringify({
      request: { intakeId: "intake-local", maxOutputTokens },
      privateField: "PRIVATE_BINDING_MUST_NOT_LEAVE_SELECT",
    });
  const cases = [
    ["4096 limit", [fixture(4096)], [1, 4096, 4096]],
    ["8192 limit", [fixture(8192)], [1, 8192, 8192]],
    ["no usage", [], [0, null, null]],
    ["missing limit", [fixture(undefined)], [0, null, null]],
    ["null limit", [fixture(null)], [0, null, null]],
    ["string limit", [fixture("4096")], [0, null, null]],
    ["fractional limit", [fixture(4096.5)], [0, null, null]],
    ["zero limit", [fixture(0)], [0, null, null]],
    ["negative limit", [fixture(-1)], [0, null, null]],
    ["unsafe limit", [fixture(9007199254740992)], [0, null, null]],
    ["malformed binding", ["not JSON"], [0, null, null]],
    ["absent binding", [null], [0, null, null]],
    ["multiple valid", [fixture(4096), fixture(8192)], [2, 4096, 8192]],
    ["mixed incomplete", [fixture(4096), fixture(null)], [1, null, null]],
  ];
  for (const [name, bindings, expected] of cases) {
    await t.test(name, () => {
      db.exec("DELETE FROM ai_daily_usage");
      for (const binding of bindings)
        db.prepare("INSERT INTO ai_daily_usage VALUES (?,?,?,?,?,?,?)").run(
          "native:owner-local",
          binding,
          "attempt-local",
          "settled",
          "2026-10-17T04:25:00.000Z",
          1000000,
          37208,
        );
      // Another principal's valid binding cannot influence this sample.
      db.prepare("INSERT INTO ai_daily_usage VALUES (?,?,?,?,?,?,?)").run(
        "native:other-owner",
        fixture(7777),
        "attempt-local",
        "settled",
        null,
        1000000,
        1,
      );
      const raw = db
        .prepare(acceptanceSql)
        .get("provestx", retention, null, null);
      assert.equal(raw.matchedCount, 1);
      assert.equal(JSON.stringify(raw).includes("PRIVATE_BINDING"), false);
      const sample = readAcceptanceSample(raw);
      assert.equal(sample.usageRecordCount, bindings.length);
      assert.deepEqual(
        [
          sample.usageMaxOutputTokensCount,
          sample.usageMaxOutputTokensMin,
          sample.usageMaxOutputTokensMax,
        ],
        expected,
      );
      assert.equal(sample.callReasoningTokens, 4096);
      assert.equal(sample.callCompletionTokens, 4096);
    });
  }
});

test("fixed new OFF/ON sources prove questions and exact automatic archive without private output", async (t) => {
  for (const [choice, fixture] of Object.entries(queueSamples)) {
    await t.test(choice, () => {
      const db = new DatabaseSync(":memory:");
      try {
        db.exec(schema);
        const retention = "2026-10-24T11:12:13.456Z";
        const body = "PRIVATE_SOURCE_AND_PROVIDER_TEXT_MUST_STAY_IN_D1";
        const draft = {
          revision: "draft-local",
          value: {
            summary: body,
            ...(fixture.generateExercises
              ? { recallQuestions: [{ prompt: body, answer: body }] }
              : {}),
          },
        };
        const payload = {
          ownerId: "owner-local",
          original: { serverSha256: fixture.sha256, fileName: body },
          status: {
            intakeId: "intake-local",
            retentionUntil: retention,
            document: {
              mediaType: "image/jpeg",
              sourceUnit: "image",
              unitCount: 1,
            },
            modelJob: {
              state: "complete",
              operationId: "draft-op",
              attempt: 1,
            },
            draft,
            receipt: {
              receiptId: "receipt-local",
              materialVersionId: "version-local",
            },
          },
          autoProcess: {
            state: "archived",
            stage: null,
            generateExercises: fixture.generateExercises,
            reviewRequired: true,
            sourceSha256: fixture.sha256,
            courseId: "course-local",
            archiveOperationId: "archive-op",
          },
          draft,
          draftCompletion: {
            operationId: "draft-op",
            attempt: 1,
            draftRevision: draft.revision,
          },
          pages: [{ text: body }],
          parseAttempts: 1,
          parsedRevision: "parsed-local",
        };
        db.prepare("INSERT INTO auth_users VALUES (?,?)").run(
          "owner-local",
          "provestx",
        );
        const save = () =>
          db
            .prepare(
              "UPDATE material_intakes SET payload=? WHERE intake_id='intake-local'",
            )
            .run(JSON.stringify(payload));
        db.prepare("INSERT INTO material_intakes VALUES (?,?,?,?,?)").run(
          "intake-local",
          "owner-local",
          JSON.stringify(payload),
          "committed",
          1,
        );
        db.prepare(
          "INSERT INTO material_intake_operations VALUES (?,?,?,?,?,?)",
        ).run(
          "intake-local",
          "owner-local",
          "/intake/draft",
          "draft-op",
          "complete",
          JSON.stringify({ modelJob: payload.status.modelJob, draft }),
        );
        const archive = {
          intakeId: "intake-local",
          materialVersionId: "version-local",
          uploadReceiptId: "receipt-local",
          taskIds: [],
        };
        const saveArchive = () =>
          db
            .prepare(
              "UPDATE material_intake_operations SET receipt=? WHERE operation_id='archive-op'",
            )
            .run(JSON.stringify(archive));
        db.prepare(
          "INSERT INTO material_intake_operations VALUES (?,?,?,?,?,?)",
        ).run(
          "intake-local",
          "owner-local",
          "/intake/confirm",
          "archive-op",
          "complete",
          JSON.stringify(archive),
        );
        db.prepare(
          "INSERT INTO material_upload_receipts VALUES (?,?,?,?,?,?)",
        ).run(
          "receipt-local",
          "owner-local",
          "intake-local",
          "version-local",
          "2026-10-17T11:12:13.456Z",
          null,
        );
        db.prepare("INSERT INTO material_versions VALUES (?,?,?)").run(
          "version-local",
          "course-local",
          fixture.sha256,
        );
        db.prepare("INSERT INTO material_model_calls VALUES (?,?,?,?)").run(
          "intake-local",
          "attempt-local",
          "complete",
          JSON.stringify({
            durationMs: 1234,
            outcome: "succeeded",
            usage: { reasoningTokens: 100, completionTokens: 200 },
            privateField: body,
          }),
        );
        const query = (
          hash = fixture.sha256,
          username = "provestx",
          time = retention,
        ) => db.prepare(acceptanceSql).get(username, time, hash, hash);
        const read = () => {
          const raw = query();
          assert.equal(raw.matchedCount, 1);
          for (const secret of [
            body,
            fixture.sha256,
            "owner-local",
            "course-local",
            "receipt-local",
            "intake-local",
            "provestx",
          ])
            assert.equal(JSON.stringify(raw).includes(secret), false);
          return readAcceptanceSample(raw);
        };
        const sample = read();
        assert.equal(
          sample.automaticGenerateExercises,
          fixture.generateExercises ? "enabled" : "disabled",
        );
        assert.equal(sample.automaticReviewRequired, 1);
        assert.equal(
          sample.draftRecallCount,
          fixture.generateExercises ? 1 : null,
        );
        assert.equal(sample.draftCompletionMatches, 1);
        assert.equal(sample.modelDurationMsTotal, 1234);
        assert.equal(sample.committedReceiptCount, 1);
        assert.equal(sample.chosenCourseMatchesVersion, 1);
        assert.equal(sample.archiveOperationCount, 1);
        assert.equal(sample.archiveTaskCount, 0);
        const facts = queueAcceptance(sample, choice);
        assert.equal(facts.exerciseChoiceMatches, true);
        assert.equal(facts.expectedQuestionsObserved, true);
        assert.equal(facts.archivedToChosenCourse, true);
        if (!fixture.generateExercises) {
          for (const [questions, expected] of [
            [null, false],
            [{}, false],
            [[], true],
          ]) {
            draft.value.recallQuestions = questions;
            save();
            db.prepare(
              "UPDATE material_intake_operations SET receipt=? WHERE operation_id='draft-op'",
            ).run(JSON.stringify({ modelJob: payload.status.modelJob, draft }));
            assert.equal(read().draftCompletionMatches, 1);
            assert.equal(
              queueAcceptance(read(), choice).expectedQuestionsObserved,
              expected,
            );
          }
          delete draft.value.recallQuestions;
          save();
          db.prepare(
            "UPDATE material_intake_operations SET receipt=? WHERE operation_id='draft-op'",
          ).run(JSON.stringify({ modelJob: payload.status.modelJob, draft }));
        }
        for (const raw of [
          query("a".repeat(64)),
          query(fixture.sha256, "provest"),
          query(fixture.sha256, "provestx", "2026-10-24T11:12:13.457Z"),
        ]) {
          assert.equal(raw.matchedCount, 0);
          assert.equal(raw.sample, null);
          assert.equal(raw.sampleDetails, null);
        }
        payload.autoProcess.generateExercises = "false";
        save();
        assert.equal(read().automaticGenerateExercises, "unrecognized");
        assert.equal(
          queueAcceptance(read(), choice).exerciseChoiceMatches,
          false,
        );
        delete payload.autoProcess.generateExercises;
        save();
        assert.equal(read().automaticGenerateExercises, "none");
        payload.autoProcess.generateExercises = fixture.generateExercises;
        payload.status.modelJob.state = "unknown";
        save();
        assert.equal(
          queueAcceptance(read(), choice).expectedQuestionsObserved,
          false,
        );
        payload.status.modelJob.state = "complete";
        payload.autoProcess.state = body;
        save();
        assert.equal(read().automaticState, "unrecognized");
        assert.equal(
          queueAcceptance(read(), choice).archivedToChosenCourse,
          false,
        );
        payload.autoProcess.state = "archived";
        save();
        archive.taskIds = ["task-local"];
        saveArchive();
        assert.equal(
          queueAcceptance(read(), choice).archivedToChosenCourse,
          false,
        );
        archive.taskIds = [];
        archive.uploadReceiptId = "other-receipt";
        saveArchive();
        assert.equal(read().archiveOperationCount, 0);
        assert.equal(
          queueAcceptance(read(), choice).archivedToChosenCourse,
          false,
        );
        db.prepare(
          "UPDATE material_upload_receipts SET revoked_at='2026-10-17T12:00:00.000Z'",
        ).run();
        assert.equal(read().committedReceiptCount, 0);
        db.prepare(
          "INSERT INTO material_intakes SELECT 'duplicate',owner_id,json_set(payload,'$.status.intakeId','duplicate'),state,attempt FROM material_intakes",
        ).run();
        const duplicate = query();
        assert.equal(duplicate.matchedCount, 2);
        assert.equal(duplicate.sample, null);
        assert.equal(duplicate.sampleDetails, null);
      } finally {
        db.close();
      }
    });
  }
});

test("acceptance query is one fixed bound SELECT and structured output is fail closed", () => {
  assert.equal(
    queueSamples["queue-off"].sha256,
    "e19c025429d8047f90b848071194fadc152b4d47abbb37fa20a3700a5f55c10a",
  );
  assert.equal(
    queueSamples["queue-on"].sha256,
    "4da6a7b9b63bc39bfa889d0d92c9f63403a3d83bc63060e97a7107e59734def0",
  );
  assert.match(acceptanceSql, /^WITH matched AS \(/);
  assert.doesNotMatch(
    acceptanceSql,
    /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|PRAGMA|ATTACH)\b|;/i,
  );
  assert.equal((acceptanceSql.match(/\?/g) || []).length, 4);
  const argumentCounts = [];
  for (const match of acceptanceSql.matchAll(/json_object\(/g)) {
    let depth = 1,
      quoted = false,
      count = 1;
    for (let i = match.index + match[0].length; i < acceptanceSql.length; i++) {
      const char = acceptanceSql[i];
      if (char === "'") {
        if (quoted && acceptanceSql[i + 1] === "'") i++;
        else quoted = !quoted;
      } else if (!quoted) {
        if (char === "(") depth++;
        if (char === ")" && --depth === 0) break;
        if (char === "," && depth === 1) count++;
      }
    }
    argumentCounts.push(count);
  }
  assert.deepEqual(argumentCounts, [40, 88]);
  assert.equal(
    argumentCounts.reduce((a, b) => a + b, 0),
    128,
  );
  assert.ok(argumentCounts.every((count) => count <= 88));
  for (const bad of [
    { matchedCount: 0, sample: null, sampleDetails: "{}" },
    { matchedCount: 1, sample: "{}", sampleDetails: null },
    { matchedCount: 1, sample: "[]", sampleDetails: "{}" },
    {
      matchedCount: 1,
      sample: '{"state":"committed"}',
      sampleDetails: '{"state":"committed"}',
    },
  ])
    assert.throws(() => readAcceptanceSample(bad), /STRUCTURE_INVALID/);
  assert.throws(
    () => exact({ unexpected: "private" }, acceptanceSpec),
    /STRUCTURE_INVALID/,
  );
  assert.throws(() => queueAcceptance({}, "arbitrary-hash"), /INPUT_INVALID/);
});

test("runner scope, fixed sample inputs and D1 read-only metadata stay enforced", async (t) => {
  // Synthetic runner environment and fetch only: no credentials, network or files.
  const run = async (overrides = {}, resultOverrides = {}) => {
    const requests = [],
      output = [];
    const sandbox = {
      process: {
        env: {
          GITHUB_ACTIONS: "true",
          GITHUB_REPOSITORY: "provestx/unnc-year1",
          GITHUB_EVENT_NAME: "workflow_dispatch",
          GITHUB_REF: "refs/heads/codex/diagnose-intake-quota-20261017",
          RUNNER_TEMP: "/synthetic-runner",
          CLOUDFLARE_API_TOKEN: "SYNTHETIC_NOT_A_CREDENTIAL",
          DIAGNOSTIC_MODE: "acceptance",
          DIAGNOSTIC_USERNAME: "provestx",
          DIAGNOSTIC_RETENTION: "2026-10-24T11:12:13.456Z",
          DIAGNOSTIC_SAMPLE: "queue-off",
          ...overrides,
        },
      },
      fs: { mkdirSync() {}, writeFileSync() {} },
      path: {
        join: (...parts) => parts.join("/"),
        dirname: () => "/synthetic-runner",
      },
      AbortSignal: { timeout() {} },
      fetch: async (endpoint, options) => {
        requests.push({ endpoint, options });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: [
              {
                success: true,
                meta: { rows_written: 0, changed_db: false },
                results: [
                  { matchedCount: 0, sample: null, sampleDetails: null },
                ],
                ...resultOverrides,
              },
            ],
          }),
        };
      },
      console: { log: (value) => output.push(value) },
    };
    await vm.runInNewContext(
      `(async () => {${source.replace(/^import .*;\n/gm, "")}\n})()`,
      sandbox,
    );
    assert.equal(output.length, 1);
    assert.equal(output[0].includes("SYNTHETIC_NOT_A_CREDENTIAL"), false);
    return { report: JSON.parse(output[0]), requests };
  };
  await t.test("Mac scope never fetches", async () => {
    const result = await run({ GITHUB_ACTIONS: "false" });
    assert.equal(result.report.code, "RUNNER_SCOPE_REQUIRED");
    assert.equal(result.requests.length, 0);
  });
  for (const [name, overrides] of [
    ["unlisted sample", { DIAGNOSTIC_SAMPLE: "arbitrary-source" }],
    ["unlisted account", { DIAGNOSTIC_USERNAME: "other-owner" }],
    [
      "noncanonical retention",
      { DIAGNOSTIC_RETENTION: "2026-02-30T11:12:13.456Z" },
    ],
  ])
    await t.test(name, async () => {
      const result = await run(overrides);
      assert.equal(result.report.code, "INPUT_INVALID");
      assert.equal(result.requests.length, 0);
    });
  await t.test(
    "one fixed SELECT binds the selected fixture hash twice",
    async () => {
      const result = await run();
      assert.equal(result.report.code, "TARGET_NOT_UNIQUE_DETAILS_SKIPPED");
      assert.equal(result.requests.length, 1);
      const request = JSON.parse(result.requests[0].options.body);
      assert.equal(request.sql, acceptanceSql);
      assert.deepEqual(request.params, [
        "provestx",
        "2026-10-24T11:12:13.456Z",
        queueSamples["queue-off"].sha256,
        queueSamples["queue-off"].sha256,
      ]);
      assert.equal(result.report.queryCount, 1);
    },
  );
  await t.test(
    "missing read-only attestation is refused without raw response",
    async () => {
      const result = await run(
        {},
        {
          meta: { rows_written: 1, changed_db: true },
          privateField: "PRIVATE_RESPONSE_BODY",
        },
      );
      assert.equal(result.report.code, "D1_READ_ONLY_UNCONFIRMED");
      assert.equal(
        JSON.stringify(result.report).includes("PRIVATE_RESPONSE_BODY"),
        false,
      );
    },
  );
});
