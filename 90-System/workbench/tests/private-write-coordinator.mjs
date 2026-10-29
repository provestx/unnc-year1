import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const out = await build({
  entryPoints: ["lib/private-write-coordinator.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const { createPrivateWriteCoordinator } = await import(
  "data:text/javascript;base64," +
    Buffer.from(out.outputFiles[0].contents).toString("base64")
);
test("overlapping writes wait for the affected keys without delaying unrelated keys", () => {
  const c = createPrivateWriteCoordinator();
  const a = c.begin("a", ["learning:", "reports:"]);
  const b = c.begin("a", ["learning:", "tasks:"]);
  const x = c.begin("b", ["learning:"]);
  assert.equal(c.blocks("a", "learning:continuation:latest"), true);
  assert.equal(c.blocks("a", "materials:library"), false);
  assert.deepEqual(a(), ["reports:"]);
  assert.equal(a(), null);
  assert.deepEqual(x(), ["learning:"]);
  assert.deepEqual(b(), ["learning:", "tasks:"]);
  assert.equal(c.blocks("a", "learning:continuation:latest"), false);
});
test("unknown writes fence all scopes until the last overlapping write completes", () => {
  const c = createPrivateWriteCoordinator();
  const known = c.begin("a", ["learning:"]);
  const unknown = c.begin("a", []);
  assert.equal(known(), null);
  assert.deepEqual(unknown(), []);
  const broad = c.begin("a", ["learning:"]);
  const narrow = c.begin("a", ["learning:reports:"]);
  assert.equal(broad(), null);
  assert.deepEqual(narrow(), ["learning:", "learning:reports:"]);
});
test("a late write from an earlier login cannot hold a new login open", () => {
  const c = createPrivateWriteCoordinator();
  const old = c.begin("account:old-session", ["learning:"]);
  const current = c.begin("account:new-session", ["learning:"]);
  assert.deepEqual(current(), ["learning:"]);
  assert.equal(c.hasActive("account:new-session"), false);
  assert.equal(c.hasActive("account:old-session"), true);
  assert.deepEqual(old(), ["learning:"]);
});
