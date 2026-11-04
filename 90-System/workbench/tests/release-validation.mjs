import test from "node:test";
import assert from "node:assert/strict";
import { runReleaseValidation } from "../scripts/release-validation.mjs";

test("release validation runs one build and reports failure", () => {
  const calls = [];
  runReleaseValidation({
    spawn: (command, args) => {
      calls.push([command, args]);
      return { status: 0 };
    },
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1], ["run", "build"]);
  assert.throws(
    () => runReleaseValidation({ spawn: () => ({ status: 1 }) }),
    /Build failed/,
  );
});
