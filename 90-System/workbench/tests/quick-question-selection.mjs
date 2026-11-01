import { test } from "node:test";
import assert from "node:assert/strict";
import { quickQuestionSelection as select } from "../lib/learning/quick-question-selection.ts";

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
