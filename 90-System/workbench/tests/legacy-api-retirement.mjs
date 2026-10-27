// Disposable SQLite/API checks. No real users, external model calls or production data.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  sqliteDriver,
  ALICE,
} from "./fixtures/stage2-runtime-fixture.mjs";

const routes = [
  "/api/local/sessions",
  "/api/local/sessions/grade",
  "/api/local/sessions/drill-answer",
  "/api/local/questions/split",
  "/api/local/history/archive",
  "/api/local/sessions/import",
  "/api/local/sync",
];

test("retired legacy writes cannot mutate or call a model; original auth and historical reads remain", async (t) => {
  const api = await stage2Api(t, {
    additionalExports: 'export {sessionToken} from "./cloud/handler.ts";',
  });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(
    fs.readFileSync(new URL("../cloud/schema.sql", import.meta.url), "utf8"),
  );
  const ownId = "11111111-1111-4111-8111-111111111111";
  const archivedId = "22222222-2222-4222-8222-222222222222";
  const foreignId = "33333333-3333-4333-8333-333333333333";
  const time = "2026-10-27T09:00:00.000Z";
  const original = {
    label: "SYNTHETIC_EXISTING_RECORD",
    items: [
      {
        id: "SYN-W01-RQ01",
        course: "SYN",
        week: "Week01",
        question: "Synthetic historical prompt",
        answer: "SYNTHETIC_ORIGINAL_ANSWER",
        state: "answered",
      },
    ],
    index: 1,
  };
  for (const [id, owner, marker] of [
    [ownId, "admin", "SYNTHETIC_ORIGINAL_ANSWER"],
    [archivedId, "personal", "SYNTHETIC_ARCHIVED_ANSWER"],
    [foreignId, "foreign-owner", "SYNTHETIC_FOREIGN_ANSWER"],
  ]) {
    const payload = structuredClone(original);
    payload.items[0].answer = marker;
    sql
      .prepare("INSERT INTO cloud_sessions VALUES(?,?,?,?,?,?)")
      .run(id, owner, time, time, "awaiting-review", JSON.stringify(payload));
  }
  sql
    .prepare("INSERT INTO practice_archives VALUES(?,?,?,?,?)")
    .run(archivedId, time, null, time, "synthetic-existing-op");
  const env = {
    DB: sqliteDriver(sql),
    SESSION_SECRET: "synthetic-retired-only",
    LOGIN_PASSWORD_HASH: "synthetic-not-a-credential",
    ASSETS: {
      fetch() {
        throw Error("Retired writes must not request source bytes");
      },
    },
  };
  const origin = "https://retired-api.invalid";
  const tokens = Object.fromEntries(
    await Promise.all(
      ["admin", "preview"].map(async (role) => [
        role,
        await api.sessionToken(env.SESSION_SECRET, role),
      ]),
    ),
  );
  const request = (
    route,
    { role = "admin", method = "POST", requestOrigin = origin } = {},
  ) =>
    new Request(origin + route, {
      method,
      headers: {
        ...(role ? { Cookie: "__Host-workbench=" + tokens[role] } : {}),
        ...(method === "POST"
          ? { Origin: requestOrigin, "Content-Type": "application/json" }
          : {}),
      },
      // Retirement must happen without parsing or replaying an old operation body.
      ...(method === "POST" ? { body: "{invalid-retired-body" } : {}),
    });
  const before = sql.prepare("SELECT total_changes() n").get().n;
  for (const route of routes) {
    const response = await api.cloudRequest(request(route), env);
    assert.equal(response.status, 410, route);
    const body = await response.json();
    assert.equal(body.code, "LEGACY_FEATURE_RETIRED");
    assert.equal(
      body.destination,
      route.includes("/history/") ? "/history" : "/practice/recall",
    );
    assert.equal(
      (await api.cloudRequest(request(route, { role: null }), env)).status,
      401,
      route + " anonymous",
    );
    assert.equal(
      (await api.cloudRequest(request(route, { role: "preview" }), env)).status,
      403,
      route + " preview",
    );
    assert.equal(
      (
        await api.cloudRequest(
          request(route, { requestOrigin: "https://foreign.invalid" }),
          env,
        )
      ).status,
      403,
      route + " origin",
    );
  }
  for (const route of [
    "/api/local/preview/grade",
    "/api/local/preview/drill-answer",
  ]) {
    const response = await api.cloudRequest(
      request(route, { role: "preview" }),
      env,
    );
    assert.equal(response.status, 410, route);
    assert.equal((await response.json()).code, "LEGACY_FEATURE_RETIRED");
  }
  assert.equal(sql.prepare("SELECT total_changes() n").get().n, before);
  const read = async (route) => {
    const response = await api.cloudRequest(
      request(route, { method: "GET" }),
      env,
    );
    assert.equal(response.status, 200, route);
    return response.json();
  };
  const visible = await read("/api/local/history");
  assert.equal(visible.total, 1);
  assert.equal(visible.records[0].id, ownId);
  const detail = await read("/api/local/history/session?id=" + ownId);
  assert.ok(JSON.stringify(detail).includes("SYNTHETIC_ORIGINAL_ANSWER"));
  const archived = await read("/api/local/history?trash=1");
  assert.equal(archived.total, 1);
  assert.equal(archived.records[0].id, archivedId);
  assert.ok(
    JSON.stringify(
      await read("/api/local/history/session?id=" + archivedId),
    ).includes("SYNTHETIC_ARCHIVED_ANSWER"),
  );
  assert.equal(
    (await read("/api/local/history?q=SYNTHETIC_FOREIGN_ANSWER")).total,
    0,
  );
  const foreign = await api.cloudRequest(
    request("/api/local/history/session?id=" + foreignId, { method: "GET" }),
    env,
  );
  assert.equal(foreign.status, 404);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM cloud_sessions").get().n, 3);

  // Actual current account router still owns v2 reads and writes. Old account
  // denials stay denials; no role or ownership compatibility is broadened.
  const native = await runtimeFixture(t, { api });
  const me = await native.call(ALICE, "/me");
  assert.equal(me.status, 200);
  assert.equal((await me.json()).accountId, ALICE);
  const created = await native.call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: "Synthetic current course",
      code: "CUR",
      academicYear: "2026-2027",
      term: "semester_1",
    },
  });
  assert.equal(created.status, 200, await created.clone().text());
  assert.equal((await created.json()).course.name, "Synthetic current course");
  for (const route of routes) {
    assert.equal(
      (await native.call(ALICE, route, { method: "POST", input: {} })).status,
      403,
      "native account legacy denial " + route,
    );
  }
  console.log(
    "PASS retired legacy writes, anonymous/preview/origin boundaries, unchanged stored history and archives, foreign isolation, native v2 course creation",
  );
});
