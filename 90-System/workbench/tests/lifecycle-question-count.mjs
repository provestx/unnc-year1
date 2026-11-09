// Local SQLite json_array_length semantics for lifecycle question counts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const sql = `SELECT CASE
  WHEN json_array_length(payload,'$.draft.value.recallQuestions')>0
    THEN json_array_length(payload,'$.draft.value.recallQuestions')
  WHEN json_array_length(payload,'$.status.generatedQuestions.questions')>0
    THEN json_array_length(payload,'$.status.generatedQuestions.questions')
  ELSE 0 END AS n FROM (SELECT ? AS payload)`;

function count(payload) {
  const db = new DatabaseSync(":memory:");
  try {
    return db.prepare(sql).get(payload)?.n;
  } finally {
    db.close();
  }
}

test("json_array_length counts recall and generated question arrays", () => {
  assert.equal(
    count(
      JSON.stringify({
        draft: { value: { recallQuestions: [{}, {}] } },
      }),
    ),
    2,
  );
  assert.equal(
    count(
      JSON.stringify({
        draft: { value: { recallQuestions: [] } },
        status: { generatedQuestions: { questions: [{}, {}, {}] } },
      }),
    ),
    3,
  );
});

test("json_array_length treats null, objects and missing paths as unproven zero", () => {
  assert.equal(count("null"), 0);
  assert.equal(count("{}"), 0);
  assert.equal(
    count(JSON.stringify({ draft: { value: { recallQuestions: null } } })),
    0,
  );
  assert.equal(
    count(
      JSON.stringify({ draft: { value: { recallQuestions: { prompt: "x" } } } }),
    ),
    0,
  );
  assert.equal(
    count(
      JSON.stringify({
        draft: { recallQuestions: [{ id: "legacy-unwrapped" }] },
      }),
    ),
    0,
  );
  assert.equal(
    count(
      JSON.stringify({
        checkpoint: { result: { draft: { recallQuestions: [{}] } } },
      }),
    ),
    0,
  );
});
