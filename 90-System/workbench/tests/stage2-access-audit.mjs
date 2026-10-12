// Bundled server adapters + real local SQLite, synthetic signed-in accounts.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  auditTestSchema,
  actorId,
  otherId,
  resourceId,
  legacyPracticeId,
  bodyAt,
  bodyMarker,
  token,
  origin,
  taskPayload,
  taskMapping,
  sqliteD1,
} from "./stage2-access-audit-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-audit-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/access/audit.ts"; export * from "./cloud/access/body-readers.ts"; export * from "./cloud/access/identity.ts"; export {tokenHash} from "./cloud/accounts.ts"; export * from "./cloud/access/audit-events.mjs";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "audit.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const a = await import(pathToFileURL(path.join(temp, "audit.mjs")));

async function fixture(t, hooks = {}) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8"));
  for (const name of [
    "0002-isolated-account-preview.sql",
    "0003-owner-task-content.sql",
    "0004-student-email.sql",
  ])
    sql.exec(fs.readFileSync(path.join(app, "cloud/migrations", name), "utf8"));
  sql.exec(auditTestSchema);
  for (const [id, name] of [
    [actorId, "reader_a"],
    [otherId, "student_b"],
  ])
    sql
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,'synthetic','user',?)",
      )
      .run(id, name, Date.now());
  sql
    .prepare("INSERT INTO account_grant_state VALUES(?,'grant-1')")
    .run(actorId);
  for (const capability of ["business:manage", "business:body:read"])
    sql
      .prepare(
        "INSERT INTO account_capability_grants VALUES(?,?,'grant-1',NULL)",
      )
      .run(actorId, capability);
  const now = Date.now();
  sql
    .prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)")
    .run(await a.tokenHash(token), actorId, now, now, now + 600000);
  sql
    .prepare("INSERT INTO account_task_content VALUES(?,?,?,?,?)")
    .run(otherId, taskMapping.legacyId, bodyAt, bodyAt, taskPayload);
  const DB = sqliteD1(sql, hooks);
  const identity = a.createIdentityPort({
    DB,
    ACCOUNTS_ENABLED: "true",
    STAGE2_ACCESS_ENABLED: "true",
  });
  const headers = {
    Cookie: "__Host-workbench=" + token,
    Origin: origin,
    "X-Workbench-CSRF": await a.tokenHash("csrf:" + token),
    "Content-Type": "application/json",
  };
  const request = (extra = {}) =>
    new Request(origin + "/api/local/v2/admin/body", {
      method: "POST",
      headers: { ...headers, ...extra },
    });
  const principal = await identity.resolve(request());
  const audit = a.createAdminAuditPort({ db: DB, identity });
  let map = { ...taskMapping };
  const reader = a.createMappedLegacyBodyReader(DB, {
    async lookup(kind, id) {
      return map?.kind === kind && map?.resourceId === id ? { ...map } : null;
    },
  });
  const input = {
    kind: "task_body",
    resourceId,
    page: null,
    purpose: "support",
    requestId: crypto.randomUUID(),
  };
  const rows = () =>
    sql.prepare("SELECT * FROM account_admin_audit ORDER BY rowid").all();
  const bodyQueries = () =>
    DB.queries.filter(
      (query) =>
        /SELECT.*(?:payload|\*)/i.test(query) &&
        /account_task_content|cloud_sessions/.test(query),
    );
  return {
    sql,
    DB,
    identity,
    headers,
    request,
    principal,
    audit,
    reader,
    input,
    rows,
    bodyQueries,
    setMap(value) {
      map = value;
    },
  };
}
const rejects = (promise, code, status) =>
  assert.rejects(
    promise,
    (error) =>
      error.code === code && (status === undefined || error.status === status),
  );
function countingReader(reader) {
  const counts = { describes: 0, reads: 0 };
  return {
    counts,
    reader: {
      async describe(...input) {
        counts.describes++;
        return reader.describe(...input);
      },
      async read(target) {
        counts.reads++;
        return reader.read(target);
      },
    },
  };
}

test("durable approval precedes body SQL, result follows full read, audit never contains private body/token/key", async (t) => {
  const f = await fixture(t);
  const wrapped = countingReader({
    describe: (...input) => f.reader.describe(...input),
    async read(target) {
      assert.deepEqual(
        f.rows().map((row) => row.phase),
        ["approved"],
      );
      assert.equal(f.bodyQueries().length, 0);
      return f.reader.read(target);
    },
  });
  const response = await f.audit.read(f.principal, wrapped.reader, f.input);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).body.markdown, bodyMarker);
  assert.deepEqual(
    f.rows().map((row) => row.phase),
    ["approved", "succeeded"],
  );
  assert.deepEqual(wrapped.counts, { describes: 1, reads: 1 });
  assert.equal(f.rows()[0].actor_id, actorId);
  assert.equal(f.rows()[0].target_owner, otherId);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("Vary"), "Cookie");
  assert.equal(
    response.headers.get("X-Admin-Audit-Reference"),
    f.rows()[0].event_id,
  );
  const serialized = JSON.stringify(f.rows());
  for (const privateValue of [
    bodyMarker,
    token,
    "site_synthetic_task",
    "synthetic-proof-1",
    "payload",
    "password_hash",
  ])
    assert.equal(serialized.includes(privateValue), false);
});

test("copied principal, ordinary capability and legacy/preview identities fail before metadata or body reads", async (t) => {
  for (const kind of ["forged", "ordinary", "preview", "legacy"]) {
    await t.test(kind, async (s) => {
      const f = await fixture(s);
      let principal = f.principal;
      if (kind === "forged") principal = structuredClone(principal);
      if (kind === "ordinary")
        f.sql
          .prepare(
            "UPDATE account_capability_grants SET revoked_at=? WHERE user_id=? AND capability='business:body:read'",
          )
          .run(bodyAt, actorId);
      if (kind === "preview")
        principal = {
          kind: "preview",
          accountId: null,
          dataOwner: null,
          username: "preview",
          role: "preview",
          capabilities: [],
          grantRevision: null,
        };
      if (kind === "legacy")
        principal = {
          kind: "legacy_admin",
          accountId: null,
          dataOwner: "legacy:admin",
          username: "admin",
          role: "legacy_admin",
          capabilities: [],
          grantRevision: null,
        };
      const counted = countingReader(f.reader);
      await rejects(
        f.audit.read(principal, counted.reader, f.input),
        "FORBIDDEN",
        403,
      );
      assert.deepEqual(counted.counts, { describes: 0, reads: 0 });
      assert.equal(f.bodyQueries().length, 0);
      assert.equal(f.rows().at(-1).phase, "denied");
      assert.equal(f.rows().at(-1).target_owner, null);
      assert.equal(
        f.rows().at(-1).actor_id,
        kind === "ordinary" ? actorId : null,
      );
    });
  }
});

test("revocation or grant revision change after approved audit returns no body and performs zero body SQL", async (t) => {
  for (const change of ["revoke", "revision"])
    await t.test(change, async (s) => {
      let f;
      f = await fixture(s, {
        afterRun(query, values) {
          if (
            query.startsWith("INSERT INTO account_admin_audit") &&
            values[3] === "approved"
          ) {
            if (change === "revoke")
              f.sql
                .prepare(
                  "UPDATE account_capability_grants SET revoked_at=? WHERE user_id=? AND capability='business:body:read'",
                )
                .run(bodyAt, actorId);
            else {
              f.sql
                .prepare(
                  "UPDATE account_grant_state SET revision='grant-2' WHERE user_id=?",
                )
                .run(actorId);
              f.sql
                .prepare(
                  "UPDATE account_capability_grants SET revision='grant-2' WHERE user_id=?",
                )
                .run(actorId);
            }
          }
        },
      });
      const counted = countingReader(f.reader);
      await rejects(
        f.audit.read(f.principal, counted.reader, f.input),
        "FORBIDDEN",
        403,
      );
      assert.equal(counted.counts.reads, 0);
      assert.equal(f.bodyQueries().length, 0);
      assert.deepEqual(
        f.rows().map((row) => row.phase),
        ["approved", "failed"],
      );
    });
});

test("approved audit abort, ignored insert and corrupt readback all fail closed with zero body reads", async (t) => {
  for (const mode of ["abort", "ignore", "corrupt", "missing"])
    await t.test(mode, async (s) => {
      const f = await fixture(s);
      if (mode === "missing") f.sql.exec("DROP TABLE account_admin_audit");
      else if (mode === "corrupt")
        f.sql.exec(
          "CREATE TRIGGER corrupt_audit AFTER INSERT ON account_admin_audit WHEN NEW.phase='approved' BEGIN UPDATE account_admin_audit SET target_revision='corrupted' WHERE event_id=NEW.event_id; END",
        );
      else
        f.sql.exec(
          `CREATE TRIGGER reject_audit BEFORE INSERT ON account_admin_audit WHEN NEW.phase='approved' BEGIN SELECT RAISE(${mode === "abort" ? "ABORT,'synthetic failure'" : "IGNORE"}); END`,
        );
      const counted = countingReader(f.reader);
      await rejects(
        f.audit.read(f.principal, counted.reader, f.input),
        "UNAVAILABLE",
        503,
      );
      assert.equal(counted.counts.reads, 0);
      assert.equal(f.bodyQueries().length, 0);
    });
});

test("completion audit failure discards already-read body and appends stable failure", async (t) => {
  const f = await fixture(t);
  f.sql.exec(
    "CREATE TRIGGER fail_result BEFORE INSERT ON account_admin_audit WHEN NEW.phase='succeeded' BEGIN SELECT RAISE(IGNORE); END",
  );
  await rejects(
    f.audit.read(f.principal, f.reader, f.input),
    "UNAVAILABLE",
    503,
  );
  assert.equal(f.bodyQueries().length, 1);
  assert.deepEqual(
    f.rows().map((row) => row.phase),
    ["approved", "failed"],
  );
  assert.equal(f.rows().at(-1).reason, "UNAVAILABLE");
  assert.equal(JSON.stringify(f.rows()).includes(bodyMarker), false);
});

test("reader failures, unsafe types, over-limit streams and mid-read revocation never return body", async (t) => {
  for (const mode of ["throw", "html", "large", "stream", "revoke"])
    await t.test(mode, async (s) => {
      const f = await fixture(s);
      const reader = {
        describe: (...input) => f.reader.describe(...input),
        async read() {
          if (mode === "throw")
            throw new Error("SECRET_EXCEPTION:" + bodyMarker);
          if (mode === "html")
            return new Response("<script>secret()</script>", {
              headers: { "Content-Type": "text/html" },
            });
          if (mode === "large")
            return new Response("x".repeat(40), {
              headers: { "Content-Type": "text/plain" },
            });
          if (mode === "stream")
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode(bodyMarker));
                  controller.error(new Error("SECRET_STREAM_ERROR"));
                },
              }),
              { headers: { "Content-Type": "text/plain" } },
            );
          f.sql
            .prepare(
              "UPDATE account_capability_grants SET revoked_at=? WHERE user_id=? AND capability='business:body:read'",
            )
            .run(bodyAt, actorId);
          return new Response(bodyMarker, {
            headers: { "Content-Type": "text/plain" },
          });
        },
      };
      const audit = a.createAdminAuditPort({
        db: f.DB,
        identity: f.identity,
        maxBodyBytes: mode === "large" ? 20 : 20 * 1024 * 1024,
      });
      await rejects(
        audit.read(f.principal, reader, f.input),
        mode === "revoke" ? "FORBIDDEN" : "UNAVAILABLE",
      );
      assert.deepEqual(
        f.rows().map((row) => row.phase),
        ["approved", "failed"],
      );
      assert.equal(JSON.stringify(f.rows()).includes(bodyMarker), false);
    });
});

test("unknown target and strict invalid input are denied without exposing target ownership", async (t) => {
  const f = await fixture(t);
  f.setMap(null);
  await rejects(f.audit.read(f.principal, f.reader, f.input), "NOT_FOUND", 404);
  assert.equal(f.rows()[0].target_owner, null);
  assert.equal(f.rows()[0].target_revision, null);
  for (const input of [
    { ...f.input, ownerId: otherId },
    { ...f.input, resourceId: "../private/source.pdf" },
    { ...f.input, page: 1 },
    { ...f.input, purpose: "SECRET_PURPOSE" },
  ])
    await rejects(
      f.audit.read(f.principal, f.reader, input),
      "INVALID_INPUT",
      422,
    );
  assert.equal(f.bodyQueries().length, 0);
  assert.equal(JSON.stringify(f.rows()).includes("SECRET_PURPOSE"), false);
});

test("legacy task reader describes metadata only, refuses forged targets and rechecks changes before body SQL", async (t) => {
  const f = await fixture(t);
  const target = await f.reader.describe("task_body", resourceId, null);
  assert.equal(target.ownerId, otherId);
  assert.equal(f.bodyQueries().length, 0);
  await rejects(f.reader.read({ ...target }), "FORBIDDEN", 403);
  f.sql
    .prepare("UPDATE account_task_content SET edited_at=? WHERE owner_id=?")
    .run("2026-10-12T01:00:00.000Z", otherId);
  await rejects(f.reader.read(target), "REVISION_CONFLICT", 409);
  assert.equal(f.bodyQueries().length, 0);
});

test("mapping removal/window/source change never chooses an arbitrary record or reads payload", async (t) => {
  const f = await fixture(t);
  const target = await f.reader.describe("task_body", resourceId, null);
  f.setMap({
    ...taskMapping,
    windowEnd: "2026-10-11T12:00:00.000Z",
    mappingRevision: "map-2",
  });
  await rejects(f.reader.read(target), "REVISION_CONFLICT", 409);
  assert.equal(await f.reader.describe("task_body", resourceId, null), null);
  f.setMap({ ...taskMapping, source: "cloud_sessions" });
  await rejects(
    f.reader.describe("task_body", resourceId, null),
    "UNAVAILABLE",
    503,
  );
  assert.equal(f.bodyQueries().length, 0);
});

test("task mapping must use the exact canonical cache key, never normalize to another body row", async (t) => {
  const f = await fixture(t);
  f.setMap({ ...taskMapping, legacyId: legacyPracticeId });
  f.sql
    .prepare("INSERT INTO account_task_content VALUES(?,?,?,?,?)")
    .run(otherId, legacyPracticeId, bodyAt, bodyAt, taskPayload);
  f.sql.prepare("INSERT INTO account_task_content VALUES(?,?,?,?,?)").run(
    otherId,
    legacyPracticeId.replaceAll("-", ""),
    bodyAt,
    bodyAt,
    JSON.stringify({
      format: "markdown-v1",
      complete: true,
      markdown: "DIFFERENT_SYNTHETIC_ROW",
    }),
  );
  const target = await f.reader.describe("task_body", resourceId, null);
  assert.equal(f.bodyQueries().length, 0);
  const response = await f.reader.read(target);
  assert.equal((await response.json()).body.markdown, bodyMarker);
});

test("explicit proven UUID owner can read mapped personal practice within the trusted historical window", async (t) => {
  const f = await fixture(t);
  f.sql
    .prepare("INSERT INTO cloud_sessions VALUES(?,'personal',?,?,'draft',?)")
    .run(
      legacyPracticeId,
      bodyAt,
      bodyAt,
      JSON.stringify({ answer: bodyMarker }),
    );
  f.sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,graded_at,result) VALUES(?,'graded',?,?)",
    )
    .run(
      legacyPracticeId,
      bodyAt,
      JSON.stringify({ feedback: "SYNTHETIC_PRIVATE_REVIEW" }),
    );
  f.setMap({
    ...taskMapping,
    kind: "practice_body",
    ownerId: otherId,
    storageOwner: "personal",
    source: "cloud_sessions",
    legacyId: legacyPracticeId,
  });
  const response = await f.audit.read(f.principal, f.reader, {
    ...f.input,
    kind: "practice_body",
  });
  const detail = await response.json();
  assert.equal(detail.body.answer, bodyMarker);
  assert.equal(detail.review.result.feedback, "SYNTHETIC_PRIVATE_REVIEW");
  assert.equal(f.rows()[0].target_owner, otherId);
  f.setMap({
    ...taskMapping,
    kind: "practice_body",
    ownerId: otherId,
    storageOwner: "personal",
    source: "cloud_sessions",
    legacyId: legacyPracticeId,
    windowEnd: "2026-10-11T12:00:00.000Z",
  });
  assert.equal(
    await f.reader.describe("practice_body", resourceId, null),
    null,
  );
});

test("practice review metadata changes after describe are rejected before answer or grading body reads", async (t) => {
  const f = await fixture(t);
  f.sql
    .prepare("INSERT INTO cloud_sessions VALUES(?,'personal',?,?,'draft',?)")
    .run(
      legacyPracticeId,
      bodyAt,
      bodyAt,
      JSON.stringify({ answer: bodyMarker }),
    );
  f.sql
    .prepare(
      "INSERT INTO cloud_reviews(session_id,status,graded_at,result) VALUES(?,'graded',?,?)",
    )
    .run(
      legacyPracticeId,
      bodyAt,
      JSON.stringify({ feedback: "SYNTHETIC_PRIVATE_REVIEW" }),
    );
  f.setMap({
    ...taskMapping,
    kind: "practice_body",
    storageOwner: "personal",
    source: "cloud_sessions",
    legacyId: legacyPracticeId,
  });
  const target = await f.reader.describe("practice_body", resourceId, null);
  assert.equal(f.bodyQueries().length, 0);
  f.sql
    .prepare("UPDATE cloud_reviews SET graded_at=? WHERE session_id=?")
    .run("2026-10-12T01:00:00.000Z", legacyPracticeId);
  await rejects(f.reader.read(target), "REVISION_CONFLICT", 409);
  assert.equal(f.bodyQueries().length, 0);
});

test("registered B reader is explicit; no material fallback and no forged/replayed target", async (t) => {
  const f = await fixture(t);
  const empty = a.createBodyReaderRegistry([
    { kinds: ["task_body", "practice_body"], reader: f.reader },
  ]);
  assert.equal(
    await empty.describe("material_original", resourceId, null),
    null,
  );
  let reads = 0;
  const external = {
    async describe(kind, resourceId, page) {
      return {
        kind,
        resourceId,
        page,
        ownerId: otherId,
        revision: "material-1",
      };
    },
    async read() {
      reads++;
      return new Response("synthetic", {
        headers: { "Content-Type": "application/pdf" },
      });
    },
  };
  const registry = a.createBodyReaderRegistry([
    { kinds: ["material_original", "material_clean_page"], reader: external },
  ]);
  const target = await registry.describe("material_original", resourceId, null);
  await rejects(registry.read({ ...target }), "FORBIDDEN", 403);
  assert.equal(reads, 0);
  await registry.read(target);
  await rejects(registry.read(target), "FORBIDDEN", 403);
  assert.equal(reads, 1);
});

test("verified clean page PNG/JPEG are audited, while wrong magic, SVG and other-kind images are rejected", async (t) => {
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const jpeg = Uint8Array.from([255, 216, 255, 224]);
  for (const [name, type, bytes, kind, valid] of [
    ["png", "image/png", png, "material_clean_page", true],
    ["jpeg", "image/jpeg", jpeg, "material_clean_page", true],
    ["wrong-png", "image/png", jpeg, "material_clean_page", false],
    ["wrong-jpeg", "image/jpeg", png, "material_clean_page", false],
    [
      "svg",
      "image/svg+xml",
      new TextEncoder().encode("<svg onload='SECRET_SCRIPT()'/>"),
      "material_clean_page",
      false,
    ],
    ["other-kind", "image/png", png, "material_original", false],
  ])
    await t.test(name, async (s) => {
      const f = await fixture(s);
      const reader = {
        async describe(kind, id, page) {
          return {
            kind,
            resourceId: id,
            ownerId: otherId,
            page,
            revision: "clean-1",
          };
        },
        async read() {
          return new Response(bytes, {
            headers: {
              "Content-Type": type,
              "X-Storage-Key": "SECRET_PRIVATE_KEY",
            },
          });
        },
      };
      const input = {
        ...f.input,
        kind,
        page: kind === "material_clean_page" ? 1 : null,
      };
      if (valid) {
        const response = await f.audit.read(f.principal, reader, input);
        assert.equal(response.headers.get("Content-Type"), type);
        assert.equal(response.headers.has("X-Storage-Key"), false);
        assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
        assert.deepEqual(
          f.rows().map((row) => row.phase),
          ["approved", "succeeded"],
        );
      } else {
        await rejects(
          f.audit.read(f.principal, reader, input),
          "UNAVAILABLE",
          503,
        );
        assert.deepEqual(
          f.rows().map((row) => row.phase),
          ["approved", "failed"],
        );
      }
      assert.equal(
        JSON.stringify(f.rows()).includes("SECRET_PRIVATE_KEY"),
        false,
      );
      assert.equal(JSON.stringify(f.rows()).includes("SECRET_SCRIPT"), false);
    });
});

test("real identity route helper rejects missing auth, CSRF/origin, wrong route and advertised size before body consumption", async (t) => {
  for (const mode of [
    "anonymous",
    "csrf",
    "origin",
    "route",
    "length",
    "capability",
  ])
    await t.test(mode, async (s) => {
      const f = await fixture(s);
      let consumed = 0;
      const headers = { ...f.headers };
      if (mode === "anonymous") delete headers.Cookie;
      if (mode === "csrf") delete headers["X-Workbench-CSRF"];
      if (mode === "origin") headers.Origin = "https://untrusted.invalid";
      if (mode === "length") headers["Content-Length"] = String(100000);
      if (mode === "capability")
        f.sql
          .prepare(
            "UPDATE account_capability_grants SET revoked_at=? WHERE user_id=? AND capability='business:body:read'",
          )
          .run(bodyAt, actorId);
      const stream = new ReadableStream(
        {
          pull(controller) {
            consumed++;
            controller.enqueue(new TextEncoder().encode("SECRET_REQUEST_BODY"));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const request = new Request(
        origin + "/api/local/v2/admin/body" + (mode === "route" ? "/" : ""),
        { method: "POST", headers, body: stream, duplex: "half" },
      );
      const response = await a.handleAdminBodyRequest(
        request,
        f.identity,
        f.audit,
        f.reader,
      );
      assert.equal(
        response.status,
        mode === "anonymous"
          ? 401
          : mode === "route"
            ? 404
            : mode === "length"
              ? 413
              : 403,
      );
      assert.equal(consumed, 0);
      assert.equal(f.bodyQueries().length, 0);
      assert.equal(f.rows()[0].phase, "denied");
      assert.deepEqual(Object.keys((await response.json()).error).sort(), [
        "code",
        "requestId",
        "retryable",
      ]);
    });
});

test("HTTP schema/body size failure audited, valid request returns private body only after approval", async (t) => {
  const f = await fixture(t);
  const input = {
    contractVersion: "unnc-stage2-v1",
    kind: "task_body",
    resourceId,
    page: null,
    purpose: "support",
  };
  for (const body of [
    JSON.stringify({ ...input, ownerId: otherId }),
    "{",
    "x".repeat(17000),
  ]) {
    const response = await a.handleAdminBodyRequest(
      new Request(origin + "/api/local/v2/admin/body", {
        method: "POST",
        headers: f.headers,
        body,
      }),
      f.identity,
      f.audit,
      f.reader,
    );
    assert.equal(response.status, body.length > 16384 ? 413 : 422);
  }
  assert.equal(f.bodyQueries().length, 0);
  const response = await a.handleAdminBodyRequest(
    new Request(origin + "/api/local/v2/admin/body", {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify(input),
    }),
    f.identity,
    f.audit,
    f.reader,
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).body.markdown, bodyMarker);
  assert.deepEqual(
    f.rows().map((row) => row.phase),
    ["denied", "denied", "denied", "approved", "succeeded"],
  );
});

test("event helper rejects extra/private fields and body path IDs; only reset allows trusted historical account slug", () => {
  const event = {
    eventId: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    action: "body_read",
    phase: "denied",
    actorId: actorId,
    grantRevision: "grant-1",
    targetOwner: otherId,
    targetKind: "task_body",
    targetId: resourceId,
    targetRevision: "task-1",
    page: null,
    purpose: "support",
    reason: "FORBIDDEN",
    createdAt: bodyAt,
  };
  for (const mutated of [
    { ...event, token },
    { ...event, reason: "SECRET_EXCEPTION " + bodyMarker },
    { ...event, targetId: "private/source.pdf" },
    { ...event, targetOwner: "admin" },
  ])
    assert.throws(() => a.auditInsert(mutated), /INVALID_AUDIT_METADATA/);
  assert.doesNotThrow(() =>
    a.auditInsert({
      ...event,
      action: "password_reset",
      targetKind: "account",
      targetId: "historical_account",
      page: null,
      purpose: null,
    }),
  );
  assert.throws(
    () =>
      a.auditInsert({
        ...event,
        action: "administrator_assignment",
        targetKind: "account",
        targetId: "historical_account",
        page: null,
        purpose: null,
      }),
    /INVALID_AUDIT_METADATA/,
  );
});
