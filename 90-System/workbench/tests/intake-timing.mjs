import test from "node:test";
import assert from "node:assert/strict";
import { measureIntake, observeIntakeQueue } from "../cloud/intake/timing.ts";

test("automatic timing is bounded, private and cannot change processing results", async () => {
  const original = console.info;
  const entries = [];
  console.info = (entry) => entries.push(JSON.parse(entry));
  try {
    observeIntakeQueue(new Date(Date.now() - 1200).toISOString());
    assert.equal(
      await measureIntake(
        "parser",
        true,
        async () => "private synthetic content",
      ),
      "private synthetic content",
    );
    await assert.rejects(
      measureIntake("original_read", true, async () => {
        throw new Error("private synthetic error");
      }),
      /private synthetic error/,
    );
    assert.equal(await measureIntake("parser", false, async () => 42), 42);
    assert.equal(
      await measureIntake("visual_object_writes", true, async () => 8),
      8,
    );
    assert.deepEqual(
      entries.map((entry) => entry.stage),
      ["queue_wait", "parser", "original_read", "visual_object_writes"],
    );
    assert.deepEqual(
      entries.map((entry) => entry.outcome),
      ["returned", "returned", "error", "returned"],
    );
    for (const entry of entries) {
      assert.deepEqual(Object.keys(entry).sort(), [
        "durationMs",
        "outcome",
        "stage",
        "step",
      ]);
      assert.ok(
        Number.isInteger(entry.durationMs) &&
          entry.durationMs >= 0 &&
          entry.durationMs <= 86_400_000,
      );
    }
    assert.doesNotMatch(JSON.stringify(entries), /private synthetic/);
    console.info = () => {
      throw new Error("sink unavailable");
    };
    assert.equal(await measureIntake("parser", true, async () => 7), 7);
  } finally {
    console.info = original;
  }
});
