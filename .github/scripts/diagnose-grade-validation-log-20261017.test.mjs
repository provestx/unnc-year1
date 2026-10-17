// Mocked Cloudflare telemetry responses only: no network, business data or AI.
import assert from "node:assert/strict";
import test from "node:test";
import {
  gradeValidationLog,
  logTimeframe,
  logTarget,
} from "./diagnose-grade-validation-log-20261017.mjs";

const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/codex/diagnose-intake-quota-20261017",
  DIAGNOSTIC_MODE: "grade-validation-log",
  RUNNER_TEMP: "/tmp/local-only",
  CLOUDFLARE_API_TOKEN: "PRIVATE_LOCAL_ONLY",
};
const ids = [
  "326387be-51ef-4ef5-a262-8a22db602366",
  "89b30b27-566f-4c99-ac6c-ef45332aaa27",
  "a3aa5212-4178-4e1f-9656-b313fcbbd9b0",
];
const event = {
  step: "model_execution",
  phase: "response_validation",
  code: "UNSAFE_OUTPUT",
  status: 422,
  validationStage: "envelope",
  reason: "envelope_finish",
};
const keys = [
  "$metadata.service",
  "$metadata.trigger",
  "$metadata.message",
].map((key) => ({ key, type: "string" }));
const ok = (value) => ({ status: 200, ok: true, json: async () => value });
const keyReply = (value = keys) => ok({ success: true, result: value });
function queryPayload(raw = JSON.stringify(event), changes = {}) {
  return {
    success: true,
    result: {
      run: { dry: true, status: "COMPLETED" },
      calculations: [
        {
          alias: "eventCount",
          aggregates: [
            {
              count: 1,
              sampleInterval: 1,
              value: 1,
              groups: [{ key: "$metadata.message", value: raw }],
              ...changes,
            },
          ],
        },
      ],
    },
  };
}
function server(second = ok(queryPayload()), first = keyReply()) {
  const requests = [];
  return {
    requests,
    async fetch(url, options) {
      requests.push({ url, options });
      assert.ok(
        requests.length <= 2,
        "no retry or third request is authorized",
      );
      return requests.length === 1 ? first : second;
    },
  };
}
function redacted(report) {
  const text = JSON.stringify(report);
  for (const value of [
    ...ids,
    "PRIVATE_",
    "SELECT secret",
    "Bearer ",
    "rawResponse",
    "providerBody",
  ])
    assert.equal(
      text.includes(value),
      false,
      "private data must never enter a report",
    );
}
async function rejected(payload) {
  const mock = server(ok(payload));
  const report = await gradeValidationLog(env, mock.fetch);
  assert.equal(report.status, "failed");
  assert.equal(report.diagnostic, undefined);
  assert.equal(mock.requests.length, 2);
  redacted(report);
}

test("fixed log case sends only keys discovery and one dry aggregate query, then projects four safe fields", async () => {
  const mock = server();
  const report = await gradeValidationLog(env, mock.fetch);
  assert.equal(mock.requests.length, 2);
  assert.equal(report.status, "completed");
  assert.equal(report.code, "FIXED_GRADE_VALIDATION_LOG_READ");
  assert.equal(report.requestCount, 2);
  assert.equal(report.matchedLogCount, 1);
  assert.equal(report.unsampledLogCount, 1);
  assert.equal(report.uuidCorrelationVerified, false);
  assert.deepEqual(
    Object.keys(report).sort(),
    [
      "scope",
      "status",
      "code",
      "requestCount",
      "checks",
      "confirmedKeyCount",
      "matchedLogCount",
      "unsampledLogCount",
      "diagnostic",
      "uuidCorrelationVerified",
    ].sort(),
  );
  assert.deepEqual(report.diagnostic, {
    phase: "response_validation",
    code: "UNSAFE_OUTPUT",
    validationStage: "envelope",
    reason: "envelope_finish",
  });
  assert.ok(Object.isFrozen(logTimeframe));
  assert.ok(Object.isFrozen(logTarget));
  const timeframe = {
    from: Date.parse("2026-10-17T15:11:28Z"),
    to: Date.parse("2026-10-17T15:11:31Z"),
  };
  assert.deepEqual(logTimeframe, timeframe);
  assert.equal(timeframe.to - timeframe.from, 3000);
  assert.deepEqual(JSON.parse(mock.requests[0].options.body), {
    ...timeframe,
    limit: 10,
    filters: [
      {
        key: "$metadata.service",
        type: "string",
        operation: "eq",
        value: "unncstudy-workbench",
      },
    ],
    keyNeedle: {
      value: "^\\$metadata[.](?:service|trigger|message)$",
      isRegex: true,
      matchCase: false,
    },
  });
  assert.deepEqual(JSON.parse(mock.requests[1].options.body), {
    queryId: "unnc-grade-validation-20261017",
    timeframe,
    dry: true,
    chartType: "aggregate",
    ignoreSeries: true,
    limit: 2,
    view: "calculations",
    parameters: {
      filterCombination: "and",
      limit: 2,
      filters: [
        {
          key: "$metadata.service",
          type: "string",
          operation: "eq",
          value: "unncstudy-workbench",
        },
        {
          key: "$metadata.trigger",
          type: "string",
          operation: "regex",
          value:
            "^POST (?:https://unncstudy[.]online)?/api/local/v2/learning/grade$",
        },
        {
          key: "$metadata.message",
          type: "string",
          operation: "regex",
          value: String.raw`^\{"step":"model_execution","phase":"response_validation",`,
        },
      ],
      calculations: [{ operator: "count", alias: "eventCount" }],
      groupBys: [{ type: "string", value: "$metadata.message" }],
    },
  });
  assert.ok(mock.requests[0].url.endsWith("/keys"));
  assert.ok(mock.requests[1].url.endsWith("/query"));
  for (const { url, options } of mock.requests) {
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.match(
      url,
      /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[a-f0-9]+\/workers\/observability\/telemetry\/(?:keys|query)$/,
    );
    for (const id of ids) assert.equal(options.body.includes(id), false);
    assert.equal(options.body.includes("PRIVATE_"), false);
  }
  redacted(report);
});

test("invalid runner or mode performs no request; missing discovery keys stops after its first request", async () => {
  for (const key of Object.keys(env)) {
    const report = await gradeValidationLog({ ...env, [key]: "" }, () =>
      assert.fail("network"),
    );
    assert.equal(report.status, "failed");
    assert.equal(report.diagnostic, undefined);
    redacted(report);
  }
  for (const discovery of [
    [],
    keys.slice(1),
    [{ key: "$metadata.message", type: "number" }],
  ]) {
    const mock = server(undefined, keyReply(discovery));
    const report = await gradeValidationLog(env, mock.fetch);
    assert.equal(mock.requests.length, 1);
    assert.equal(report.status, "failed");
    assert.equal(report.diagnostic, undefined);
    redacted(report);
  }
});

test("permission or HTTP refusal never reads its private body and never retries either stage", async () => {
  for (const failureAt of [1, 2]) {
    for (const status of [401, 403, 500]) {
      const failure = {
        status,
        ok: false,
        json() {
          assert.fail("private body");
        },
        text() {
          assert.fail("private body");
        },
      };
      const mock =
        failureAt === 1 ? server(undefined, failure) : server(failure);
      const report = await gradeValidationLog(env, mock.fetch);
      assert.equal(mock.requests.length, failureAt);
      assert.equal(report.status, "failed");
      assert.equal(report.diagnostic, undefined);
      redacted(report);
    }
  }
  const mock = server({
    status: 200,
    ok: true,
    json() {
      throw Error("PRIVATE_TOKEN SELECT secret");
    },
  });
  const report = await gradeValidationLog(env, mock.fetch);
  assert.equal(report.status, "failed");
  assert.equal(mock.requests.length, 2);
  redacted(report);
});

test("unknown code, stage and reason map to safe buckets; absent business reason is legitimate", async () => {
  for (const [rawEvent, expected] of [
    [
      {
        ...event,
        code: "PRIVATE_CODE",
        validationStage: "PRIVATE_STAGE",
        reason: "PRIVATE_REASON",
      },
      {
        phase: "response_validation",
        code: "unknown",
        validationStage: "unknown",
        reason: "unknown",
      },
    ],
    [
      {
        step: "model_execution",
        phase: "response_validation",
        code: "UNSAFE_OUTPUT",
        validationStage: "business",
      },
      {
        phase: "response_validation",
        code: "UNSAFE_OUTPUT",
        validationStage: "business",
        reason: "none",
      },
    ],
    [
      { ...event, schemaPath: "PRIVATE_PATH", schemaIssue: "PRIVATE_SCHEMA" },
      {
        phase: "response_validation",
        code: "UNSAFE_OUTPUT",
        validationStage: "envelope",
        reason: "envelope_finish",
      },
    ],
  ]) {
    const mock = server(ok(queryPayload(JSON.stringify(rawEvent))));
    const report = await gradeValidationLog(env, mock.fetch);
    assert.equal(report.status, "completed");
    assert.deepEqual(report.diagnostic, expected);
    redacted(report);
  }
});

test("non-dry, unfinished, sampled, ambiguous or non-unique aggregates yield no partial diagnostic", async () => {
  for (const run of [
    { dry: false, status: "COMPLETED" },
    { dry: true, status: "RUNNING" },
    { status: "COMPLETED" },
  ]) {
    const payload = queryPayload();
    payload.result.run = run;
    await rejected(payload);
  }
  for (const changes of [
    { count: 2 },
    { count: 0 },
    { value: 2 },
    { value: "1" },
    { sampleInterval: 2 },
    { sampleInterval: 0 },
  ])
    await rejected(queryPayload(undefined, changes));
  for (const kind of ["aggregate", "calculation", "group"]) {
    const payload = queryPayload();
    const calculation = payload.result.calculations[0];
    if (kind === "aggregate")
      calculation.aggregates.push(structuredClone(calculation.aggregates[0]));
    if (kind === "calculation")
      payload.result.calculations.push(structuredClone(calculation));
    if (kind === "group")
      calculation.aggregates[0].groups.push({
        key: "$metadata.message",
        value: JSON.stringify(event),
      });
    await rejected(payload);
  }
});

test("extra provider data, noncanonical or duplicate-key logs and invalid metadata cannot leak", async () => {
  const encoded = JSON.stringify(event);
  for (const raw of [
    JSON.stringify({ ...event, providerBody: "PRIVATE_ANSWER SELECT secret" }),
    JSON.stringify({ ...event, token: "PRIVATE_TOKEN" }),
    " " + encoded,
    encoded + "\n",
    encoded.slice(0, -1) + ',"code":"PRIVATE_DUPLICATE"}',
    JSON.stringify({ ...event, phase: "receipt_identity" }),
    JSON.stringify({ ...event, step: "PRIVATE_STEP" }),
    JSON.stringify({ ...event, status: "422" }),
    JSON.stringify({ ...event, status: 600 }),
    JSON.stringify({ ...event, schemaPath: "PRIVATE_".repeat(10000) }),
    "PRIVATE_TOKEN SELECT secret",
  ])
    await rejected(queryPayload(raw));
});

test("duplicate, oversized or malformed key discovery stops before any aggregate request", async () => {
  for (const discovery of [
    [...keys, keys[0]],
    Array.from({ length: 11 }, () => keys[0]),
    [{ key: "$metadata.service", type: "PRIVATE_TYPE" }],
    [{ key: "PRIVATE_".repeat(100), type: "string" }],
    { result: keys },
  ]) {
    const mock = server(undefined, keyReply(discovery));
    const report = await gradeValidationLog(env, mock.fetch);
    assert.equal(report.status, "failed");
    assert.equal(mock.requests.length, 1);
    assert.equal(report.diagnostic, undefined);
    redacted(report);
  }
});

test("invalid envelopes and thrown fetch errors are redacted without recovery requests", async () => {
  for (const payload of [
    { success: false, errors: [{ message: "PRIVATE_TOKEN SELECT secret" }] },
    { success: true },
    { success: true, result: null },
  ])
    await rejected(payload);
  let calls = 0;
  const report = await gradeValidationLog(env, async () => {
    calls++;
    throw Error("PRIVATE_LOCAL_ONLY SELECT secret");
  });
  assert.equal(report.status, "failed");
  assert.equal(calls, 1);
  assert.equal(report.diagnostic, undefined);
  redacted(report);
});
