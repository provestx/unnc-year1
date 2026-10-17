// Synthetic adapter evidence only: no handlers, accounts, credentials or live models.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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
// One entry preserves the exact WeakMap used by grader and followups bindings.
await build({
  stdin: {
    contents: [
      'export {createDeepSeekDraftProvider} from "./cloud/intake/deepseek.ts";',
      'export {gradeItem} from "./cloud/grader.ts";',
      'export {generateFollowups,loadFollowups} from "./cloud/followups.ts";',
      'export {bindSyntheticModelCompletion} from "./cloud/model-egress.ts";',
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
const today = "2026-10-13";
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
const gradeFixture = () => ({
  verdict: "部分正确",
  core_error: false,
  substantive: false,
  gaps: "缺少 B 和 C 的解释。",
  misconceptions: "",
  key_points: ["解释 B。", "解释 C。"],
  knowledge_point: "Synthetic concepts",
  basis: "SYNTHETIC BASIS",
  uncertain: "",
  next_stem: "1. Explain B? 2. Explain C?",
  next_questions: ["Explain B?", "Explain C?"],
});
const followupFixture = () => ({ questions: ["Explain B?", "Explain C?"] });
const itemFixture = (answer = "Synthetic answer.") => ({
  id: "SYNTH-W03-RQ01",
  course: "SYNTH",
  week: "Week03",
  question: "Explain A, B and C.",
  answer,
  state: "answered",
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
  assert.deepEqual(body.thinking, { type: "enabled" });
  assert.equal(body.reasoning_effort, "low");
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

test("intake: recognition-only rejects generated questions instead of silently discarding them", async () => {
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
  await assert.rejects(h.run(), (error) => error.code === "UNSAFE_OUTPUT");
  assert.equal(h.calls.sends, 1);
  assert.equal(h.calls.finish[0].outcome, "invalid_response");
  const legacy = intakeHarness(output(value));
  assert.deepEqual(
    await legacy.run(),
    value,
    "Absent legacy choice still generates questions",
  );
});

test("intake: recognition-only visual validation preserves OCR and rejects generated exercises", async () => {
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
  await assert.rejects(
    adapters.validateVisualDraft({ visualPages, draft: value }, input),
    (error) => error.code === "UNSAFE_OUTPUT",
  );
});
function graderHarness(raw) {
  const env = {};
  const calls = { sends: 0 };
  adapters.bindSyntheticModelCompletion(env, async (body) => {
    assertRequest(body);
    calls.sends++;
    return syntheticResponse(raw);
  });
  return {
    calls,
    run: (item = itemFixture(), prev = undefined) =>
      adapters.gradeItem(env, item, prev, course.name, source, today),
  };
}
function followupHarness(raw, db) {
  const env = { DB: db };
  const calls = { sends: 0, revisions: 0 };
  adapters.bindSyntheticModelCompletion(env, async (body) => {
    assertRequest(body);
    calls.sends++;
    return syntheticResponse(
      typeof raw === "function" ? raw(calls.sends) : raw,
    );
  });
  return {
    env,
    calls,
    run: (question = questionFixture()) =>
      adapters.generateFollowups(env, question, async () => {
        calls.revisions++;
        return source;
      }),
  };
}
const fixtureFactories = {
  intake: draftFixture,
  grader: gradeFixture,
  followups: followupFixture,
};
function rejectsOutput(adapter, name, raw) {
  test(`${adapter}: rejects ${name}`, async (t) => {
    if (adapter === "intake") {
      const h = intakeHarness(raw);
      await assert.rejects(h.run(), (error) => error.code === "UNSAFE_OUTPUT");
      assert.equal(h.calls.sends, 1);
      assert.equal(h.calls.begin.length, 1);
      assert.equal(h.calls.finish.length, 1);
      assert.equal(h.calls.finish[0].outcome, "invalid_response");
      assert.equal(h.calls.finish[0].code, "UNSAFE_OUTPUT");
    } else if (adapter === "grader") {
      const h = graderHarness(raw);
      await assert.rejects(h.run());
      assert.equal(h.calls.sends, 1);
    } else {
      const local = sqliteD1();
      t.after(() => local.sql.close());
      const h = followupHarness(raw, local.db);
      await assert.rejects(h.run());
      assert.equal(h.calls.sends, 1);
      const rows = local.sql
        .prepare("SELECT status,questions FROM recall_followups")
        .all();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, "failed");
      assert.equal(rows[0].questions, null);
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
    ["length finish", (body) => (body.choices[0].finish_reason = "length")],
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
  rejectsOutput(
    adapter,
    "business content over 48000 characters",
    envelope(`${content}${" ".repeat(48_001)}`),
  );
  rejectsOutput(
    adapter,
    "response over 256000 bytes",
    `${" ".repeat(256_001)}${raw}`,
  );
  const marker = {
    intake: "Synthetic lecture",
    grader: "SYNTHETIC BASIS",
    followups: "Explain B?",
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
  ["extra business owner", (draft) => (draft.owner = "synthetic")],
  [
    "extra classification authority",
    (draft) => (draft.classification.authority = true),
  ],
  ["extra task persisted id", (draft) => (draft.tasks[0].taskId = id(4))],
  [
    "extra deadline field",
    (draft) => (draft.tasks[0].deadline.confirmed = true),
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
    "task title over 200 characters",
    (draft) => (draft.tasks[0].title = "x".repeat(201)),
  ],
  [
    "task body over 4000 characters",
    (draft) => (draft.tasks[0].body = "x".repeat(4001)),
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
  ["invalid task kind enum", (draft) => (draft.tasks[0].kind = "homework")],
  [
    "invalid deadline basis enum",
    (draft) => (draft.tasks[0].deadline.basis = "guessed"),
  ],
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
  [
    "duplicate task identities",
    (draft) => draft.tasks.push(clone(draft.tasks[0])),
  ],
]) {
  rejectsOutput("intake", name, mutate(draftFixture, change));
}

const gradeContent = JSON.stringify(gradeFixture());
for (const [name, key, value, escapedKey] of [
  ["duplicate verdict", "verdict", "部分正确"],
  ["escaped duplicate verdict", "verdict", "部分正确", "ver\\u0064ict"],
  ["duplicate core_error", "core_error", false],
  ["duplicate next_questions", "next_questions", gradeFixture().next_questions],
]) {
  rejectsOutput(
    "grader",
    name,
    envelope(duplicate(gradeContent, key, value, escapedKey)),
  );
}
rejectsOutput(
  "grader",
  "extra business field",
  mutate(gradeFixture, (grade) => (grade.mastery = "掌握")),
);
for (const field of Object.keys(gradeFixture())) {
  rejectsOutput(
    "grader",
    `missing ${field}`,
    mutate(gradeFixture, (grade) => delete grade[field]),
  );
}
for (const field of ["core_error", "substantive"]) {
  for (const value of ["false", 0, 1, null]) {
    rejectsOutput(
      "grader",
      `${field} has ${JSON.stringify(value)} instead of boolean`,
      mutate(gradeFixture, (grade) => (grade[field] = value)),
    );
  }
}
for (const [field, max] of [
  ["gaps", 1200],
  ["misconceptions", 1200],
  ["knowledge_point", 80],
  ["basis", 300],
  ["uncertain", 500],
  ["next_stem", 600],
]) {
  for (const value of [true, 1, null]) {
    rejectsOutput(
      "grader",
      `${field} has ${JSON.stringify(value)} instead of string`,
      mutate(gradeFixture, (grade) => (grade[field] = value)),
    );
  }
  rejectsOutput(
    "grader",
    `${field} over ${max} characters`,
    mutate(gradeFixture, (grade) => (grade[field] = "x".repeat(max + 1))),
  );
}
for (const [name, change] of [
  ["invalid verdict enum", (grade) => (grade.verdict = "基本正确")],
  ["null verdict", (grade) => (grade.verdict = null)],
  ["object key_points", (grade) => (grade.key_points = {})],
  ["null key_points", (grade) => (grade.key_points = null)],
  ["nonstring key_points item", (grade) => (grade.key_points = [true])],
  ["empty key_points item", (grade) => (grade.key_points = [" "])],
  [
    "key_points item over 300 characters",
    (grade) => (grade.key_points = ["x".repeat(301)]),
  ],
  [
    "more than eight key_points",
    (grade) =>
      (grade.key_points = Array.from(
        { length: 9 },
        (_, n) => `Synthetic point ${n}`,
      )),
  ],
  ["object next_questions", (grade) => (grade.next_questions = {})],
  ["null next_questions", (grade) => (grade.next_questions = null)],
  ["boolean next_questions item", (grade) => (grade.next_questions = [false])],
  ["number next_questions item", (grade) => (grade.next_questions = [1])],
  ["null next_questions item", (grade) => (grade.next_questions = [null])],
  ["empty next_questions item", (grade) => (grade.next_questions = [" "])],
  [
    "one character next_questions item",
    (grade) => (grade.next_questions = ["?"]),
  ],
  [
    "next_questions item over 600 characters",
    (grade) => (grade.next_questions = ["x".repeat(601)]),
  ],
  [
    "more than ten next_questions",
    (grade) =>
      (grade.next_questions = Array.from(
        { length: 11 },
        (_, n) => `Explain synthetic part ${n}?`,
      )),
  ],
  [
    "duplicate trimmed next_questions",
    (grade) => (grade.next_questions = ["Explain B?", " Explain B? "]),
  ],
]) {
  rejectsOutput("grader", name, mutate(gradeFixture, change));
}

const followupContent = JSON.stringify(followupFixture());
for (const [name, escapedKey] of [
  ["duplicate questions", "questions"],
  ["escaped duplicate questions", "que\\u0073tions"],
]) {
  rejectsOutput(
    "followups",
    name,
    envelope(
      duplicate(
        followupContent,
        "questions",
        followupFixture().questions,
        escapedKey,
      ),
    ),
  );
}
for (const [name, value] of [
  [
    "extra business field",
    { ...followupFixture(), answer: "Synthetic answer" },
  ],
  [
    "mixed nonempty questions and reason shape",
    { ...followupFixture(), reason: "Synthetic reason" },
  ],
  ["missing questions", {}],
  ["object questions", { questions: {} }],
  ["null questions", { questions: null }],
  ["boolean question item", { questions: [false] }],
  ["number question item", { questions: [1] }],
  ["null question item", { questions: [null] }],
  ["empty question item", { questions: [" "] }],
  ["one character question item", { questions: ["?"] }],
  ["question item over 600 characters", { questions: ["x".repeat(601)] }],
  [
    "more than ten questions",
    {
      questions: Array.from(
        { length: 11 },
        (_, n) => `Explain synthetic part ${n}?`,
      ),
    },
  ],
  [
    "duplicate trimmed questions",
    { questions: ["Explain B?", " Explain B? "] },
  ],
  ["empty questions without reason", { questions: [] }],
  ["empty reason", { questions: [], reason: "" }],
  ["whitespace reason", { questions: [], reason: "  " }],
  ["boolean reason", { questions: [], reason: true }],
  ["number reason", { questions: [], reason: 1 }],
  ["null reason", { questions: [], reason: null }],
  [
    "specific inability reason without ready cache",
    { questions: [], reason: "现有笔记没有足够依据生成可靠小问。" },
  ],
]) {
  rejectsOutput("followups", name, output(value));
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
test("grader: valid empty key_points and next_questions keep numbered stem fallback", async () => {
  const value = gradeFixture();
  value.key_points = [];
  value.next_questions = [];
  const result = await graderHarness(output(value)).run();
  assert.deepEqual(result.keyPoints, []);
  assert.deepEqual(result.nextQuestions, ["Explain B?", "Explain C?"]);
  assert.equal(result.nextQuestionsSource, value.next_stem);
  assert.equal(result.verdict, "部分正确");
  assert.equal(result.coreError, false);
  assert.equal(result.substantive, false);
  assert.equal(result.mastery, "模糊");
  assert.equal(result.next, "2026-10-16");
});
test("grader: empty questions with unnumbered stem remain valid", async () => {
  const value = gradeFixture();
  value.next_questions = [];
  value.next_stem = "Explain the remaining concept.";
  const result = await graderHarness(output(value)).run();
  assert.deepEqual(result.nextQuestions, []);
});
for (const answer of ["不会", "   "]) {
  test(`grader: ${JSON.stringify(answer)} answer overrides valid correct model verdict`, async () => {
    const value = gradeFixture();
    value.verdict = "正确";
    value.next_questions = [];
    const result = await graderHarness(output(value)).run(itemFixture(answer));
    assert.equal(result.verdict, "错误");
    assert.equal(result.coreError, true);
    assert.equal(result.substantive, true);
    assert.equal(result.mastery, "未掌握");
    assert.equal(result.streak, 0);
    assert.equal(result.next, "2026-10-14");
  });
}
for (const [
  name,
  verdict,
  coreError,
  substantive,
  previousStreak,
  mastery,
  streak,
  next,
  expectedSubstantive,
] of [
  ["correct first", "正确", false, false, 0, "掌握", 1, "2026-10-20", false],
  ["correct second", "正确", false, false, 1, "掌握", 2, "2026-10-27", false],
  ["correct third", "正确", false, false, 2, "掌握", 3, "2026-11-12", false],
  [
    "ordinary partial",
    "部分正确",
    false,
    false,
    2,
    "模糊",
    0,
    "2026-10-16",
    false,
  ],
  ["core partial", "部分正确", true, false, 2, "未掌握", 0, "2026-10-14", true],
  [
    "substantive partial",
    "部分正确",
    false,
    true,
    2,
    "模糊",
    0,
    "2026-10-16",
    true,
  ],
  ["wrong", "错误", false, false, 2, "未掌握", 0, "2026-10-14", true],
]) {
  test(`grader: retains ${name} schedule and substantive rule`, async () => {
    const value = gradeFixture();
    Object.assign(value, { verdict, core_error: coreError, substantive });
    const previous = { ...questionFixture(), streak: previousStreak };
    const result = await graderHarness(output(value)).run(
      itemFixture(),
      previous,
    );
    assert.equal(result.mastery, mastery);
    assert.equal(result.streak, streak);
    assert.equal(result.last, today);
    assert.equal(result.next, next);
    assert.equal(result.substantive, expectedSubstantive);
    if (verdict === "正确") assert.deepEqual(result.nextQuestions, []);
  });
}
test("grader: missing usage allows valid result without inferred tokens", async () => {
  const result = await graderHarness(
    output(gradeFixture(), (body) => delete body.usage),
  ).run();
  assert.equal(result.verdict, "部分正确");
  assert.equal(result.usage.totalTokens, null);
  assert.equal(result.usage.promptTokens, null);
  assert.equal(result.usage.completionTokens, null);
});
test("grader: accepts documented envelope metadata and exact text/array limits", async () => {
  const value = gradeFixture();
  Object.assign(value, {
    gaps: "g".repeat(1200),
    misconceptions: "m".repeat(1200),
    key_points: Array.from({ length: 8 }, (_, n) => `${n}${"k".repeat(299)}`),
    knowledge_point: "k".repeat(80),
    basis: "b".repeat(300),
    uncertain: "u".repeat(500),
    next_stem: "s".repeat(600),
    next_questions: Array.from(
      { length: 10 },
      (_, n) => `${n}${"q".repeat(599)}`,
    ),
  });
  const raw = output(value, (body) => {
    Object.assign(body, {
      id: "synthetic-only",
      object: "chat.completion",
      created: 1,
      system_fingerprint: "synthetic-only",
    });
    Object.assign(body.choices[0], { index: 0, logprobs: null });
    Object.assign(body.choices[0].message, {
      reasoning_content: null,
      tool_calls: [],
    });
  });
  const result = await graderHarness(raw).run();
  assert.equal(result.gaps.length, 1200);
  assert.equal(result.misconceptions.length, 1200);
  assert.deepEqual(result.keyPoints, value.key_points);
  assert.equal(result.knowledgePoint.length, 80);
  assert.equal(result.basis.length, 300);
  assert.equal(result.uncertain.length, 500);
  assert.equal(result.nextStem.length, 600);
  assert.deepEqual(result.nextQuestions, value.next_questions);
});
test("followups: accepts ten unique questions at 600 characters without usage", async (t) => {
  const local = sqliteD1();
  t.after(() => local.sql.close());
  const expected = Array.from(
    { length: 10 },
    (_, n) => `${n}${"q".repeat(599)}`,
  );
  const h = followupHarness(
    output({ questions: expected }, (body) => delete body.usage),
    local.db,
  );
  assert.deepEqual(await h.run(), { nextQuestions: expected });
  assert.equal(
    local.sql.prepare("SELECT status FROM recall_followups").get().status,
    "ready",
  );
});
test("followups: SQLite failure is retried, valid cache is reused and loaded", async (t) => {
  const local = sqliteD1();
  t.after(() => local.sql.close());
  const expected = followupFixture().questions;
  const h = followupHarness(
    (attempt) =>
      attempt === 1
        ? envelope(duplicate(followupContent, "questions", expected))
        : output(followupFixture()),
    local.db,
  );
  await assert.rejects(h.run());
  assert.equal(
    local.sql.prepare("SELECT status FROM recall_followups").get().status,
    "failed",
  );
  assert.deepEqual(await h.run(), { nextQuestions: expected });
  const row = local.sql
    .prepare("SELECT status,questions FROM recall_followups")
    .get();
  assert.equal(row.status, "ready");
  assert.deepEqual(JSON.parse(row.questions), expected);
  assert.deepEqual(await h.run(), { nextQuestions: expected });
  assert.equal(h.calls.sends, 2);
  assert.equal(h.calls.revisions, 2);
  const question = questionFixture();
  await adapters.loadFollowups(h.env, [question]);
  assert.deepEqual(question.drillQuestions, expected);
  assert.equal(question.drillReason, "");
  assert.equal(h.calls.sends, 2);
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
