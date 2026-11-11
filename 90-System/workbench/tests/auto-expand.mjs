import assert from "node:assert/strict";
import test from "node:test";
import { useAutoExpandOnActive } from "../hooks/use-auto-expand.ts";

test("useAutoExpandOnActive is a valid function export", () => {
  assert.equal(typeof useAutoExpandOnActive, "function");
});
