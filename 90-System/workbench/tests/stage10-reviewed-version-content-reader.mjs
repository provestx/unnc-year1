import test from "node:test";
import assert from "node:assert/strict";
import { createReviewedVersionContentReader } from "../scripts/reviewed-version-content-reader.mjs";

const tuple = Object.freeze({
  accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
  workerName: "unncstudy-workbench",
  versionId: "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb",
});
const exact = `https://api.cloudflare.com/client/v4/accounts/${tuple.accountId}/workers/scripts/${tuple.workerName}/content/v2?version=${tuple.versionId}`;
const closed = /release closed/;
function response() {
  return new Response("complete synthetic multipart wire body", {
    headers: {
      "content-type": "multipart/form-data; boundary=synthetic",
      "cf-entrypoint": "worker.mjs",
    },
  });
}

test("the injected read capability receives only exact-version GET and its stream is preserved", async () => {
  const controller = new AbortController();
  const wire = response();
  const calls = [];
  const reader = createReviewedVersionContentReader({
    request: async (url, options) => {
      calls.push(url);
      assert.equal(url, exact);
      assert.deepEqual(Object.keys(options).sort(), [
        "method",
        "redirect",
        "signal",
      ]);
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      assert.equal(options.signal, controller.signal);
      assert.equal(Object.isFrozen(options), true);
      return wire;
    },
  });
  assert.equal(Object.isFrozen(reader), true);
  const returned = await reader.read(tuple, { signal: controller.signal });
  assert.equal(returned, wire);
  assert.equal(await returned.text(), "complete synthetic multipart wire body");
  assert.deepEqual(calls, [exact]);
});

for (const [name, invalid] of [
  ["account", { ...tuple, accountId: "a".repeat(32) }],
  ["worker", { ...tuple, workerName: "other-worker" }],
  ["latest", { ...tuple, versionId: "latest" }],
  [
    "missing version",
    { accountId: tuple.accountId, workerName: tuple.workerName },
  ],
  [
    "query injection",
    { ...tuple, versionId: tuple.versionId + "&latest=true" },
  ],
  ["extra transport", { ...tuple, url: "https://example.invalid" }],
]) {
  test(`wrong ${name} fails before the transport`, async () => {
    let calls = 0;
    const reader = createReviewedVersionContentReader({
      request: () => calls++,
    });
    await assert.rejects(
      reader.read(invalid, { signal: new AbortController().signal }),
      closed,
    );
    assert.equal(calls, 0);
  });
}

test("no implicit transport, mutable options replacement or ambient fetch fallback", async () => {
  assert.throws(() => createReviewedVersionContentReader(), closed);
  assert.throws(
    () => createReviewedVersionContentReader({ request: {} }),
    closed,
  );
  assert.throws(
    () =>
      createReviewedVersionContentReader({
        get request() {
          throw new Error("synthetic-private-credential");
        },
      }),
    (error) =>
      error.message.match(closed) && !error.message.includes("credential"),
  );
  const options = { request: async () => response() };
  const reader = createReviewedVersionContentReader(options);
  options.request = () => {
    throw new Error("replaced transport");
  };
  const wire = await reader.read(tuple, {
    signal: new AbortController().signal,
  });
  await wire.body.cancel();
});

test("missing or pre-aborted caller signal fails before the transport", async () => {
  let calls = 0;
  const reader = createReviewedVersionContentReader({ request: () => calls++ });
  const controller = new AbortController();
  controller.abort();
  for (const options of [
    undefined,
    null,
    { signal: {} },
    { signal: controller.signal },
  ])
    await assert.rejects(reader.read(tuple, options), closed);
  assert.equal(calls, 0);
});

for (const [name, make] of [
  ["JSON metadata", () => Response.json({ versionId: tuple.versionId })],
  ["non-200", () => new Response("private", { status: 403 })],
  ["redirect", () => Response.redirect("https://example.invalid", 302)],
  [
    "missing entrypoint",
    () =>
      new Response("wire", {
        headers: { "content-type": "multipart/form-data; boundary=x" },
      }),
  ],
  ["non-Response", () => ({ headers: {}, body: "wire" })],
  [
    "redirected flag",
    () => {
      const wire = response();
      Object.defineProperty(wire, "redirected", { value: true });
      return wire;
    },
  ],
  [
    "other response URL",
    () => {
      const wire = response();
      Object.defineProperty(wire, "url", {
        value: exact.replace(tuple.versionId, "latest"),
      });
      return wire;
    },
  ],
]) {
  test(`${name} never falls back to latest or another route`, async () => {
    let calls = 0;
    const reader = createReviewedVersionContentReader({
      request: async () => {
        calls++;
        return make();
      },
    });
    await assert.rejects(
      reader.read(tuple, { signal: new AbortController().signal }),
      closed,
    );
    assert.equal(calls, 1);
  });
}

test("transport errors are sanitized without credentials or raw response", async () => {
  const reader = createReviewedVersionContentReader({
    request: async () => {
      throw new Error("synthetic-private-token-and-response");
    },
  });
  await assert.rejects(
    reader.read(tuple, { signal: new AbortController().signal }),
    (error) => {
      assert.match(error.message, closed);
      assert.equal(error.cause, undefined);
      assert.equal(error.message.includes("token"), false);
      return true;
    },
  );
});

test("caller abort closes a pending uncooperative transport and cancels its late body", async () => {
  const controller = new AbortController();
  let resolve, started;
  const began = new Promise((done) => {
    started = done;
  });
  const pending = new Promise((done) => {
    resolve = done;
  });
  const reader = createReviewedVersionContentReader({
    request: () => {
      started();
      return pending;
    },
  });
  const rejected = assert.rejects(
    reader.read(tuple, { signal: controller.signal }),
    closed,
  );
  await began;
  controller.abort();
  await rejected;
  let cancelled = false;
  const late = new Response(
    new ReadableStream({
      cancel() {
        cancelled = true;
      },
    }),
  );
  resolve(late);
  await new Promise((done) => setImmediate(done));
  assert.equal(cancelled, true);
});
