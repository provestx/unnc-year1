import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-learning-progress-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const output = path.join(temp, "progress.mjs");
await build({
  entryPoints: [path.join(app, "lib/learning/progress.ts")],
  outfile: output,
  bundle: true,
  platform: "node",
  format: "esm",
});
const { learningProgress } = await import(pathToFileURL(output));
const session = (state, delivery, extra = {}) => ({
  job: { state, delivery, ...extra },
});

test("an in-flight request does not invent queued/model/saved state", () => {
  assert.equal(learningProgress(null), null);
  assert.equal(learningProgress({ job: null }), null);
  assert.equal(
    learningProgress(null, { requestPending: true }).phase,
    "submitting",
  );
  for (const oldState of ["complete", "failed", "cancelled"])
    assert.equal(
      learningProgress(session(oldState, "returned"), { requestPending: true })
        .phase,
      "submitting",
    );
});

test("a previous completion cannot confirm a newer request, while its matching persisted operation can", () => {
  const old = session("complete", "returned", { operationId: "previous" });
  assert.equal(
    learningProgress(old, { operationId: "new", requestPending: true }).phase,
    "submitting",
  );
  assert.equal(
    learningProgress(old, { operationId: "new" }).phase,
    "uncertain",
  );
  assert.equal(
    learningProgress(old, { operationId: "previous", requestPending: true })
      .phase,
    "complete",
  );
});

test("waiting labels follow only the persisted job phase", () => {
  assert.equal(learningProgress(session("queued", "not_sent")).phase, "queued");
  assert.equal(
    learningProgress(session("running", "possibly_sent")).phase,
    "running",
  );
  assert.equal(
    learningProgress(
      session("validated", "returned", { validatedGrade: { items: [] } }),
    ).phase,
    "saving",
  );
  assert.equal(
    learningProgress(session("complete", "returned")).phase,
    "complete",
  );
});

test("unknown, missing returned evidence and inconsistent delivery remain unconfirmed", () => {
  for (const value of [
    session("unknown", "possibly_sent"),
    session("queued", "possibly_sent"),
    session("validated", "returned"),
    session("validated", "possibly_sent", { validatedGrade: { items: [] } }),
    session("failed", "possibly_sent"),
    session("failed", undefined),
  ]) {
    const result = learningProgress(value);
    assert.equal(result.phase, "uncertain");
    assert.doesNotMatch(result.detail, /已保留|可以稍后|已确认的反馈/);
  }
});

test("not-sent, returned rejection and cancellation have separate retry semantics", () => {
  assert.equal(
    learningProgress(session("failed", "not_sent")).phase,
    "not_sent",
  );
  assert.equal(
    learningProgress(session("failed", "returned")).phase,
    "rejected",
  );
  assert.equal(
    learningProgress(session("cancelled", "not_sent")).phase,
    "cancelled",
  );
});

test("only confirmed unsent quota failures explain the applicable limit", () => {
  for (const [code, reason] of [
    ["USAGE_LIMIT", /额度不足/],
    ["DAY_CHANGED", /日期已变化/],
  ]) {
    const unsent = learningProgress(
      session("failed", "not_sent", { failureCode: code }),
    );
    assert.equal(unsent.phase, "not_sent");
    assert.match(unsent.detail, reason);
    assert.match(unsent.detail, /作答已保留/);
    const unknown = learningProgress(
      session("unknown", "possibly_sent", { failureCode: code }),
    );
    assert.equal(unknown.phase, "uncertain");
    assert.doesNotMatch(unknown.detail, /本次未发送/);
  }
});

test("returned model output failure names the feedback problem and preserves the saved answer", () => {
  const result = learningProgress(
    session("failed", "returned", { failureCode: "UNSAFE_OUTPUT" }),
  );
  assert.equal(result.phase, "rejected");
  assert.match(result.detail, /模型返回的反馈格式无法读取或未通过校验/);
  assert.match(result.detail, /你的答案已保存/);
  assert.match(result.detail, /不会自动重新批改/);
});

test("a recorded unknown failure stops waiting without authorizing a resend", () => {
  const progress = learningProgress(
    session("unknown", "possibly_sent", { failureCode: "UNAVAILABLE" }),
  );
  assert.equal(progress.phase, "uncertain");
  assert.equal(progress.title, "本次批改未获得结果");
  assert.match(progress.detail, /已中断/);
});

test("a saved new answer does not inherit a previous job's completion label", () => {
  const value = {
    ...session("complete", "returned"),
    answers: [
      { questionId: "Q1", text: "older", grade: { verdict: "correct" } },
      { questionId: "Q1", text: "new saved draft", grade: null },
    ],
  };
  assert.equal(learningProgress(value), null);
});

test("legacy end-wait flags do not imply that an uncertain request was unsent or charged", () => {
  const progress = learningProgress(
    session("failed", "not_sent", { failureCode: "GRADE_UNCERTAIN" }),
  );
  assert.equal(progress.phase, "uncertain");
  assert.match(progress.detail, /无法确定本次是否占用额度/);
  assert.doesNotMatch(progress.title + progress.detail, /未发送|额度不退|已扣/);
});

test("format issues and failed items only apply to the latest saved answer", () => {
  const old = {
    questionId: "Q1",
    answerId: "old",
    text: "Old",
    grade: { formatIssues: [{}] },
  };
  const value = {
    ...session("complete", "returned"),
    answers: [old],
    source: { questions: [{ questionId: "Q1" }] },
  };
  assert.equal(learningProgress(value).needsReview, true);
  assert.equal(learningProgress({ ...value, job: null }).needsReview, true);
  assert.equal(
    learningProgress({ ...value, ...session("unknown", "possibly_sent") })
      .phase,
    "uncertain",
  );
  value.answers.push({ ...old, answerId: "new", grade: null });
  assert.equal(learningProgress(value), null);
  value.job.validatedGrade = {
    items: [],
    failures: [{ questionId: "Q1", answerId: "old" }],
  };
  assert.equal(learningProgress(value), null);
  value.answers.at(-1).grade = { verdict: "correct" };
  assert.equal(learningProgress(value).phase, "complete");
});
