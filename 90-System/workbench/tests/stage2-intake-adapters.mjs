import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  fixtureSchema,
  sqliteD1,
  principal,
  aliceId,
} from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-intake-adapters-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
for (const [entry, name] of [
  ["cloud/intake/adapters.ts", "adapters"],
  ["cloud/intake/ledger.ts", "ledger"],
  ["lib/intake/errors.ts", "errors"],
])
  await build({
    entryPoints: [path.join(app, entry)],
    outfile: path.join(temp, name + ".mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
  });
const { R2PrivateStorage, QueueParseDispatcher } = await import(
  pathToFileURL(path.join(temp, "adapters.mjs"))
);
const { D1DraftAttemptLedger } = await import(
  pathToFileURL(path.join(temp, "ledger.mjs"))
);
const { errorResponse, logIntakeFailure, ProviderHttpError } = await import(
  pathToFileURL(path.join(temp, "errors.mjs"))
);
const intakeId = "55555555-5555-4555-8555-555555555555";
const start = () => ({
  attemptId: crypto.randomUUID(),
  intakeId,
  provider: "deepseek",
  model: "deepseek-flash",
  startedAt: "2026-10-12T12:00:00Z",
  approvalId: "synthetic-approved-reservation",
  reservedCostMicros: 1000,
});

test("R2 adapter uses supplied binding privately, copies input and rejects traversal/remote refs", async () => {
  const rows = new Map();
  let puts = 0;
  const bucket = {
    async put(k, bytes, options) {
      puts++;
      rows.set(k, Uint8Array.from(bytes));
      assert.equal(options.httpMetadata.cacheControl, "private, no-store");
      return {};
    },
    async get(k) {
      const b = rows.get(k);
      return (
        b && {
          size: b.length,
          async arrayBuffer() {
            return Uint8Array.from(b).buffer;
          },
        }
      );
    },
    async delete(k) {
      rows.delete(k);
    },
  };
  const storage = new R2PrivateStorage(bucket),
    key = `original/${aliceId}/${intakeId}`,
    bytes = new Uint8Array([1, 2]);
  await storage.put(key, bytes);
  bytes[0] = 99;
  assert.deepEqual(await storage.get(key), new Uint8Array([1, 2]));
  for (const ref of [
    "https://fake.invalid/key",
    "original/../private",
    "original//private",
    "public/key",
  ])
    await assert.rejects(storage.put(ref, bytes), { code: "UNAVAILABLE" });
  assert.equal(puts, 1);
  await storage.remove(key);
  assert.equal(await storage.get(key), null);
});
test("R2 object size cap fails before buffering; null write is not reported as persisted", async () => {
  let buffered = false;
  const storage = new R2PrivateStorage({
    async get() {
      return {
        size: 20 * 1024 * 1024 + 1,
        async arrayBuffer() {
          buffered = true;
          return new ArrayBuffer(0);
        },
      };
    },
    async put() {
      return null;
    },
  });
  await assert.rejects(storage.get("original/fixture/key"), {
    code: "UNAVAILABLE",
  });
  assert.equal(buffered, false);
  await assert.rejects(
    storage.put("original/fixture/key", new Uint8Array([1])),
    { code: "UNAVAILABLE" },
  );
});
test("R2 rejects actual length mismatches, invalid metadata and hidden oversized buffers", async () => {
  for (const [size, length] of [
    [1, 2],
    [3, 2],
    [0, 20 * 1024 * 1024 + 1],
  ]) {
    const storage = new R2PrivateStorage({
      async get() {
        return {
          size,
          async arrayBuffer() {
            return new ArrayBuffer(length);
          },
        };
      },
    });
    await assert.rejects(storage.get("original/fixture/key"), {
      code: "UNAVAILABLE",
    });
  }
  let buffered = 0;
  for (const size of [-1, NaN, 0.5, undefined]) {
    const storage = new R2PrivateStorage({
      async get() {
        return {
          size,
          async arrayBuffer() {
            buffered++;
            return new ArrayBuffer(0);
          },
        };
      },
    });
    await assert.rejects(storage.get("original/fixture/key"), {
      code: "UNAVAILABLE",
    });
  }
  assert.equal(buffered, 0);
});
test("R2 returns an independent snapshot after validating declared and actual lengths", async () => {
  const buffer = new Uint8Array([1, 2]);
  const storage = new R2PrivateStorage({
    async get() {
      return {
        size: 2,
        async arrayBuffer() {
          return buffer.buffer;
        },
      };
    },
  });
  const checked = await storage.get("original/fixture/key");
  buffer.fill(99);
  assert.deepEqual(checked, new Uint8Array([1, 2]));
});
test("R2 pins advertised length before an asynchronous body can replace its metadata", async () => {
  const object = {
    size: 1,
    async arrayBuffer() {
      object.size = 2;
      return new Uint8Array([1, 2]).buffer;
    },
  };
  const storage = new R2PrivateStorage({
    async get() {
      return object;
    },
  });
  await assert.rejects(storage.get("original/fixture/key"), {
    code: "UNAVAILABLE",
  });
});
test("Queue adapter sends only fenced references and never arbitrary file text", async () => {
  const sent = [];
  const dispatcher = new QueueParseDispatcher({
    async send(x) {
      sent.push(x);
    },
  });
  const job = { intakeId, revision: "opaque-revision", attempt: 2 };
  await dispatcher.enqueue(job);
  assert.deepEqual(sent, [job]);
  await assert.rejects(dispatcher.enqueue({ ...job, text: "PRIVATE_BODY" }), {
    code: "INVALID_INPUT",
  });
  assert.equal(sent.length, 1);
});
test("safe error response rejects private provider text and untrusted request identifiers", async () => {
  const response = errorResponse(
    new Error("DO_NOT_EXPOSE_PRIVATE_BODY"),
    "PRIVATE_HEADER_TEXT",
  );
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.error.code, "UNAVAILABLE");
  assert.match(body.error.requestId, /^[a-f0-9-]{36}$/);
  assert.equal(JSON.stringify(body).includes("PRIVATE"), false);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
});
test("failure JSON logs exclude credentials, source, response, user and Error serialization", () => {
  const lines = [];
  const original = console.error;
  console.error = (line, ...extra) => {
    assert.equal(extra.length, 0);
    lines.push(line);
  };
  const privateFields = {
    message: "PRIVATE_ERROR",
    apiKey: "PRIVATE_KEY",
    request: { body: "PRIVATE_SOURCE" },
    response: { body: "PRIVATE_RESPONSE" },
    username: "PRIVATE_USER",
    toJSON() {
      assert.fail("Error objects must never be serialized");
    },
  };
  try {
    logIntakeFailure("assembly", Object.assign(new Error(), privateFields));
    logIntakeFailure(
      "deepseek",
      Object.assign(new ProviderHttpError(429), privateFields),
      intakeId,
    );
    logIntakeFailure(
      "intake_background",
      Object.assign(new Error(), privateFields),
      "PRIVATE_USER",
    );
    for (const step of [
      "intake_dispatch",
      "intake_parse",
      "intake_draft",
      "intake_wait_until",
    ])
      logIntakeFailure(
        step,
        Object.assign(new Error(), privateFields),
        intakeId,
      );
  } finally {
    console.error = original;
  }
  assert.deepEqual(lines.map(JSON.parse), [
    { step: "assembly", code: "UNAVAILABLE" },
    { step: "deepseek", code: "HTTP_4XX", status: 429, intakeId },
    { step: "intake_background", code: "UNAVAILABLE" },
    ...[
      "intake_dispatch",
      "intake_parse",
      "intake_draft",
      "intake_wait_until",
    ].map((step) => ({ step, code: "UNAVAILABLE", intakeId })),
  ]);
  assert.equal(
    lines.some((line) => line.includes("PRIVATE") || /[\r\n]/.test(line)),
    false,
  );
});
test("D1 ledger requires a current fenced intake and preserves unknown billing instead of zero", async () => {
  const d1 = sqliteD1();
  d1.db.exec(fixtureSchema);
  const ledger = new D1DraftAttemptLedger(d1),
    attempt = start();
  await assert.rejects(ledger.begin(attempt), { code: "UNAVAILABLE" });
  d1.db.prepare("INSERT INTO material_intakes VALUES(?,?,?,?,?,?,?,NULL)").run(
    intakeId,
    principal().accountId,
    "awaiting_confirmation",
    "revision",
    1,
    "2026-10-19T12:00:00Z",
    JSON.stringify({
      workDeadline: new Date(Date.now() + 60000).toISOString(),
    }),
  );
  await ledger.begin(attempt);
  const result = {
    ...attempt,
    finishedAt: "2026-10-12T12:02:30Z",
    durationMs: 150000,
    outcome: "timeout",
    code: "UNAVAILABLE",
    billing: "unknown",
    usage: null,
    providerRequestId: null,
  };
  await ledger.finish(result);
  await ledger.finish(result);
  const row = d1.db
    .prepare("SELECT state,payload FROM material_model_calls")
    .get();
  assert.equal(row.state, "complete");
  assert.equal(JSON.parse(row.payload).usage, null);
  assert.equal(JSON.parse(row.payload).billing, "unknown");
  await assert.rejects(ledger.finish({ ...result, billing: "reported" }), {
    code: "IDEMPOTENCY_CONFLICT",
  });
  await assert.rejects(
    ledger.finish({ ...result, rawError: "PRIVATE_MODEL_BODY" }),
    { code: "UNAVAILABLE" },
  );
  d1.db.close();
});
test("D1 ledger does not send/record caller-supplied authority or accept forged reservation amounts", async () => {
  const d1 = sqliteD1();
  d1.db.exec(fixtureSchema);
  const ledger = new D1DraftAttemptLedger(d1);
  await assert.rejects(ledger.begin({ ...start(), rawBody: "PRIVATE" }), {
    code: "UNAVAILABLE",
  });
  await assert.rejects(ledger.begin({ ...start(), reservedCostMicros: 0 }), {
    code: "UNAVAILABLE",
  });
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_model_calls").get().n,
    0,
  );
  d1.db.close();
});
