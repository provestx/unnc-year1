// Real deterministic validators only; no model, database or network calls.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-learning-diagnostic-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
await createRequire(require.resolve("wrangler/package.json"))("esbuild").build({
  stdin: {
    contents:
      'export {strictGradeValidator,exactGradeValidator} from "./lib/learning/validation.ts";export {LearningError} from "./lib/learning/domain.ts";export * from "./lib/model-output-diagnostics.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "diagnostic.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "expose-actual-exact-validator",
      setup(build) {
        build.onLoad(
          { filter: /[\\/]lib[\\/]learning[\\/]validation\.ts$/ },
          (args) => ({
            contents:
              fs.readFileSync(args.path, "utf8") +
              "\nexport { exactGradeValidator };\n",
            loader: "ts",
          }),
        );
      },
    },
  ],
});
const api = await import(pathToFileURL(path.join(temp, "diagnostic.mjs")));
const first = "11111111-1111-4111-8111-111111111111",
  second = "22222222-2222-4222-8222-222222222222";
const source = { page: 1, excerptHash: "a".repeat(64) };
const request = () => ({
  answers: [{ answerId: first, questionId: "Q1", text: "SYNTHETIC_ANSWER" }],
  source: {
    questions: [{ questionId: "Q1", sources: [structuredClone(source)] }],
  },
});
const output = () => ({
  schemaVersion: "unnc-private-grade-v1",
  items: [
    {
      answerId: first,
      questionId: "Q1",
      verdict: "correct",
      errorKind: "none",
      feedback: "Synthetic feedback.",
      nextPrompt: "Synthetic next?",
      sources: [structuredClone(source)],
    },
  ],
});
const diag = (reason, schemaPath, schemaIssue = "other") => ({
  reason,
  schemaPath,
  schemaIssue,
});
async function rejected(value, context, expected) {
  let caught;
  await assert.rejects(
    api.exactGradeValidator.validate(value, context),
    (error) => {
      caught = error;
      assert.ok(error instanceof api.LearningError);
      assert.equal(error.code, "UNSAFE_OUTPUT");
      assert.equal(error.status, 422);
      assert.equal(error.message, "UNSAFE_OUTPUT");
      return true;
    },
  );
  assert.deepEqual(api.modelOutputDiagnostic(caught), expected);
  assert.equal(
    api.modelOutputDiagnostic(new api.LearningError("UNSAFE_OUTPUT", 422)),
    undefined,
  );
  const metadata = JSON.stringify(api.modelOutputDiagnostic(caught));
  for (const privateValue of [
    first,
    second,
    source.excerptHash,
    "PRIVATE",
    "SYNTHETIC_ANSWER",
  ])
    assert.equal(metadata.includes(privateValue), false);
  return caught;
}
test("public guided validator uses exact rejection and ordinary recall retains no invalid grade", async () => {
  const value = output();
  value.items[0].feedback = "PRIVATE\u0000CONTROL";
  value.items[0].keyPoints = ["Synthetic point"];
  const guided = request();
  guided.guided = { questionId: "Q1" };
  await assert.rejects(
    api.strictGradeValidator.validate(value, guided),
    (error) => {
      assert.equal(error.code, "UNSAFE_OUTPUT");
      assert.equal(api.modelOutputDiagnostic(error)?.reason, "forbidden_text");
      return true;
    },
  );
  const partial = await api.strictGradeValidator.validate(value, request());
  assert.equal(partial.items.length, 0);
  assert.deepEqual(
    partial.failures.map(({ answerId, questionId, reason }) => ({
      answerId,
      questionId,
      reason,
    })),
    [{ answerId: first, questionId: "Q1", reason: "invalid" }],
  );
});
const schemaCases = [
  [
    "unknown root key",
    (v) => {
      v.PRIVATE_EXTRA = "PRIVATE_VALUE";
    },
    "root",
    "extra_fields",
  ],
  [
    "unknown item key",
    (v) => {
      v.items[0].PRIVATE_EXTRA = "PRIVATE_VALUE";
    },
    "items.[]",
    "extra_fields",
  ],
  [
    "missing feedback",
    (v) => {
      delete v.items[0].feedback;
    },
    "items.[].feedback",
    "type",
  ],
  [
    "invalid enum",
    (v) => {
      v.items[0].verdict = "PRIVATE_VERDICT";
    },
    "items.[].verdict",
    "enum",
  ],
  [
    "invalid UUID",
    (v) => {
      v.items[0].answerId = "PRIVATE_UUID";
    },
    "items.[].answerId",
    "format",
  ],
  [
    "wrong source type",
    (v) => {
      v.items[0].sources[0].page = "PRIVATE_PAGE";
    },
    "items.[].sources.[].page",
    "type",
  ],
  [
    "wrong source hash",
    (v) => {
      v.items[0].sources[0].excerptHash = "PRIVATE_HASH";
    },
    "items.[].sources.[].excerptHash",
    "format",
  ],
  [
    "long prompt",
    (v) => {
      v.items[0].nextPrompt = "x".repeat(4001);
    },
    "items.[].nextPrompt",
    "bounds",
  ],
  [
    "ordinary empty optional keypoints",
    (v) => {
      v.items[0].keyPoints = [];
    },
    "items.[].keyPoints",
    "bounds",
  ],
];
for (const [name, change, schemaPath, schemaIssue] of schemaCases)
  test(`schema rejection stays LearningError422 and emits static path: ${name}`, async () => {
    const v = output();
    change(v);
    await rejected(
      v,
      request(),
      diag("business_schema", schemaPath, schemaIssue),
    );
  });

test("verdict relation and item count stay rejected with distinct static reasons", async () => {
  const v = output();
  v.items[0].errorKind = "core";
  await rejected(v, request(), diag("grade_verdict_relation", "items.[]"));
  const many = output();
  many.items.push(structuredClone(many.items[0]));
  await rejected(many, request(), diag("grade_count", "items"));
});

test("answer, question, cross-question and duplicate bindings keep their original exact checks", async () => {
  const v = output();
  v.items[0].answerId = second;
  await rejected(
    v,
    request(),
    diag("grade_answer_binding", "items.[].answerId"),
  );
  v.items[0].answerId = first;
  v.items[0].questionId = "PRIVATE_UNKNOWN_QUESTION";
  await rejected(
    v,
    request(),
    diag("grade_question_binding", "items.[].questionId"),
  );
  const r = request();
  r.source.questions.push({
    questionId: "Q2",
    sources: [structuredClone(source)],
  });
  v.items[0].questionId = "Q2";
  await rejected(v, r, diag("grade_answer_question", "items.[].questionId"));
  r.answers.push({ ...r.answers[0], answerId: second });
  const duplicate = output();
  duplicate.items.push(structuredClone(duplicate.items[0]));
  await rejected(
    duplicate,
    r,
    diag("grade_duplicate_answer", "items.[].answerId"),
  );
});

test("source reference comparison still includes unit presence, exact page and hash", async () => {
  for (const change of [
    (s) => {
      s.unit = "page";
    },
    (s) => {
      s.page = 2;
    },
    (s) => {
      s.excerptHash = "b".repeat(64);
    },
  ]) {
    const v = output();
    change(v.items[0].sources[0]);
    await rejected(
      v,
      request(),
      diag("grade_source_binding", "items.[].sources"),
    );
  }
});

test("guided context and required keypoints remain separate deterministic refusals", async () => {
  const r = request();
  r.guided = { questionId: "Q2" };
  await rejected(output(), r, diag("grade_guided_context", "items"));
  r.guided.questionId = "Q1";
  await rejected(
    output(),
    r,
    diag("grade_guided_keypoints", "items.[].keyPoints"),
  );
});

for (const [field, schemaPath] of [
  ["feedback", "items.[].feedback"],
  ["nextPrompt", "items.[].nextPrompt"],
  ["keyPoints", "items.[].keyPoints.[]"],
])
  test(`hidden controls remain rejected without logging the match: ${field}`, async () => {
    const v = output();
    v.items[0][field] =
      field === "keyPoints" ? ["PRIVATE\u0000CONTROL"] : "PRIVATE\u0000CONTROL";
    await rejected(v, request(), diag("forbidden_text", schemaPath));
  });

test("depth, node and text bounds report only static bounds without their values", async () => {
  const deep = output();
  let node = deep;
  for (let n = 0; n < 17; n++) {
    node.PRIVATE_CHILD = {};
    node = node.PRIVATE_CHILD;
  }
  await rejected(deep, request(), diag("output_bound", "root", "bounds"));
  const nodes = output();
  nodes.PRIVATE_NODES = Array(10001).fill(null);
  await rejected(nodes, request(), diag("output_bound", "root", "bounds"));
  const text = output();
  text.items[0].feedback = "x".repeat(200001);
  await rejected(text, request(), diag("output_bound", "root", "bounds"));
});

test("valid ordinary and guided outputs preserve existing normalization and do not mutate inputs", async () => {
  for (const [verdict, errorKind] of [
    ["correct", "none"],
    ["partial", "minor"],
    ["partial", "core"],
    ["incorrect", "core"],
  ]) {
    const v = output();
    Object.assign(v.items[0], {
      verdict,
      errorKind,
      keyPoints: ["Synthetic point"],
    });
    const original = structuredClone(v);
    const valid = await api.strictGradeValidator.validate(v, request());
    assert.equal(valid.items[0].verdict, verdict);
    assert.deepEqual(valid.items[0].keyPoints, ["Synthetic point"]);
    assert.deepEqual(v, original);
    assert.equal(api.modelOutputDiagnostic(valid), undefined);
  }
  const r = request();
  r.guided = { questionId: "Q1" };
  r.answers[0].text = "不会";
  const v = output();
  v.items[0].keyPoints = ["Synthetic point"];
  const valid = await api.strictGradeValidator.validate(v, r);
  assert.equal(valid.items[0].verdict, "incorrect");
  assert.equal(valid.items[0].errorKind, "core");
  assert.deepEqual(valid.items[0].keyPoints, ["Synthetic point"]);
});

test("WeakMap registration never reads error properties and rejects copied or forged diagnostic fields", () => {
  let reads = 0;
  const forged = {
    get reason() {
      reads++;
      throw Error("PRIVATE");
    },
    get schemaPath() {
      reads++;
      throw Error("PRIVATE");
    },
    get message() {
      reads++;
      throw Error("PRIVATE");
    },
  };
  assert.equal(api.modelOutputDiagnostic(forged), undefined);
  const error = new api.LearningError("UNSAFE_OUTPUT", 422);
  assert.equal(
    api.registerModelOutputDiagnostic(error, "grade_count", {
      schemaPath: "items",
      schemaIssue: "other",
    }),
    error,
  );
  const metadata = api.modelOutputDiagnostic(error);
  assert.equal(Object.isFrozen(metadata), true);
  assert.deepEqual(metadata, diag("grade_count", "items"));
  assert.equal(api.modelOutputDiagnostic({ ...error, ...metadata }), undefined);
  assert.equal(reads, 0);
});

test("unknown schema keys, paths, issue messages and runtime metadata never escape the allowlist", () => {
  const error = new api.LearningError("UNSAFE_OUTPUT", 422);
  assert.throws(
    () =>
      api.unsafeModelSchema(
        "business_schema",
        [
          {
            code: "unrecognized_keys",
            path: ["PRIVATE_UNKNOWN_PATH"],
            message: "PRIVATE_MESSAGE",
            keys: ["PRIVATE_KEY"],
          },
        ],
        error,
      ),
    (e) => e === error,
  );
  assert.deepEqual(
    api.modelOutputDiagnostic(error),
    diag("business_schema", "other", "extra_fields"),
  );
  const unknown = new Error("PRIVATE_MESSAGE");
  api.registerModelOutputDiagnostic(unknown, "PRIVATE_REASON", {
    schemaPath: "PRIVATE_PATH",
    schemaIssue: "PRIVATE_ISSUE",
  });
  assert.deepEqual(
    api.modelOutputDiagnostic(unknown),
    diag("output_structure", "other"),
  );
});
