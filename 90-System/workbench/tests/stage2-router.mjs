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
  entryPoints: [path.join(app, "cloud/stage2-router.ts")],
  outfile: path.join(temp, "router.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { stage2Request, Stage2BoundaryError } = await import(
  pathToFileURL(path.join(temp, "router.mjs"))
);
const origin = "https://stage2.synthetic.invalid";
const id = "11111111-1111-4111-8111-111111111111";
const intakeId = "22222222-2222-4222-8222-222222222222";
const versionId = "33333333-3333-4333-8333-333333333333";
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
test("clean-page redirect fallback is refused without reading an original", async () => {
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
    503,
    "UNAVAILABLE",
  );
  assert.equal(originalReads, 0);
});

const learningPosts = [
  "open",
  "answer",
  "cancel",
  "archive",
  "restore",
  "mastery",
  "grade",
];
test("native learning POSTs reject every principal before identity, body and service access", async () => {
  const base = fixture().principal;
  const capabilities = [
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
  ];
  for (const principal of [
    null,
    { kind: "preview" },
    { kind: "legacy_admin", role: "legacy_admin" },
    {
      kind: "legacy_admin",
      accountId: null,
      dataOwner: "legacy:admin",
      username: "Provest",
      role: "platform_owner",
      capabilities,
      grantRevision: "lo:synthetic-owner",
    },
    ...["user", "administrator", "platform_owner"].map((role) => ({
      ...base,
      role,
      capabilities,
    })),
  ]) {
    const f = fixture();
    f.adapters.identity.resolve = async () => {
      f.calls.resolve++;
      return principal;
    };
    f.adapters.learning = Object.fromEntries(
      [
        "open",
        "saveAnswer",
        "cancelGrade",
        "archive",
        "restore",
        "readMastery",
        "requestGrade",
        "executeGrade",
      ].map((name) => [
        name,
        async () => {
          f.calls.service++;
          return {};
        },
      ]),
    );
    for (const name of learningPosts)
      await code(
        await stage2Request(
          f.request("/api/local/v2/learning/" + name),
          f.adapters,
        ),
        403,
        "FORBIDDEN",
      );
    assert.deepEqual(f.calls, {
      body: 0,
      resolve: 0,
      authorize: 0,
      mutation: 0,
      service: 0,
    });
  }
});
test("actual D1 ordinary and platform owner cannot write native learning even with persisted old grants", async (t) => {
  const { stage3Fixture, ALICE } =
    await import("./fixtures/stage3-runtime-fixture.mjs");
  const { OWNER } = await import("./fixtures/stage2-runtime-fixture.mjs");
  const f = await stage3Fixture(t, {
    runtime: "D1",
    ownerPreview: true,
    async beforeRuntime({ DB }) {
      // Only this disposable D1 models persisted legacy learning grants.
      const { sql } = await DB.prepare(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='account_capability_grants'",
      ).first();
      const legacySql = sql.replace(
        "'business:body:read'",
        "'business:body:read','own:learning:write','own:learning:grade'",
      );
      assert.notEqual(legacySql, sql);
      assert.equal(
        (
          await DB.prepare(
            "SELECT COUNT(*) AS n FROM account_capability_grants",
          ).first()
        ).n,
        0,
      );
      await DB.batch([
        DB.prepare("DROP TABLE account_capability_grants"),
        DB.prepare(legacySql),
      ]);
    },
  });
  for (const [actor, role] of [
    [ALICE, "user"],
    [OWNER, "platform_owner"],
  ]) {
    const response = await f.call(actor, "/me");
    assert.equal(response.status, 200);
    const ordinary = await response.json();
    assert.equal(ordinary.role, role);
    assert.equal(ordinary.capabilities.includes("own:learning:read"), true);
    for (const capability of ["own:learning:write", "own:learning:grade"])
      assert.equal(ordinary.capabilities.includes(capability), false);
    await f.run(
      "INSERT INTO account_grant_state VALUES(?,'synthetic-old-learning')",
      actor,
    );
    for (const capability of ["own:learning:write", "own:learning:grade"])
      await f.run(
        "INSERT INTO account_capability_grants VALUES(?,?,'synthetic-old-learning',NULL)",
        actor,
        capability,
      );
    const grantedResponse = await f.call(actor, "/me");
    assert.equal(grantedResponse.status, 200);
    const granted = await grantedResponse.json();
    assert.equal(granted.role, role);
    for (const capability of ["own:learning:write", "own:learning:grade"])
      assert.equal(granted.capabilities.includes(capability), true);
    for (const name of learningPosts)
      await code(
        await f.call(actor, "/learning/" + name, {
          method: "POST",
          input: {},
        }),
        403,
        "FORBIDDEN",
      );
  }
  for (const table of [
    "private_learning_sessions",
    "private_learning_mastery",
    "private_learning_operations",
    "private_learning_model_calls",
  ])
    assert.equal(
      (await f.DB.prepare("SELECT COUNT(*) AS n FROM " + table).first()).n,
      0,
    );
  assert.equal(f.sendCount, 0);
});
