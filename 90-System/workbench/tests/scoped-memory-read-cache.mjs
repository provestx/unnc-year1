import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
const bundle = await build({
  entryPoints: ["lib/scoped-memory-read-cache.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const { createScopedMemoryReadCache } = await import(
  "data:text/javascript;base64," +
    Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
test("month GETs deduplicate, warm reads remain available, fresh deadline reads skip the network", async () => {
  const c = createScopedMemoryReadCache();
  let resolve,
    calls = 0;
  const read = () => {
    calls++;
    return new Promise((r) => (resolve = r));
  };
  const a = c.load("month", read),
    b = c.load("month", read);
  assert.equal(a, b);
  await Promise.resolve();
  assert.equal(calls, 1);
  resolve({ owner: "A", date: "2026-10-30" });
  await a;
  assert.equal(c.peek("month").owner, "A");
  assert.deepEqual(
    await c.load(
      "month",
      () => {
        throw Error("unexpected network");
      },
      30000,
    ),
    { owner: "A", date: "2026-10-30" },
  );
  assert.equal(calls, 1);
});
test("clear aborts pending work and even an abort-ignoring late response cannot revive removed data", async () => {
  const c = createScopedMemoryReadCache();
  let resolve, signal;
  const a = c.load("old", (s) => {
    signal = s;
    return new Promise((r) => (resolve = r));
  });
  const rejected = assert.rejects(a);
  await Promise.resolve();
  c.clear();
  assert.equal(signal.aborted, true);
  resolve({ private: "deleted" });
  await rejected;
  assert.equal(c.peek("old"), undefined);
  await c.load("new", async () => ({ owner: "B" }));
  assert.equal(c.peek("old"), undefined);
});
test("entry, byte and TTL bounds evict old results without retaining failures or oversized payloads", async () => {
  const c = createScopedMemoryReadCache({
    maxEntries: 2,
    maxBytes: 150,
    ttl: 1000,
  });
  await c.load("a", async () => 1);
  await c.load("b", async () => 2);
  await c.load("c", async () => 3);
  assert.equal(c.peek("a"), undefined);
  await assert.rejects(
    c.load("failure", async () => {
      throw Error("503");
    }),
  );
  assert.equal(c.peek("failure"), undefined);
  await c.load("large", async () => "x".repeat(1000));
  assert.equal(c.peek("large"), undefined);
  const now = Date.now;
  try {
    Date.now = () => now() + 1001;
    assert.equal(c.peek("b"), undefined);
    assert.equal(c.peek("c"), undefined);
  } finally {
    Date.now = now;
  }
});
