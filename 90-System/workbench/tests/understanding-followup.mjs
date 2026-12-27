import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-followup-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const output = path.join(temp, "understanding.mjs");
await build({
  entryPoints: [path.join(app, "lib/learning/understanding.ts")],
  outfile: output,
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  unpackUnderstandingFollowup,
  understandingFollowup,
  understandingRequestSchema,
  buildUnderstandingFollowupQuestion,
  UNDERSTANDING_FOLLOWUP_MAX_QUESTION_LENGTH,
} = await import(pathToFileURL(output));

test("follow-up display separates exact text even when it contains context markers", () => {
  const question = "为什么？😀\n上次问题摘要：这是我输入的";
  const previous = "旧问题\n上次讲解摘要（仅供上下文）：原文";
  const explanation = "讲解摘要";
  const raw = `针对上次讲解继续追问（长度${question.length}）：${question}\n上次问题摘要（长度${previous.length}）：${previous}\n上次讲解摘要（仅供上下文）：${explanation}`;
  assert.deepEqual(unpackUnderstandingFollowup(raw), {
    question,
    previousQuestion: previous,
    previousExplanation: explanation,
    thread: [{ question: previous, explanation, checks: [] }],
    summarizedRounds: 0,
    omittedRounds: 0,
  });
  assert.equal(
    unpackUnderstandingFollowup(
      raw.replace(`长度${question.length}`, "长度9999"),
    ),
    null,
  );
});

test("legacy follow-up text is decoded only when its markers are unambiguous", () => {
  const old =
    "针对上次讲解继续追问：为什么？\n上次问题摘要：旧问题\n上次讲解摘要（仅供上下文）：旧讲解";
  assert.deepEqual(unpackUnderstandingFollowup(old), {
    question: "为什么？",
    previousQuestion: "旧问题",
    previousExplanation: "旧讲解",
    thread: [{ question: "旧问题", explanation: "旧讲解", checks: [] }],
    summarizedRounds: 0,
    omittedRounds: 0,
  });
  assert.equal(unpackUnderstandingFollowup(old + "\n上次问题摘要：歧义"), null);
});

test("thread envelope round-trips every round including check answers", () => {
  const thread = [
    {
      question: "Why must the constant stay fixed?",
      explanation: "Only change the input to make this comparison.",
      checks: ["The constant stays fixed."],
    },
    {
      question:
        "What if the input doubles?\n上次讲解摘要（仅供上下文）：tricky text",
      explanation: "Then the output doubles too.",
      checks: [],
    },
  ];
  const built = buildUnderstandingFollowupQuestion({
    question: "Why does this condition matter?",
    thread,
  });
  assert.equal(built.includedRounds, 2);
  assert.equal(built.summarizedRounds, 0);
  assert.equal(built.omittedRounds, 0);
  const parsed = unpackUnderstandingFollowup(built.question);
  assert.deepEqual(parsed, {
    question: "Why does this condition matter?",
    previousQuestion: thread[1].question,
    previousExplanation: thread[1].explanation,
    thread,
    summarizedRounds: 0,
    omittedRounds: 0,
  });
  assert.equal(
    unpackUnderstandingFollowup(built.question.replace(/长度\d+/, "长度9999")),
    null,
  );
});

test("check excerpts keep their declared length after request validation", () => {
  for (const text of [
    "The constant stays fixed. ",
    "  First line.\nSecond line.\n\t",
    "x".repeat(99) + " ignored after truncation",
  ]) {
    const parent = {
      understanding: { question: "What does this mean?" },
      answers: [
        { grade: { understanding: { explanation: "Keep it fixed." } } },
        { text },
      ],
    };
    const built = understandingFollowup(parent, "Why?");
    const { question } = understandingRequestSchema.parse({
      question: built.question,
    });
    assert.equal(question, built.question);
    assert.deepEqual(unpackUnderstandingFollowup(question)?.thread[0].checks, [
      text.slice(0, 100).trimEnd(),
    ]);
    assert.equal(parent.answers[1].text, text);
    assert.equal(
      unpackUnderstandingFollowup(
        question.replace(/检查（长度\d+/, "检查（长度101"),
      ),
      null,
    );
  }
});

test("long threads fit the question budget by summarizing the oldest rounds first", () => {
  const marker = "THREAD-SEED-ALPHA";
  const thread = [1, 2, 3].map((round) => ({
    question: `Round ${round} question?`,
    explanation: `${marker}-R${round} ` + "讲解正文。".repeat(400),
    checks: [`Check answer ${round}.`.repeat(20)],
  }));
  const built = buildUnderstandingFollowupQuestion({
    question: "One more follow-up?",
    thread,
  });
  assert.ok(
    built.question.length <= UNDERSTANDING_FOLLOWUP_MAX_QUESTION_LENGTH,
    `built length ${built.question.length}`,
  );
  assert.ok(built.question.length <= 2000);
  const parsed = unpackUnderstandingFollowup(built.question);
  assert.equal(parsed.question, "One more follow-up?");
  // The newest round survives verbatim, so the model still sees it whole.
  assert.ok(parsed.thread.at(-1).explanation.includes(`${marker}-R3`));
  assert.equal(parsed.thread.at(-1).question, "Round 3 question?");
  // The oldest round was summarized (or omitted) instead of the newest.
  assert.ok(
    parsed.summarizedRounds > 0 || parsed.omittedRounds > 0,
    JSON.stringify(parsed),
  );
  assert.equal(
    parsed.thread.length + parsed.omittedRounds,
    3,
    "rounds are accounted for, none silently lost",
  );
  if (parsed.summarizedRounds > 0) {
    assert.match(parsed.thread[0].explanation, /已摘要，仅保留开头/);
    assert.ok(parsed.thread[0].explanation.includes(`${marker}-R1`));
  }
});

test("an old-format envelope upgrades into a thread without losing its round", () => {
  const old = `针对上次讲解继续追问（长度${"为什么？".length}）：为什么？\n上次问题摘要（长度${"旧问题".length}）：旧问题\n上次讲解摘要（仅供上下文）：旧讲解`;
  const previous = unpackUnderstandingFollowup(old);
  assert.deepEqual(previous.thread, [
    { question: "旧问题", explanation: "旧讲解", checks: [] },
  ]);
  const built = buildUnderstandingFollowupQuestion({
    question: "再追问一次？",
    thread: [
      ...previous.thread,
      { question: "为什么？", explanation: "新讲解。", checks: [] },
    ],
  });
  const parsed = unpackUnderstandingFollowup(built.question);
  assert.equal(parsed.thread.length, 2);
  assert.equal(parsed.thread[0].question, "旧问题");
  assert.equal(parsed.thread[0].explanation, "旧讲解");
  assert.equal(parsed.thread[1].question, "为什么？");
  assert.equal(parsed.thread[1].explanation, "新讲解。");
});
