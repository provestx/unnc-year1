// Assembly skeleton only: explicit synthetic ports, no live A/B implementations.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-router-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/stage2-router.ts"; export { DailyUsageError } from "./cloud/intake/daily-usage.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "router.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { stage2Request, Stage2BoundaryError, DailyUsageError } = await import(
  pathToFileURL(path.join(temp, "router.mjs"))
);
const origin = "https://stage2.synthetic.invalid";
const id = "11111111-1111-4111-8111-111111111111";
const intakeId = "22222222-2222-4222-8222-222222222222";
const versionId = "33333333-3333-4333-8333-333333333333";

test("large-upload route uses the installed coordinated dispatcher after authorization", async () => {
  const f = fixture();
  let guarded = 0,
    legacy = 0;
  f.adapters.largeUpload = async () => {
    legacy++;
    throw Error("unguarded path used");
  };
  f.adapters.largeUploadDispatch = async (request, principal) => {
    guarded++;
    assert.equal(principal, f.principal);
    assert.equal(request.method, "POST");
    return { state: "synthetic" };
  };
  const response = await stage2Request(
    f.request("/api/local/v2/intake/large-start"),
    f.adapters,
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, "synthetic");
  assert.equal(guarded, 1);
  assert.equal(legacy, 0);
  assert.equal(f.calls.mutation, 1);
  const rejected = await stage2Request(
    f.request("/api/local/v2/intake/large-start", {
      headers: { "X-Workbench-CSRF": "wrong" },
    }),
    f.adapters,
  );
  assert.equal(rejected.status, 403);
  assert.equal(guarded, 1);
});

test("learning quota errors have stable status and only controlled remaining metadata", async () => {
  const remaining = {
    day: "2026-10-14",
    questions: 0,
    practiceCostMicros: 1,
    dailyCostMicros: 1,
    totalCostMicros: 1,
  };
  for (const [code, status] of [
    ["USAGE_LIMIT", 429],
    ["DAY_CHANGED", 409],
    ["ATTEMPT_REPLAY", 409],
    ["IDEMPOTENCY_CONFLICT", 409],
  ]) {
    const f = fixture();
    f.principal.capabilities.push("own:learning:grade");
    const receipt = {
      status: "saved",
      operationId: intakeId,
      requestHash: "1".repeat(64),
      sessionId: versionId,
      revision: "r1",
    };
    f.adapters.learning = {
      requestGrade: async (principal) => {
        assert.equal(principal, f.principal);
        return receipt;
      },
      executeGrade: async () => {
        throw new DailyUsageError(code, status, remaining);
      },
    };
    const response = await stage2Request(
      f.request("/api/local/v2/learning/grade", {
        headers: { "X-Guided-Answer-Contract": "2" },
        body: JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          operationId: intakeId,
          sessionId: versionId,
          expectedRevision: "r1",
        }),
      }),
      f.adapters,
    );
    const body = await response.json();
    assert.equal(response.status, status);
    assert.deepEqual(body.remaining, remaining);
    assert.deepEqual(Object.keys(body).sort(), [
      "contractVersion",
      "error",
      "remaining",
    ]);
    assert.equal(body.error.code, code);
    assert.deepEqual(Object.keys(body.error).sort(), [
      "code",
      "requestId",
      "retryable",
    ]);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  }
});

test("learning receipt includes own-account remaining without another quota reservation", async () => {
  const f = fixture();
  f.principal.capabilities.push("own:learning:write");
  const remaining = {
    day: "2026-10-14",
    questions: 99,
    practiceCostMicros: 1,
    dailyCostMicros: 1,
    totalCostMicros: 1,
  };
  const receipt = {
    status: "saved",
    operationId: intakeId,
    requestHash: "1".repeat(64),
    sessionId: versionId,
    revision: "r1",
  };
  f.adapters.learning = {
    saveAnswer: async () => receipt,
    readSession: async (principal, sessionId) => {
      assert.equal(principal, f.principal);
      assert.equal(sessionId, receipt.sessionId);
      return { sessionId, revision: receipt.revision };
    },
    remaining: async (principal) => {
      assert.equal(principal, f.principal);
      return remaining;
    },
  };
  const response = await stage2Request(
    f.request("/api/local/v2/learning/answer", {
      headers: { "X-Learning-Readback": "session" },
      body: JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        operationId: intakeId,
        sessionId: versionId,
        expectedRevision: "r1",
        questionId: "q1",
        answer: "SYNTHETIC_ONLY",
      }),
    }),
    f.adapters,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    contractVersion: "unnc-stage2-v1",
    receipt,
    session: { sessionId: receipt.sessionId, revision: receipt.revision },
    remaining,
  });
});
function fixture() {
  const calls = { body: 0, resolve: 0, authorize: 0, mutation: 0, service: 0 };
  const principal = {
    kind: "account",
    accountId: id,
    dataOwner: id,
    username: "Alice_1",
    role: "user",
    capabilities: [
      "own:uploads:write",
      "own:intake:confirm",
      "own:tasks:write",
    ],
    grantRevision: "g1",
  };
  const adapters = {
    identity: {
      async resolve() {
        calls.resolve++;
        return principal;
      },
      async authorize() {
        calls.authorize++;
      },
      async taskScope() {
        throw new Error("unused synthetic taskScope");
      },
    },
    async mutationGuard(request) {
      calls.mutation++;
      if (request.headers.get("X-Workbench-CSRF") !== "synthetic-csrf")
        throw new Stage2BoundaryError("FORBIDDEN");
    },
    courses: async () => [],
    intake: {
      async status(p, resourceId) {
        calls.service++;
        return {
          marker: "SYNTHETIC_ONLY",
          owner: p.accountId,
          intakeId: resourceId,
        };
      },
      async cancel(p, input) {
        calls.service++;
        return { marker: "SYNTHETIC_ONLY", owner: p.accountId, input };
      },
      async upload(p, input) {
        calls.service++;
        return {
          marker: "SYNTHETIC_ONLY",
          owner: p.accountId,
          filename: input.filename,
          size: input.bytes.length,
        };
      },
    },
  };
  function request(
    pathname,
    { method = "POST", body = "{}", headers = {} } = {},
  ) {
    class WatchedRequest extends Request {
      get body() {
        calls.body++;
        return super.body;
      }
    }
    return new WatchedRequest(origin + pathname, {
      method,
      ...(method === "POST" ? { body } : {}),
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "X-Workbench-CSRF": "synthetic-csrf",
        ...headers,
      },
    });
  }
  return { calls, principal, adapters, request };
}
const operation = {
  contractVersion: "unnc-stage2-v1",
  operationId: "44444444-4444-4444-8444-444444444444",
  expectedRevision: "i1",
  intakeId,
};
test("large-upload entry stays disabled without an adapter and enforces CSRF before reading data", async () => {
  const f = fixture(),
    path = "/api/local/v2/intake/large-start";
  const input = {
    contractVersion: "unnc-stage2-v1",
    operationId: intakeId,
    filename: "synthetic.pdf",
    byteLength: 3,
    originalSha256: "a".repeat(64),
    courseId: versionId,
    generateExercises: false,
    reviewBeforeArchive: true,
  };
  let response = await stage2Request(
    f.request(path, { body: JSON.stringify(input) }),
    f.adapters,
  );
  assert.equal(response.status, 503);
  assert.equal(f.calls.body, 0);
  f.adapters.largeUpload = async (principal) => ({
    async start(_principal, value) {
      f.calls.service++;
      assert.equal(principal.accountId, id);
      return {
        ...value,
        revision: crypto.randomUUID(),
        state: "uploading",
        parts: [],
        uploadId: "private-id",
      };
    },
  });
  response = await stage2Request(
    f.request(path, {
      body: JSON.stringify(input),
      headers: { "X-Workbench-CSRF": "wrong" },
    }),
    f.adapters,
  );
  assert.equal(response.status, 403);
  assert.equal(f.calls.body, 0);
  const tooLarge = await stage2Request(
    f.request("/api/local/v2/intake/large-part", {
      body: "x",
      headers: {
        "Content-Length": String(5 * 1024 * 1024 + 1),
        "Content-Type": "application/octet-stream",
      },
    }),
    f.adapters,
  );
  assert.equal(tooLarge.status, 413);
  assert.equal(f.calls.body, 0);
  response = await stage2Request(
    f.request(path, { body: JSON.stringify(input) }),
    f.adapters,
  );
  assert.equal(response.status, 200);
  const value = await response.json();
  assert.equal(value.state, "uploading");
  assert.equal(Object.hasOwn(value, "uploadId"), false);
  assert.equal(f.calls.service, 1);
});
async function code(response, expectedStatus, expectedCode) {
  assert.equal(response.status, expectedStatus);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("Vary"), "Cookie");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  const payload = await response.json();
  assert.equal(payload.error.code, expectedCode);
  assert.match(payload.error.requestId, /^[a-f0-9-]{36}$/);
}

test("old routes remain for existing handler; unknown/method/encoded/trailing routes fail before identity/body", async () => {
  const f = fixture();
  assert.equal(
    await stage2Request(f.request("/api/local/sessions/grade"), f.adapters),
    null,
  );
  for (const [path, method] of [
    ["/api/local/v2/unknown", "POST"],
    ["/api/local/v2/intake/status", "POST"],
    ["/api/local/v2/intake/%63ancel", "POST"],
    ["/api/local/v2/intake/cancel/", "POST"],
  ])
    await code(
      await stage2Request(f.request(path, { method }), f.adapters),
      404,
      "NOT_FOUND",
    );
  assert.equal(f.calls.resolve, 0);
  assert.equal(f.calls.body, 0);
});
test("missing identity, preview, legacy and mismatched data owner are rejected without body/service access", async () => {
  for (const [principal, status, error] of [
    [null, 401, "AUTH_REQUIRED"],
    [{ kind: "preview" }, 403, "FORBIDDEN"],
    [{ kind: "legacy_admin" }, 403, "FORBIDDEN"],
    [
      { kind: "account", accountId: id, dataOwner: "legacy:admin" },
      503,
      "UNAVAILABLE",
    ],
  ]) {
    const f = fixture();
    f.adapters.identity.resolve = async () => principal;
    await code(
      await stage2Request(f.request("/api/local/v2/intake/cancel"), f.adapters),
      status,
      error,
    );
    assert.equal(f.calls.body, 0);
    assert.equal(f.calls.service, 0);
  }
});
test("capability denial and owner-only role guard precede body parsing", async () => {
  const f = fixture();
  f.principal.capabilities = [];
  await code(
    await stage2Request(f.request("/api/local/v2/intake/cancel"), f.adapters),
    403,
    "FORBIDDEN",
  );
  f.principal.capabilities = ["platform:admins:assign"];
  await code(
    await stage2Request(f.request("/api/local/v2/admins/assign"), f.adapters),
    403,
    "FORBIDDEN",
  );
  assert.equal(f.calls.body, 0);
});
test("same-origin and adapter CSRF guard reject mutations before body reads", async () => {
  for (const headers of [
    { Origin: "https://outside.invalid" },
    { "X-Workbench-CSRF": "invalid" },
  ]) {
    const f = fixture();
    await code(
      await stage2Request(
        f.request("/api/local/v2/intake/cancel", { headers }),
        f.adapters,
      ),
      403,
      "FORBIDDEN",
    );
    assert.equal(f.calls.body, 0);
    assert.equal(f.calls.service, 0);
  }
});
test("absent adapters fail closed and private exceptions are redacted", async () => {
  const f = fixture();
  delete f.adapters.intake;
  await code(
    await stage2Request(f.request("/api/local/v2/intake/cancel"), f.adapters),
    503,
    "UNAVAILABLE",
  );
  assert.equal(f.calls.body, 0);
  f.adapters.identity.resolve = async () => {
    throw new Error("SYNTHETIC_PRIVATE_KEY_DO_NOT_RETURN");
  };
  const response = await stage2Request(
    f.request("/api/local/v2/me", { method: "GET" }),
    f.adapters,
  );
  assert.equal(response.status, 503);
  assert.equal(
    (await response.text()).includes("SYNTHETIC_PRIVATE_KEY"),
    false,
  );
});
test("me serializes only frozen fields, excluding accidental token/storage attributes", async () => {
  const f = fixture();
  f.principal.token = "SYNTHETIC_SECRET_TOKEN";
  f.principal.privateStorageKey = "SYNTHETIC_PRIVATE_KEY";
  const response = await stage2Request(
    f.request("/api/local/v2/me", { method: "GET" }),
    f.adapters,
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.username, "Alice_1");
  assert.equal(payload.token, undefined);
  assert.equal(payload.privateStorageKey, undefined);
});
test("valid cancel dispatches own principal; forged owner and duplicate query fields never reach service", async () => {
  const f = fixture();
  const response = await stage2Request(
    f.request("/api/local/v2/intake/cancel", {
      body: JSON.stringify(operation),
    }),
    f.adapters,
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).owner, id);
  assert.equal(f.calls.service, 1);
  await code(
    await stage2Request(
      f.request("/api/local/v2/intake/cancel", {
        body: JSON.stringify({ ...operation, ownerId: "legacy:admin" }),
      }),
      f.adapters,
    ),
    422,
    "INVALID_INPUT",
  );
  await code(
    await stage2Request(
      f.request(
        "/api/local/v2/intake/status?intakeId=" +
          intakeId +
          "&intakeId=" +
          intakeId,
        { method: "GET" },
      ),
      f.adapters,
    ),
    422,
    "INVALID_INPUT",
  );
  assert.equal(f.calls.service, 1);
});
test("oversize declared or actual JSON is rejected; declaration rejects before body read", async () => {
  const f = fixture();
  await code(
    await stage2Request(
      f.request("/api/local/v2/intake/cancel", {
        headers: { "Content-Length": String(2 * 1024 * 1024 + 1) },
      }),
      f.adapters,
    ),
    413,
    "INVALID_INPUT",
  );
  assert.equal(f.calls.body, 0);
  await code(
    await stage2Request(
      f.request("/api/local/v2/intake/cancel", {
        body: "x".repeat(2 * 1024 * 1024 + 1),
      }),
      f.adapters,
    ),
    413,
    "INVALID_INPUT",
  );
  assert.equal(f.calls.service, 0);
});
test("multipart fields reject client hash and pass bytes only after mutation guard", async () => {
  for (const injectHash of [false, true]) {
    const f = fixture();
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", operation.operationId);
    form.set("filename", "synthetic.pdf");
    form.set(
      "file",
      new Blob(["%PDF-SYNTHETIC-ONLY"], { type: "application/pdf" }),
      "synthetic.pdf",
    );
    if (injectHash) form.set("serverSha256", "a".repeat(64));
    const request = new Request(origin + "/api/local/v2/intake/upload", {
      method: "POST",
      headers: { Origin: origin, "X-Workbench-CSRF": "synthetic-csrf" },
      body: form,
    });
    const response = await stage2Request(request, f.adapters);
    assert.equal(response.status, injectHash ? 422 : 200);
    assert.equal(f.calls.service, injectHash ? 0 : 1);
    assert.equal(f.calls.mutation, 1);
  }
});
test("automatic upload intent defaults to text extraction and never accepts caller authority", async () => {
  const courseId = "44444444-4444-4444-8444-444444444444";
  const automatic = {
    processingMode: "automatic",
    courseId,
    generateExercises: "false",
  };
  for (const [fields, expected] of [
    [{}, undefined],
    [automatic, { courseId, generateExercises: false }],
    [
      { ...automatic, generateExercises: "true" },
      { courseId, generateExercises: true },
    ],
    [
      { processingMode: "automatic", courseId },
      { courseId, generateExercises: false, extractText: true },
    ],
    [
      { ...automatic, extractText: "true" },
      { courseId, generateExercises: false, extractText: true },
    ],
    [{ courseId, generateExercises: "false" }, "invalid"],
    [{ processingMode: "automatic" }, "invalid"],
    [{ ...automatic, extractText: "false" }, "invalid"],
    [{ ...automatic, courseId: "not-a-course" }, "invalid"],
    [{ ...automatic, generateExercises: "FALSE" }, "invalid"],
    [{ ...automatic, ownerId: id }, "invalid"],
  ]) {
    const f = fixture();
    f.adapters.intake.upload = async (principal, input) => {
      f.calls.service++;
      assert.equal(principal, f.principal);
      assert.equal(input.filename, "课件.pdf");
      assert.deepEqual(input.autoProcess, expected);
      return { marker: "SYNTHETIC_ONLY" };
    };
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", operation.operationId);
    form.set("filename", "课件.pdf");
    form.set("file", new Blob(["%PDF-SYNTHETIC-ONLY"]), "课件.pdf");
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    const response = await stage2Request(
      new Request(origin + "/api/local/v2/intake/upload", {
        method: "POST",
        headers: { Origin: origin, "X-Workbench-CSRF": "synthetic-csrf" },
        body: form,
      }),
      f.adapters,
    );
    assert.equal(response.status, expected === "invalid" ? 422 : 200);
    assert.equal(f.calls.service, expected === "invalid" ? 0 : 1);
    assert.equal(f.calls.mutation, 1);
  }
});
test("queue GET is own authenticated metadata only, bounded and never dispatches", async () => {
  const f = fixture();
  f.adapters.intake.queue = async (principal, input) => {
    f.calls.service++;
    assert.equal(principal, f.principal);
    assert.deepEqual(input, { cursor: "opaque-cursor", limit: 20 });
    return { contractVersion: "unnc-stage2-v1", items: [], nextCursor: null };
  };
  const response = await stage2Request(
    f.request("/api/local/v2/intake/queue?cursor=opaque-cursor&limit=20", {
      method: "GET",
    }),
    f.adapters,
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.match(response.headers.get("Server-Timing") ?? "", /queue;dur=/);
  assert.equal(f.calls.mutation, 0);
  assert.equal(f.calls.service, 1);
  for (const suffix of [
    "?limit=0",
    "?limit=51",
    "?limit=1&limit=2",
    "?ownerId=" + id,
    "?cursor=" + "x".repeat(241),
  ]) {
    await code(
      await stage2Request(
        f.request("/api/local/v2/intake/queue" + suffix, { method: "GET" }),
        f.adapters,
      ),
      422,
      "INVALID_INPUT",
    );
  }
  assert.equal(f.calls.service, 1);
  f.adapters.identity.resolve = async () => null;
  await code(
    await stage2Request(
      f.request("/api/local/v2/intake/queue", { method: "GET" }),
      f.adapters,
    ),
    401,
    "AUTH_REQUIRED",
  );
  assert.equal(f.calls.service, 1);
});
test("retired clean-page route stays unavailable without reading an original", async () => {
  const f = fixture();
  let originalReads = 0;
  f.adapters.materials = {
    async cleanPage() {
      return Response.redirect(origin + "/private-original", 302);
    },
    async original() {
      originalReads++;
      return new Response("SYNTHETIC_PRIVATE");
    },
  };
  await code(
    await stage2Request(
      f.request(
        "/api/local/v2/materials/clean-page?materialVersionId=" +
          versionId +
          "&page=1",
        { method: "GET" },
      ),
      f.adapters,
    ),
    404,
    "NOT_FOUND",
  );
  assert.equal(originalReads, 0);
});

test("legacy guided mutations fail before writing while compatible clients proceed", async () => {
  const f = fixture();
  f.principal.capabilities.push(
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
  );
  let writes = 0;
  const receipt = {
    status: "saved",
    operationId: intakeId,
    requestHash: "1".repeat(64),
    sessionId: versionId,
    revision: "r1",
  };
  f.adapters.learning = {
    readSession: async () => ({ mode: "drill" }),
    open: async () => {
      writes++;
      return receipt;
    },
    saveAnswer: async () => {
      writes++;
      return receipt;
    },
    requestGrade: async () => {
      writes++;
      return receipt;
    },
    remaining: async () => null,
  };
  for (const [route, input] of [
    ["open", { mode: "drill" }],
    ["answer", { sessionId: versionId, answer: "不会" }],
    ["grade", { sessionId: versionId }],
  ]) {
    const body = JSON.stringify({
      contractVersion: "unnc-stage2-v1",
      operationId: intakeId,
      expectedRevision: "r0",
      ...input,
    });
    const legacy = await stage2Request(
      f.request(`/api/local/v2/learning/${route}`, { body }),
      f.adapters,
    );
    assert.equal(legacy.status, 503);
    assert.equal((await legacy.json()).error.code, "UNAVAILABLE");
    assert.equal(writes, 0);
    const modern = await stage2Request(
      f.request(`/api/local/v2/learning/${route}`, {
        body,
        headers: {
          "X-Guided-Answer-Contract": "2",
          "X-Learning-Execution": "background",
        },
      }),
      { ...f.adapters, learningBackground: true },
    );
    assert.equal(modern.status, 200);
    assert.equal(writes, 1);
    writes = 0;
  }
  f.adapters.learning.readSession = async () => ({ mode: "recall" });
  const recall = await stage2Request(
    f.request("/api/local/v2/learning/answer", {
      body: JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        operationId: intakeId,
        sessionId: versionId,
        expectedRevision: "r0",
        questionId: "q1",
        answer: "SYNTHETIC",
      }),
    }),
    f.adapters,
  );
  assert.equal(recall.status, 200);
  assert.equal(writes, 1);
});

test("learning readback is opt-in, binds exact answer revision or grade job, and keeps read failures closed", async () => {
  for (const [route, optIn, snapshot, include] of [
    ["answer", false, null, false],
    ["answer", true, { sessionId: versionId, revision: "r1" }, true],
    ["answer", true, { sessionId: versionId, revision: "r2" }, false],
    [
      "grade",
      true,
      { sessionId: versionId, revision: "r2", job: { operationId: intakeId } },
      true,
    ],
    [
      "grade",
      true,
      { sessionId: versionId, revision: "r2", job: { operationId: id } },
      false,
    ],
  ]) {
    const f = fixture();
    f.principal.capabilities.push("own:learning:write", "own:learning:grade");
    const receipt = {
      status: "saved",
      operationId: intakeId,
      requestHash: "1".repeat(64),
      sessionId: versionId,
      revision: "r1",
    };
    let reads = 0;
    f.adapters.learning = {
      saveAnswer: async () => receipt,
      requestGrade: async () => receipt,
      executeGrade: async () => ({ state: "complete" }),
      readSession: async (principal, sessionId) => {
        reads++;
        assert.equal(principal, f.principal);
        assert.equal(sessionId, receipt.sessionId);
        return snapshot;
      },
      remaining: async () => null,
    };
    const response = await stage2Request(
      f.request("/api/local/v2/learning/" + route, {
        headers: {
          "X-Guided-Answer-Contract": "2",
          ...(optIn ? { "X-Learning-Readback": "session" } : {}),
        },
        body: JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          operationId: intakeId,
          sessionId: versionId,
          expectedRevision: "r0",
          ...(route === "answer"
            ? { questionId: "q1", answer: "SYNTHETIC" }
            : {}),
        }),
      }),
      f.adapters,
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body, {
      contractVersion: "unnc-stage2-v1",
      receipt,
      ...(include ? { session: snapshot } : {}),
      remaining: null,
    });
    assert.equal(reads, Number(optIn));
  }
  const f = fixture();
  f.principal.capabilities.push("own:learning:write");
  f.adapters.learning = {
    saveAnswer: async () => ({ sessionId: versionId, revision: "r1" }),
    readSession: async () => {
      throw new Stage2BoundaryError("SOURCE_UNAVAILABLE", 403);
    },
    remaining: async () => null,
  };
  const response = await stage2Request(
    f.request("/api/local/v2/learning/answer", {
      headers: { "X-Learning-Readback": "session" },
      body: JSON.stringify({ contractVersion: "unnc-stage2-v1" }),
    }),
    f.adapters,
  );
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.error.code, "SOURCE_UNAVAILABLE");
  assert.equal(body.receipt, undefined);
  assert.equal(body.session, undefined);
});

test("opt-in private GET scope binds resolved owner/grant without changing old-client JSON", async () => {
  const f = fixture();
  f.principal.grantRevision = "grant:版本";
  const old = await stage2Request(
    f.request("/api/local/v2/courses", { method: "GET" }),
    f.adapters,
  );
  assert.equal(old.status, 200);
  assert.equal(old.headers.get("X-Workbench-Read-Owner"), null);
  const expected = await old.json();
  const scoped = await stage2Request(
    f.request("/api/local/v2/courses", {
      method: "GET",
      headers: {
        "X-Workbench-Read-Scope": "1",
        "X-Workbench-Read-Owner": intakeId,
      },
    }),
    f.adapters,
  );
  assert.equal(scoped.headers.get("X-Workbench-Read-Owner"), id);
  assert.equal(
    decodeURIComponent(scoped.headers.get("X-Workbench-Read-Grant")),
    "grant:版本",
  );
  assert.deepEqual(await scoped.json(), expected);
  assert.equal(scoped.headers.get("Cache-Control"), "private, no-store");
  assert.match(scoped.headers.get("Vary"), /Cookie.*X-Workbench-Read-Scope/);
  assert.equal(f.calls.mutation, 0);
});
test("followup context does not wait on remaining, source, or a model", async () => {
  const f = fixture();
  f.principal.capabilities.push("own:learning:read");
  const context = {
    basis: { sessionId: versionId, answerId: intakeId },
    question: "Specified original question?",
    answer: "Specified saved answer",
    feedback: "Specified feedback",
    prompt: "Which specific condition was missing?",
    candidate: null,
  };
  let remainingReads = 0,
    sessionReads = 0,
    sourceReads = 0,
    modelReads = 0;
  f.adapters.learning = {
    remaining: async () => {
      remainingReads++;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return null;
    },
    readSession: async () => {
      sessionReads++;
      throw new Error("full session read used");
    },
    readFollowupContext: async (principal, sessionId, answerId) => {
      assert.equal(principal, f.principal);
      assert.equal(sessionId, versionId);
      assert.equal(answerId, intakeId);
      return context;
    },
    source: async () => {
      sourceReads++;
      throw new Error("source used");
    },
    requestGrade: async () => {
      modelReads++;
      throw new Error("model used");
    },
  };
  const started = Date.now();
  const response = await stage2Request(
    f.request(
      "/api/local/v2/learning/followup-context?sessionId=" +
        versionId +
        "&answerId=" +
        intakeId,
      { method: "GET" },
    ),
    f.adapters,
  );
  const elapsed = Date.now() - started;
  assert.equal(response.status, 200);
  assert.ok(elapsed < 1000, `followup-context waited ${elapsed}ms`);
  assert.deepEqual(await response.json(), {
    contractVersion: "unnc-stage2-v1",
    context,
  });
  assert.equal(remainingReads, 0);
  assert.equal(sessionReads, 0);
  assert.equal(sourceReads, 0);
  assert.equal(modelReads, 0);
  assert.equal(f.calls.mutation, 0);
});
test("followup context rejects missing identity and missing learning-read without calling the service", async () => {
  const path =
    "/api/local/v2/learning/followup-context?sessionId=" +
    versionId +
    "&answerId=" +
    intakeId;
  let reads = 0;
  for (const [principal, status, error] of [
    [null, 401, "AUTH_REQUIRED"],
    [
      {
        kind: "account",
        accountId: id,
        dataOwner: id,
        username: "Alice_1",
        role: "user",
        capabilities: [],
        grantRevision: "g1",
      },
      403,
      "FORBIDDEN",
    ],
  ]) {
    const f = fixture();
    f.adapters.identity.resolve = async () => principal;
    f.adapters.learning = {
      readFollowupContext: async () => {
        reads++;
        throw new Error("unauthenticated followup-context read");
      },
    };
    await code(
      await stage2Request(f.request(path, { method: "GET" }), f.adapters),
      status,
      error,
    );
    assert.equal(f.calls.mutation, 0);
  }
  assert.equal(reads, 0);
});
test("a revoked opt-in read cannot release its already prepared private body", async () => {
  const f = fixture();
  f.adapters.courses = async () => [{ name: "SYNTHETIC_PRIVATE_BODY" }];
  f.adapters.identity.authorize = async () => {
    if (++f.calls.authorize === 2) throw new Stage2BoundaryError("FORBIDDEN");
  };
  const response = await stage2Request(
    f.request("/api/local/v2/courses", {
      method: "GET",
      headers: { "X-Workbench-Read-Scope": "1" },
    }),
    f.adapters,
  );
  assert.equal(response.status, 403);
  assert.equal(
    (await response.text()).includes("SYNTHETIC_PRIVATE_BODY"),
    false,
  );
  assert.equal(response.headers.get("X-Workbench-Read-Owner"), null);
});

test("quota-only history reads authenticated remaining questions without loading sessions", async () => {
  const f = fixture();
  f.principal.capabilities.push("own:learning:read");
  let reads = 0;
  const remaining = { day: "2026-10-14", questions: 42 };
  f.adapters.learning = {
    remaining: async (principal) => {
      assert.equal(principal, f.principal);
      reads++;
      return remaining;
    },
    history: () => assert.fail("session history must stay unloaded"),
  };
  const get = (url) =>
    stage2Request(
      f.request("/api/local/v2/learning/history?" + url, { method: "GET" }),
      f.adapters,
    );
  const response = await get("quotaOnly=1");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    contractVersion: "unnc-stage2-v1",
    remaining,
  });
  assert.equal((await get("quotaOnly=1&limit=2")).status, 422);
  assert.equal(reads, 1);
});
