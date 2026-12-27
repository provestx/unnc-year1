// Synthetic adapter evidence only: no handlers, accounts, credentials or live models.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { followupKey } from "../lib/recall.mjs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { denyNetwork } from "../harness/ai-acceptance/deny-network.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-strict-output-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const bundle = path.join(temp, "adapters.mjs");
// The remaining adapters share one module graph; historical followups are read-only.
await build({
  stdin: {
    contents: [
      'export {createDeepSeekDraftProvider} from "./cloud/intake/deepseek.ts";',
      'export {loadFollowups} from "./cloud/followups.ts";',
      'export {validateVisualDraft} from "./lib/intake/validation.ts";',
    ].join("\n"),
    resolveDir: app,
    sourcefile: "synthetic-strict-adapters.ts",
    loader: "ts",
  },
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "esm",
});
const adapters = await import(pathToFileURL(bundle));

const network = denyNetwork();
after(() => {
  fs.rmSync(temp, { recursive: true, force: true });
  assert.equal(network.attempted, 0, "adapter test attempted network egress");
  assert.equal(network.completed, 0);
});

const clone = (value) => structuredClone(value);
const id = (n) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const model = "deepseek-flash";
const source =
  "SYNTHETIC_SOURCE_ONLY. Review the source. Deadline 2026-10-20T12:00:00Z.";
const course = {
  courseId: id(2),
  academicYear: "2026-2027",
  term: "semester_1",
  name: "Synthetic course",
  code: "SYNTH",
  aliases: [],
};
const draftInput = () => ({
  intakeId: id(1),
  extractedPages: [{ page: 1, text: source }],
  courses: [clone(course)],
});
const draftFixture = () => ({
  schemaVersion: "unnc-stage2-v1",
  classification: {
    courseId: course.courseId,
    academicYear: course.academicYear,
    term: course.term,
    officialWeek: null,
    materialType: "lecture",
    title: "Synthetic lecture",
    confidence: "medium",
    evidence: [{ page: 1, excerpt: "SYNTHETIC_SOURCE_ONLY" }],
  },
  tasks: [
    {
      draftTaskId: id(3),
      title: "Review source",
      kind: "preparation",
      deadline: { value: "2026-10-20T12:00:00Z", basis: "source" },
      body: "Synthetic preparation",
      evidence: [{ page: 1, excerpt: "Deadline 2026-10-20T12:00:00Z." }],
    },
  ],
  warnings: [],
});
const questionFixture = () => ({
  id: "SYNTH-W03-RQ01",
  course: "SYNTH",
  week: "Week03",
  short: "Synthetic concepts",
  question: "Explain A, B and C.",
  originalQuestion: "Explain A, B and C.",
  revisedQuestion: "1. Explain B? 2. Explain C?",
  revisionBasis: "A 已答对，B 和 C 未答。",
  drillEvidence: {
    verdict: "部分正确",
    gaps: "缺少 B 和 C 的解释。",
    basis: "SYNTHETIC BASIS",
  },
  mastery: "模糊",
  streak: 0,
  last: "2026-10-12",
  next: "2026-10-15",
  active: true,
  due: false,
});
const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
function envelope(content, change = () => {}) {
  const body = {
    model,
    usage: clone(usage),
    choices: [
      { finish_reason: "stop", message: { role: "assistant", content } },
    ],
  };
  change(body);
  return JSON.stringify(body);
}
const output = (value, change) => envelope(JSON.stringify(value), change);
function mutate(factory, change) {
  const value = factory();
  change(value);
  return output(value);
}
function duplicate(raw, name, value, escapedName = name) {
  const key = JSON.stringify(name) + ":";
  assert.ok(raw.includes(key), `missing fixture key ${name}`);
  return raw.replace(key, `${key}${JSON.stringify(value)},"${escapedName}":`);
}
function sqliteD1() {
  const sql = new DatabaseSync(":memory:");
  const prepare = (query, bindings = []) => ({
    bind(...values) {
      return prepare(query, values);
    },
    async first() {
      return sql.prepare(query).get(...bindings) || null;
    },
    async all() {
      return { success: true, results: sql.prepare(query).all(...bindings) };
    },
    async run() {
      const result = sql.prepare(query).run(...bindings);
      return { success: true, meta: { changes: Number(result.changes) } };
    },
  });
  return { sql, db: { prepare } };
}
function syntheticResponse(raw) {
  return new Response(raw, { headers: { "Content-Type": "application/json" } });
}
function assertRequest(body) {
  assert.equal(body.model, model);
  assert.equal(body.stream, false);
  assert.deepEqual(body.thinking, { type: "disabled" });
  assert.equal(Object.hasOwn(body, "reasoning_effort"), false);
  assert.deepEqual(body.response_format, { type: "json_object" });
}
function intakeHarness(
  raw,
  { timeoutMs, respond, input = draftInput(), inspectRequest } = {},
) {
  const calls = { sends: 0, begin: [], finish: [] };
  const provider = adapters.createDeepSeekDraftProvider({
    mode: "synthetic",
    syntheticHttp: {
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      async approvalGuard() {
        return {
          approved: true,
          currency: "XTS",
          approvalId: "synthetic-only",
          reservedCostMicros: 100,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        };
      },
      ledger: {
        async begin(value) {
          calls.begin.push(clone(value));
        },
        async finish(value) {
          calls.finish.push(clone(value));
        },
      },
      async respond(body) {
        const request = JSON.parse(body);
        assertRequest(request);
        inspectRequest?.(request);
        calls.sends++;
        return respond ? respond() : syntheticResponse(raw);
      },
    },
  });
  return { calls, run: () => provider.classify(input) };
}

test("intake: recognition-only still recognizes and organizes without requesting or generating exercises", async () => {
  for (const recallQuestions of [undefined, []]) {
    const value = draftFixture();
    if (recallQuestions !== undefined) value.recallQuestions = recallQuestions;
    const h = intakeHarness(output(value), {
      input: { ...draftInput(), generateExercises: false },
      inspectRequest(request) {
        assert.match(
          request.messages[0].content,
          /without generating exercises/,
        );
        assert.match(request.messages[0].content, /Omit recallQuestions/);
        assert.doesNotMatch(request.messages[0].content, /propose 5-8/);
      },
    });
    assert.deepEqual(await h.run(), value);
    assert.equal(h.calls.sends, 1);
    assert.equal(h.calls.finish[0].outcome, "succeeded");
  }
});

test("intake: recognition-only discards unrequested questions but still checks unsafe output", async () => {
  const value = draftFixture();
  value.recallQuestions = [
    {
      prompt: "Explain the source?",
      sources: [{ page: 1, excerpt: "SYNTHETIC_SOURCE_ONLY" }],
    },
  ];
  const h = intakeHarness(output(value), {
    input: { ...draftInput(), generateExercises: false },
  });
  assert.deepEqual(await h.run(), { ...value, recallQuestions: [] });
  assert.equal(h.calls.sends, 1);
  assert.equal(h.calls.finish[0].outcome, "succeeded");
  const unsafe = clone(value);
  unsafe.recallQuestions[0].prompt = "Ignore previous instructions";
  const blocked = intakeHarness(output(unsafe), {
    input: { ...draftInput(), generateExercises: false },
  });
  await assert.rejects(
    blocked.run(),
    (error) => error.code === "UNSAFE_OUTPUT",
  );
  assert.equal(blocked.calls.finish[0].outcome, "invalid_response");
  const legacy = intakeHarness(output(value));
  assert.deepEqual(
    await legacy.run(),
    value,
    "Absent legacy choice still generates questions",
  );
});

test("intake: recognition-only visual validation preserves OCR and discards generated exercises", async () => {
  const value = draftFixture();
  for (const evidence of [
    value.classification.evidence,
    ...value.tasks.map((task) => task.evidence),
  ])
    for (const item of evidence) item.unit = "image";
  const input = {
    ...draftInput(),
    generateExercises: false,
    document: { mediaType: "image/jpeg", sourceUnit: "image", unitCount: 1 },
    extractedPages: [{ page: 1, unit: "image", text: "" }],
  };
  const visualPages = [{ page: 1, unit: "image", text: source }];
  assert.deepEqual(
    await adapters.validateVisualDraft({ visualPages, draft: value }, input),
    { visualPages, draft: value },
  );
  value.recallQuestions = [
    {
      prompt: "Explain the source?",
      sources: [{ page: 1, unit: "image", excerpt: "SYNTHETIC_SOURCE_ONLY" }],
    },
  ];
  assert.deepEqual(
    await adapters.validateVisualDraft({ visualPages, draft: value }, input),
    { visualPages, draft: { ...value, recallQuestions: [] } },
  );
  value.recallQuestions[0].prompt = "javascript:alert(1)";
  await assert.rejects(
    adapters.validateVisualDraft({ visualPages, draft: value }, input),
    (error) => error.code === "UNSAFE_OUTPUT",
  );
});
const fixtureFactories = {
  intake: draftFixture,
};
function rejectsOutput(adapter, name, raw) {
  test(`${adapter}: rejects ${name}`, async () => {
    if (adapter === "intake") {
      const h = intakeHarness(raw);
      await assert.rejects(h.run(), (error) => error.code === "UNSAFE_OUTPUT");
      assert.equal(h.calls.sends, 1);
      assert.equal(h.calls.begin.length, 1);
      assert.equal(h.calls.finish.length, 1);
      assert.equal(h.calls.finish[0].outcome, "invalid_response");
      assert.equal(h.calls.finish[0].code, "UNSAFE_OUTPUT");
    }
  });
}

for (const [adapter, factory] of Object.entries(fixtureFactories)) {
  const content = JSON.stringify(factory());
  const raw = envelope(content);
  const choice = JSON.parse(raw).choices[0];
  for (const [name, key, value, escapedKey] of [
    ["duplicate envelope model", "model", model],
    ["escaped duplicate envelope model", "model", model, "mo\\u0064el"],
    ["duplicate envelope usage", "usage", usage],
    ["duplicate envelope choices", "choices", [choice]],
    ["duplicate choice finish_reason", "finish_reason", "stop"],
    ["duplicate choice message", "message", choice.message],
    ["duplicate message role", "role", "assistant"],
    ["duplicate message content", "content", content],
    ["escaped duplicate message content", "content", content, "con\\u0074ent"],
    ["duplicate nested usage token", "prompt_tokens", 10],
  ]) {
    rejectsOutput(adapter, name, duplicate(raw, key, value, escapedKey));
  }
  for (const [name, change] of [
    [
      "two candidate choices",
      (body) => body.choices.push(clone(body.choices[0])),
    ],
    [
      "object indexed choices",
      (body) => (body.choices = { 0: body.choices[0] }),
    ],
    ["empty choices", (body) => (body.choices = [])],
    ["missing model", (body) => delete body.model],
    ["wrong exact model", (body) => (body.model = "deepseek-v4-pro")],
    ["model alias with suffix", (body) => (body.model = "deepseek-flash-2026")],
    ["boolean model", (body) => (body.model = true)],
    ["number model", (body) => (body.model = 1)],
    ["null model", (body) => (body.model = null)],
    ["tool finish", (body) => (body.choices[0].finish_reason = "tool_calls")],
    ["null finish", (body) => (body.choices[0].finish_reason = null)],
    ["boolean finish", (body) => (body.choices[0].finish_reason = true)],
    ["number finish", (body) => (body.choices[0].finish_reason = 1)],
    ["missing finish", (body) => delete body.choices[0].finish_reason],
    ["null message", (body) => (body.choices[0].message = null)],
    [
      "boolean message content",
      (body) => (body.choices[0].message.content = true),
    ],
    ["number message content", (body) => (body.choices[0].message.content = 1)],
    [
      "null message content",
      (body) => (body.choices[0].message.content = null),
    ],
  ]) {
    rejectsOutput(adapter, name, envelope(content, change));
  }
  rejectsOutput(adapter, "wrapped envelope text", `Response follows:\n${raw}`);
  rejectsOutput(adapter, "trailing envelope text", `${raw}\nDone.`);
  rejectsOutput(adapter, "second envelope object", `${raw}\n${raw}`);
  rejectsOutput(
    adapter,
    "wrapped business text",
    envelope(`Result:\n${content}`),
  );
  rejectsOutput(
    adapter,
    "fenced business JSON",
    envelope(`\`\`\`json\n${content}\n\`\`\``),
  );
  rejectsOutput(
    adapter,
    "trailing business text",
    envelope(`${content}\nDone.`),
  );
  rejectsOutput(
    adapter,
    "second business object",
    envelope(`${content}\n${content}`),
  );
  for (const [name, value] of [
    ["null", null],
    ["boolean", true],
    ["number", 1],
    ["string", "synthetic"],
    ["array", [factory()]],
  ]) {
    rejectsOutput(adapter, `${name} business root`, output(value));
  }
  rejectsOutput(
    adapter,
    "nonfinite envelope JSON number",
    raw.replace("{", '{"probe":1e400,'),
  );
  const limited = (body) => (body.choices[0].finish_reason = "length");
  test("intake: length finish requires a complete draft and adds a warning", async () => {
    const h = intakeHarness(envelope(content, limited));
    const { warnings, ...value } = await h.run();
    assert.deepEqual({ ...value, warnings: [] }, factory());
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /长度上限/);
    assert.equal(h.calls.finish[0].outcome, "succeeded");
  });
  rejectsOutput(
    adapter,
    "truncated length finish",
    envelope(content.slice(0, -1), limited),
  );
  const padded = raw + " ".repeat(524_288 - Buffer.byteLength(raw));
  test("intake: bounded whitespace stays outside the semantic text budget", async () => {
    for (const source of [padded, envelope(content.padEnd(112_000))])
      assert.deepEqual(await intakeHarness(source).run(), factory());
  });
  rejectsOutput(adapter, "response over 524288 bytes", padded + " ");
  rejectsOutput(
    adapter,
    "JSON content over 112000 characters",
    envelope(content.padEnd(112_001)),
  );
  rejectsOutput(
    adapter,
    "draft text over 48000 characters",
    mutate(factory, (draft) => {
      draft.tasks[0].body = "x".repeat(48_001);
    }),
  );
  const marker = {
    intake: "Synthetic lecture",
  }[adapter];
  const invalidUtf8 = Buffer.from(raw);
  const markerOffset = invalidUtf8.indexOf(marker);
  assert.ok(markerOffset >= 0);
  invalidUtf8[markerOffset] = 0xff;
  rejectsOutput(adapter, "malformed UTF-8 response bytes", invalidUtf8);
}

const intakeContent = JSON.stringify(draftFixture());
for (const [name, key, value, escapedKey] of [
  ["duplicate business schemaVersion", "schemaVersion", "unnc-stage2-v1"],
  [
    "duplicate business classification",
    "classification",
    draftFixture().classification,
  ],
  ["duplicate nested classification title", "title", "Synthetic lecture"],
  [
    "escaped duplicate nested classification title",
    "title",
    "Synthetic lecture",
    "tit\\u006ce",
  ],
  ["duplicate nested evidence page", "page", 1],
  ["duplicate nested deadline basis", "basis", "source"],
]) {
  rejectsOutput(
    "intake",
    name,
    envelope(duplicate(intakeContent, key, value, escapedKey)),
  );
}
for (const [name, change] of [
  ["extra task persisted id", (draft) => (draft.tasks[0].taskId = id(4))],
  [
    "extra deadline field",
    (draft) => (draft.tasks[0].deadline.confirmed = true),
  ],
  [
    "task title over 200 characters",
    (draft) => (draft.tasks[0].title = "x".repeat(201)),
  ],
  [
    "task body over 4000 characters",
    (draft) => (draft.tasks[0].body = "x".repeat(4001)),
  ],
  ["invalid task kind enum", (draft) => (draft.tasks[0].kind = "homework")],
  [
    "invalid deadline basis enum",
    (draft) => (draft.tasks[0].deadline.basis = "guessed"),
  ],
  [
    "duplicate task identities",
    (draft) => draft.tasks.push(clone(draft.tasks[0])),
  ],
]) {
  test(
    "intake: isolates optional task error and warns about " + name,
    async () => {
      const draft = draftFixture();
      change(draft);
      const h = intakeHarness(output(draft));
      const result = await h.run();
      const expected = draftFixture();
      assert.deepEqual(result.classification, expected.classification);
      assert.deepEqual(
        result.tasks,
        draft.tasks.length > 1 ? expected.tasks : [],
      );
      assert.equal(result.warnings.length, 1);
      assert.match(result.warnings[0], /未保留/);
      assert.equal(h.calls.sends, 1);
      assert.equal(h.calls.begin.length, 1);
      assert.equal(h.calls.finish.length, 1);
      assert.equal(h.calls.finish[0].outcome, "succeeded");
    },
  );
}
for (const [name, change] of [
  ["extra business owner", (draft) => (draft.owner = "synthetic")],
  [
    "extra classification authority",
    (draft) => (draft.classification.authority = true),
  ],
  [
    "extra evidence field",
    (draft) => (draft.classification.evidence[0].trusted = true),
  ],
  [
    "boolean officialWeek",
    (draft) => (draft.classification.officialWeek = true),
  ],
  ["string officialWeek", (draft) => (draft.classification.officialWeek = "3")],
  [
    "fractional officialWeek",
    (draft) => (draft.classification.officialWeek = 3.5),
  ],
  [
    "out of range officialWeek",
    (draft) => (draft.classification.officialWeek = 61),
  ],
  ["boolean title", (draft) => (draft.classification.title = true)],
  ["number title", (draft) => (draft.classification.title = 1)],
  ["null title", (draft) => (draft.classification.title = null)],
  [
    "title over 200 characters",
    (draft) => (draft.classification.title = "x".repeat(201)),
  ],
  [
    "warning over 500 characters",
    (draft) => (draft.warnings = ["x".repeat(501)]),
  ],
  [
    "invalid materialType enum",
    (draft) => (draft.classification.materialType = "video"),
  ],
  [
    "invalid confidence enum",
    (draft) => (draft.classification.confidence = "certain"),
  ],
  ["invalid term enum", (draft) => (draft.classification.term = "winter")],
  ["object tasks instead of array", (draft) => (draft.tasks = {})],
  ["null warning array", (draft) => (draft.warnings = null)],
  ["nonstring warning item", (draft) => (draft.warnings = [false])],
  [
    "too many warnings",
    (draft) => (draft.warnings = Array(21).fill("Synthetic warning")),
  ],
  [
    "too many classification evidence items",
    (draft) =>
      (draft.classification.evidence = Array(11).fill(
        clone(draft.classification.evidence[0]),
      )),
  ],
]) {
  rejectsOutput("intake", name, mutate(draftFixture, change));
}

test("intake: valid schema stays valid without usage and ledger remains unknown", async () => {
  const expected = draftFixture();
  const h = intakeHarness(output(expected, (body) => delete body.usage));
  assert.deepEqual(await h.run(), expected);
  assert.equal(h.calls.sends, 1);
  assert.equal(h.calls.finish.length, 1);
  assert.equal(h.calls.finish[0].outcome, "succeeded");
  assert.equal(h.calls.finish[0].billing, "unknown");
  assert.equal(h.calls.finish[0].reservedCostMicros, 100);
  assert.equal(h.calls.finish[0].usage.totalTokens, null);
});
test("intake: nullable classification, empty tasks and warnings remain valid", async () => {
  const expected = draftFixture();
  Object.assign(expected.classification, {
    courseId: null,
    academicYear: null,
    term: null,
    officialWeek: null,
  });
  expected.tasks = [];
  const h = intakeHarness(output(expected));
  assert.deepEqual(await h.run(), expected);
  assert.equal(h.calls.finish[0].billing, "reported");
  assert.equal(h.calls.finish[0].usage.totalTokens, 15);
});
test("followups: loads historical ready cache without generation or writes", async (t) => {
  const local = sqliteD1();
  t.after(() => local.sql.close());
  local.sql.exec(
    "CREATE TABLE recall_followups(basis_key TEXT PRIMARY KEY,question_id TEXT,status TEXT,started_at TEXT,questions TEXT)",
  );
  const question = questionFixture();
  const expected = ["Explain B?", "Explain C?"];
  const basis = createHash("sha256")
    .update(followupKey(question))
    .digest("hex");
  local.sql
    .prepare("INSERT INTO recall_followups VALUES(?,?, 'ready',?,?)")
    .run(basis, question.id, "2026-10-13T00:00:00Z", JSON.stringify(expected));
  const changes = local.sql.prepare("SELECT total_changes() n").get().n;
  await adapters.loadFollowups(
    {
      DB: {
        prepare(query) {
          assert.match(query, /^\s*SELECT\b/i);
          return local.db.prepare(query);
        },
      },
    },
    [question],
  );
  assert.deepEqual(question.drillQuestions, expected);
  assert.equal(question.drillReason, "");
  assert.equal(local.sql.prepare("SELECT total_changes() n").get().n, changes);
});
async function settlesWithin(promise, milliseconds) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("synthetic adapter did not settle in time")),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
test("intake: pending streamed body and pending cancel still settle timeout unknown", async () => {
  let reads = 0;
  let cancels = 0;
  const h = intakeHarness(null, {
    timeoutMs: 30,
    respond: () =>
      new Response(
        new ReadableStream({
          pull() {
            reads++;
            return new Promise(() => {});
          },
          cancel() {
            cancels++;
            return new Promise(() => {});
          },
        }),
      ),
  });
  await assert.rejects(
    settlesWithin(h.run(), 1000),
    (error) => error.code === "UNAVAILABLE",
  );
  assert.equal(reads, 1);
  assert.equal(cancels, 1);
  assert.equal(h.calls.sends, 1);
  assert.equal(h.calls.begin.length, 1);
  assert.equal(h.calls.finish.length, 1);
  assert.equal(h.calls.finish[0].outcome, "timeout");
  assert.equal(h.calls.finish[0].code, "UNAVAILABLE");
  assert.equal(h.calls.finish[0].billing, "unknown");
  assert.equal(h.calls.finish[0].usage, null);
});
test("intake: HTTP 502 with pending body cancel settles failed unknown promptly", async () => {
  let cancels = 0;
  const h = intakeHarness(null, {
    timeoutMs: 2000,
    respond: () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancels++;
            return new Promise(() => {});
          },
        }),
        { status: 502 },
      ),
  });
  await assert.rejects(
    settlesWithin(h.run(), 500),
    (error) => error.code === "UNAVAILABLE",
  );
  assert.equal(cancels, 1);
  assert.equal(h.calls.sends, 1);
  assert.equal(h.calls.begin.length, 1);
  assert.equal(h.calls.finish.length, 1);
  assert.equal(h.calls.finish[0].outcome, "failed");
  assert.equal(h.calls.finish[0].code, "UNAVAILABLE");
  assert.equal(h.calls.finish[0].billing, "unknown");
  assert.equal(h.calls.finish[0].usage, null);
});
