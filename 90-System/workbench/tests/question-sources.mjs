import test from "node:test";
import assert from "node:assert/strict";
import {
  formatQuestionSourceList,
  uniqueSourcePages,
} from "../lib/learning/question-sources.ts";

test("question sources drop duplicate pages and keep sorted unique labels", () => {
  assert.equal(
    formatQuestionSourceList([
      { page: 2, unit: "page" },
      { page: 2, unit: "page" },
    ]),
    "第 2 页",
  );
  assert.equal(
    formatQuestionSourceList([
      { page: 6, unit: "page" },
      { page: 4, unit: "page" },
      { page: 4, unit: "page" },
    ]),
    "第 4 页、第 6 页",
  );
  assert.deepEqual(
    uniqueSourcePages([
      { page: 4, unit: "page" },
      { page: 1, unit: "page" },
      { page: 4 },
      { page: 2, unit: "slide" },
    ]),
    [1, 4],
  );
});
