import { test } from "node:test";
import assert from "node:assert/strict";
import {
  diagnosticQuestions,
  quickQuestionSelection as select,
} from "../lib/learning/quick-question-selection.ts";

test("diagnostic shortcuts finish uncovered questions before offering repeats", () => {
  const ids = ["1", "2", "3", "4", "5", "6", "7"];
  assert.deepEqual(diagnosticQuestions(ids, null), []);
  assert.deepEqual(diagnosticQuestions(ids, new Set()), ids);
  const covered = new Set(select(ids, 3));
  const remaining = diagnosticQuestions(ids, covered);
  assert.deepEqual(remaining, ["2", "4", "6", "7"]);
  assert.deepEqual(select(remaining, 5), remaining);
  for (const id of select(remaining, 3)) covered.add(id);
  assert.deepEqual(select(diagnosticQuestions(ids, covered), 3), ["7"]);
  covered.add("7");
  assert.deepEqual(diagnosticQuestions(ids, covered), ids);
  assert.deepEqual(select(ids, 3), ["1", "3", "5"]);
});

test("spreads a quick selection over the whole ordered set", () => {
  const ids = Array.from({ length: 12 }, (_, i) => `q${i + 1}`);
  assert.deepEqual(select(ids, 3), ["q1", "q5", "q9"]);
  assert.deepEqual(select(ids, 5), ["q1", "q3", "q5", "q8", "q10"]);
  assert.deepEqual(select(ids, 3), select(ids, 3));
  assert.notDeepEqual(select(ids, 3, 1), select(ids, 3));
  assert.deepEqual(select(ids, 3, ids.length), select(ids, 3));
  assert.deepEqual(
    new Set(ids.flatMap((_, round) => select(ids, 3, round))),
    new Set(ids),
  );
});

test("handles short, empty and duplicate sets without duplicate questions", () => {
  assert.deepEqual(select([], 3), []);
  assert.deepEqual(select(["a", "b", "a"], 5), ["a", "b"]);
  assert.deepEqual(select(["a", "b"], 0), []);
  assert.deepEqual(select(["a", "b"], NaN), []);
});
