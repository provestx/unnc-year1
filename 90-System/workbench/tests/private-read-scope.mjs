import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-read-scope-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  stdin: {
    contents:
      'export * from "./lib/private-read-scope.ts"; export * from "./lib/read-reconciliation.ts";',
    resolveDir: process.cwd(),
    loader: "ts",
  },
  outfile: temp + "/scope.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
});
const m = await import(pathToFileURL(temp + "/scope.mjs"));
const a = {
  ownerId: "11111111-1111-4111-8111-111111111111",
  grantRevision: "g:版本",
};
const response = (owner = a.ownerId, grant = a.grantRevision, status = 200) =>
  new Response("{}", {
    status,
    headers: {
      "X-Workbench-Read-Owner": owner,
      "X-Workbench-Read-Grant": encodeURIComponent(grant),
    },
  });
test("successful private reads bind exact current owner and grant before consuming body", () => {
  const good = response();
  m.verifyPrivateReadScope(good, a, a);
  assert.equal(good.bodyUsed, false);
  for (const bad of [
    response("22222222-2222-4222-8222-222222222222"),
    response(a.ownerId, "other"),
    new Response("{}"),
    response(a.ownerId, "%invalid"),
  ])
    assert.throws(
      () => m.verifyPrivateReadScope(bad, a, a),
      m.PrivateReadScopeError,
    );
  assert.throws(
    () => m.verifyPrivateReadScope(response(), a, { ...a }),
    m.SupersededReadError,
  );
  assert.throws(
    () => m.verifyPrivateReadScope(response(), a, null),
    m.SupersededReadError,
  );
});
test("typed authentication, permission and unavailable errors preserve original status without identity headers", () => {
  for (const status of [401, 403, 409, 503]) {
    const r = new Response("{}", { status });
    assert.doesNotThrow(() => m.verifyPrivateReadScope(r, a, a));
    assert.equal(r.status, status);
    assert.equal(r.bodyUsed, false);
  }
});
test("read reconciliation is bounded, serial and never confirms a superseded result", async () => {
  let reads = 0,
    epoch = 0,
    active = 0,
    max = 0;
  const shown = [];
  const result = await m.reconcileRead(
    () => {
      const start = epoch;
      return (value) => {
        if (start !== epoch) return false;
        shown.push(value);
        return true;
      };
    },
    async () => {
      reads++;
      max = Math.max(max, ++active);
      await Promise.resolve();
      active--;
      if (reads === 1) epoch++;
      return reads;
    },
    () => true,
  );
  assert.equal(result, 2);
  assert.equal(reads, 2);
  assert.equal(max, 1);
  assert.deepEqual(shown, [2]);
  let attempts = 0;
  await assert.rejects(
    m.reconcileRead(
      () => () => false,
      async () => ++attempts,
      () => true,
    ),
    m.SupersededReadError,
  );
  assert.equal(attempts, 3);
  let cancelledReads = 0;
  await assert.rejects(
    m.reconcileRead(
      () => () => true,
      async () => ++cancelledReads,
      () => false,
    ),
    m.SupersededReadError,
  );
  assert.equal(cancelledReads, 0);
});

test("identity replacement during JSON streaming rejects the old body before parsed data escapes", async () => {
  let release,
    current = a;
  const body = new ReadableStream({
    start(controller) {
      release = () => {
        controller.enqueue(new TextEncoder().encode('{"private":"old-G1"}'));
        controller.close();
      };
    },
  });
  const original = new Response(body, {
    headers: {
      "X-Workbench-Read-Owner": a.ownerId,
      "X-Workbench-Read-Grant": encodeURIComponent(a.grantRevision),
    },
  });
  const guarded = m.scopedPrivateReadResponse(original, a, () => current);
  const pending = guarded.json();
  current = { ...a, grantRevision: "G2" };
  release();
  await assert.rejects(pending, m.SupersededReadError);
});
