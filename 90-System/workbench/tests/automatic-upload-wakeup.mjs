// Real local Durable Object alarm; synthetic runtime ports, no model or egress.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import { DatabaseSync } from "node:sqlite";
import {
  runtimeFixture,
  sqliteDriver,
  ALICE,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { textPdf } from "./fixtures/stage2-dataset.mjs";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
async function bundle(t, native = false) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-upload-wakeup-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const outfile = path.join(temp, "worker.mjs");
  await build({
    stdin: {
      contents: `export {RoutineFire} from "./cloud/routine-fire.ts";
      ${native ? "" : 'export * from "./cloud/intake/automatic-wakeup.ts"; export * from "./cloud/learning/background-wakeup.ts";'}
      import {notifyLearningGradeWakeup} from "./cloud/learning/background-wakeup.ts";
      import {notifyAutomaticUploadWakeup} from "./cloud/intake/automatic-wakeup.ts";
      export default {async fetch(request,env){await notifyAutomaticUploadWakeup(request,new Response("saved"),env.ROUTINE_FIRE);await notifyLearningGradeWakeup(request,new Response("saved"),env.ROUTINE_FIRE);return new Response("saved");}};`,
      resolveDir: app,
      loader: "ts",
    },
    outfile,
    bundle: true,
    platform: native ? "browser" : "node",
    format: "esm",
    plugins: [
      {
        name: "synthetic-alarm-runtime-only",
        setup(b) {
          b.onResolve({ filter: /^\.\/production-range-entry$/ }, () => ({
            path: "range-disabled",
            namespace: "fixture",
          }));
          b.onResolve({ filter: /^\.\/production-backup-execution$/ }, () => ({
            path: "guard-disabled",
            namespace: "fixture",
          }));
          b.onResolve({ filter: /^\.\/production-assembly$/ }, () => ({
            path: "assembly",
            namespace: "fixture",
          }));
          b.onResolve({ filter: /^\.\/stage2-runtime$/ }, () => ({
            path: "runtime",
            namespace: "fixture",
          }));
          b.onResolve({ filter: /^virtual:workbench-version$/ }, () => ({
            path: "version",
            namespace: "fixture",
          }));
          b.onResolve({ filter: /^cloudflare:workers$/ }, () =>
            native
              ? { path: "cloudflare:workers", external: true }
              : { path: "base", namespace: "fixture" },
          );
          b.onLoad(
            { filter: /.*/, namespace: "fixture" },
            ({ path: name }) => ({
              contents:
                name === "range-disabled"
                  ? 'export async function installedProductionBackupExecution(){throw Error("range must remain disabled")};export async function installedProductionRangeInfrastructure(){throw Error("range must remain disabled")}'
                  : name === "guard-disabled"
                    ? 'export async function runBackupGuardedExecution(){throw Error("guard must not run")}'
                    : name === "version"
                      ? 'export const appCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";'
                      : name === "base"
                        ? "export class DurableObject {constructor(ctx,env){this.ctx=ctx;this.env=env;}}"
                        : name === "assembly"
                          ? 'export async function ensureConfiguredProductionRuntime(env){await env.DB.prepare("INSERT INTO events(kind,value) VALUES(?,?)").bind("assembly", "").run();}'
                          : 'export async function reconcileScheduledStage2(env,cron,scope){await env.DB.prepare("INSERT INTO events(kind,value) VALUES(?,?)").bind(scope==="automatic_upload_staged"?"automatic-staged":"automatic",cron).run();return scope==="automatic_upload_staged"?env.syntheticStagedProcessed:env.syntheticProcessed;} export async function reconcileAcceptedLearning(env){await env.DB.prepare("INSERT INTO events(kind,value) VALUES(?,?)").bind("learning", "").run();} export function stage2Runtime(env){return env.syntheticRuntime ?? null}',
            }),
          );
        },
      },
    ],
  });
  return { outfile, api: native ? null : await import(pathToFileURL(outfile)) };
}

test("notification awaits persistence, skips rejected/unrelated requests, and leaves saved receipt intact after failure", async (t) => {
  const { api } = await bundle(t);
  let calls = 0,
    persist;
  const namespace = {
    idFromName(name) {
      assert.equal(name, api.AUTOMATIC_UPLOAD_WAKEUP);
      return name;
    },
    get() {
      return {
        scheduleAutomaticUploads() {
          calls++;
          if (calls > 1) return Promise.resolve();
          return new Promise((resolve) => (persist = resolve));
        },
      };
    },
  };
  let returned = false;
  const request = new Request(
    "https://synthetic.invalid/api/local/v2/intake/upload",
    {
      method: "POST",
    },
  );
  const receipt = new Response("saved");
  const notification = api
    .notifyAutomaticUploadWakeup(request, receipt, namespace)
    .then(() => (returned = true));
  await Promise.resolve();
  assert.equal(returned, false);
  persist();
  await notification;
  assert.equal(returned, true);
  for (const [route, method, status] of [
    ["upload", "POST", 403],
    ["upload", "GET", 200],
    ["confirm", "POST", 200],
    ["status", "GET", 200],
  ])
    await api.notifyAutomaticUploadWakeup(
      new Request(`https://synthetic.invalid/api/local/v2/intake/${route}`, {
        method,
      }),
      new Response(null, { status }),
      namespace,
    );
  assert.equal(calls, 1);
  await api.notifyAutomaticUploadWakeup(
    new Request(
      "https://synthetic.invalid/api/local/v2/intake/queue?limit=20",
      {
        method: "GET",
      },
    ),
    new Response(
      JSON.stringify({ contractVersion: "unnc-stage2-v1", items: [] }),
    ),
    namespace,
  );
  assert.equal(calls, 2);
  const logs = [];
  const oldError = console.error;
  console.error = (value) => logs.push(value);
  t.after(() => (console.error = oldError));
  await api.notifyAutomaticUploadWakeup(request, receipt, {
    idFromName: (name) => name,
    get() {
      throw new Error("synthetic lost RPC reply");
    },
  });
  assert.deepEqual(logs.map(JSON.parse), [
    { step: "intake_dispatch", code: "UNAVAILABLE" },
  ]);
  assert.equal(await receipt.text(), "saved");
});

test("a successful large-file publish wakes the runner, but a rejected one does not", async (t) => {
  const { api } = await bundle(t);
  let wakes = 0;
  const namespace = {
    idFromName: (name) => name,
    get: () => ({
      async scheduleAutomaticUploads() {
        wakes++;
      },
    }),
  };
  const request = new Request(
    "https://synthetic.invalid/api/local/v2/intake/large-publish",
    { method: "POST" },
  );
  await api.notifyAutomaticUploadWakeup(
    request,
    new Response(null, { status: 403 }),
    namespace,
  );
  assert.equal(wakes, 0);
  await api.notifyAutomaticUploadWakeup(
    request,
    new Response(null, { status: 200 }),
    namespace,
  );
  assert.equal(wakes, 1);
});

test("queued question generation wakes the upload runner without consuming its response", async (t) => {
  const { api } = await bundle(t);
  let wakes = 0;
  const namespace = {
    idFromName: (name) => name,
    get: () => ({
      async scheduleAutomaticUploads() {
        wakes++;
      },
    }),
  };
  const url =
    "https://synthetic.invalid/api/local/v2/materials/regenerate-questions";
  const queued = {
    state: "committed",
    modelJob: { state: "queued", intent: "recall_questions" },
  };
  const receipt = Response.json(queued);
  await api.notifyAutomaticUploadWakeup(
    new Request(url, { method: "POST" }),
    receipt,
    namespace,
  );
  assert.equal(wakes, 1);
  assert.deepEqual(await receipt.json(), queued);

  for (const [method, body, headers, status] of [
    ["GET", queued, {}, 200],
    ["POST", queued, {}, 403],
    ["POST", queued, { "X-Workbench-Question-Recovery": "captured-v1" }, 200],
    [
      "POST",
      { ...queued, modelJob: { ...queued.modelJob, state: "unknown" } },
      {},
      200,
    ],
    [
      "POST",
      { ...queued, modelJob: { ...queued.modelJob, state: "complete" } },
      {},
      200,
    ],
    [
      "POST",
      { ...queued, modelJob: { ...queued.modelJob, intent: "other" } },
      {},
      200,
    ],
    ["POST", { ...queued, state: "awaiting_confirmation" }, {}, 200],
  ]) {
    await api.notifyAutomaticUploadWakeup(
      new Request(url, { method, headers }),
      Response.json(body, { status }),
      namespace,
    );
  }
  await api.notifyAutomaticUploadWakeup(
    new Request(url, { method: "POST" }),
    new Response("invalid"),
    namespace,
  );
  assert.equal(wakes, 1);
});

test("dedicated instance coalesces durable alarms and reconstruction invokes only the existing automatic runner", async (t) => {
  const { api } = await bundle(t);
  let alarm = null,
    sets = 0;
  const events = [];
  const env = {
    ROUTINE_FIRE: { idFromName: (name) => name },
    DB: {
      prepare() {
        return {
          bind(...args) {
            return {
              async run() {
                events.push(args);
              },
            };
          },
        };
      },
    },
  };
  const context = (name) => ({
    id: { equals: (other) => name === other },
    storage: {
      async getAlarm() {
        return alarm;
      },
      async setAlarm(value) {
        alarm = value;
        sets++;
      },
      async get() {
        return undefined;
      },
      async put() {},
    },
  });
  const instance = new api.RoutineFire(
    context(api.AUTOMATIC_UPLOAD_WAKEUP),
    env,
  );
  await instance.scheduleAutomaticUploads();
  const first = alarm;
  await instance.scheduleAutomaticUploads();
  assert.equal(alarm, first);
  assert.equal(sets, 1);
  const future = Date.now() + 300000;
  alarm = future;
  const ns = { idFromName: (name) => name, get: () => instance };
  const notify = (route, method) =>
    api.notifyAutomaticUploadWakeup(
      new Request("https://synthetic.invalid/api/local/v2/intake/" + route, {
        method,
      }),
      new Response("ok"),
      ns,
    );
  await notify("queue", "GET");
  assert.equal(alarm, future);
  for (const route of ["enqueue", "large-publish", "upload"]) {
    alarm = future;
    await notify(route, "POST");
    assert.ok(alarm <= Date.now() + 1000);
    const immediate = alarm;
    await notify(route, "POST");
    assert.equal(alarm, immediate);
  }
  assert.equal(sets, 4);
  assert.deepEqual(events, []);
  const restarted = new api.RoutineFire(
    context(api.AUTOMATIC_UPLOAD_WAKEUP),
    env,
  );
  await restarted.alarm();
  assert.deepEqual(events, [
    ["assembly", ""],
    ["automatic", "* * * * *"],
  ]);
  assert.equal(
    (
      await restarted.fetch(
        new Request(
          "https://synthetic.invalid/v1/claude_code/routines/test/fire",
        ),
      )
    ).status,
    404,
  );
  const proxy = new api.RoutineFire(context("anthropic-wnam"), env);
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = () =>
      assert.fail("retired routine proxy made an external call");
    assert.equal(
      (
        await proxy.fetch(
          new Request(
            "https://synthetic.invalid/v1/claude_code/routines/test/fire",
            { method: "POST" },
          ),
        )
      ).status,
      404,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  await assert.rejects(proxy.scheduleAutomaticUploads(), /unavailable/);
  await proxy.alarm();
  assert.equal(events.length, 2);
});

test("an upload alarm runs at most one additional staged pass after the first pass", async (t) => {
  const { api } = await bundle(t);
  const events = [];
  const env = {
    ROUTINE_FIRE: { idFromName: (name) => name },
    syntheticProcessed: ["synthetic"],
    syntheticStagedProcessed: ["next"],
    DB: {
      prepare() {
        return {
          bind(...args) {
            return {
              async run() {
                events.push(args);
              },
              async first() {
                return null;
              },
            };
          },
        };
      },
    },
  };
  const ctx = {
    id: { equals: (name) => name === api.AUTOMATIC_UPLOAD_WAKEUP },
    storage: {
      async getAlarm() {
        return null;
      },
      async setAlarm() {
        assert.fail("no queued batch");
      },
      async get() {
        return undefined;
      },
      async put() {},
    },
  };
  await new api.RoutineFire(ctx, env).alarm();
  assert.deepEqual(events, [
    ["assembly", ""],
    ["automatic", "* * * * *"],
    ["automatic-staged", "* * * * *"],
  ]);
});

test("late large publish persists a wake and is picked up after the active pass", async (t) => {
  const { api } = await bundle(t);
  const events = [];
  let finishFirst,
    markStarted,
    alarm = null;
  const first = new Promise((resolve) => (finishFirst = resolve));
  const started = new Promise((resolve) => (markStarted = resolve));
  const env = {
    ROUTINE_FIRE: { idFromName: (name) => name },
    syntheticProcessed: first,
    syntheticStagedProcessed: ["later"],
    DB: {
      prepare() {
        return {
          bind(...args) {
            return {
              async run() {
                events.push(args);
                if (args[0] === "automatic") markStarted();
              },
              async first() {
                return null;
              },
            };
          },
        };
      },
    },
  };
  const ctx = {
    id: { equals: (name) => name === api.AUTOMATIC_UPLOAD_WAKEUP },
    storage: {
      async getAlarm() {
        return alarm;
      },
      async setAlarm(value) {
        alarm = value;
      },
      async get() {
        return undefined;
      },
      async put() {},
    },
  };
  const instance = new api.RoutineFire(ctx, env);
  const active = instance.alarm();
  await started;
  await api.notifyAutomaticUploadWakeup(
    new Request("https://synthetic.invalid/api/local/v2/intake/large-publish", {
      method: "POST",
    }),
    new Response(null, { status: 200 }),
    { idFromName: (name) => name, get: () => instance },
  );
  assert.ok(alarm, "the wake remains persisted while the first pass runs");
  finishFirst(["first"]);
  await active;
  assert.ok(events.some(([kind]) => kind === "automatic-staged"));
});

test("a queued text batch receives a durable continuation wake", async (t) => {
  const { api } = await bundle(t);
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(
    "CREATE TABLE events(kind TEXT,value TEXT); CREATE TABLE material_intakes(intake_id TEXT,state TEXT,payload TEXT,retention_until TEXT)",
  );
  sql.prepare("INSERT INTO material_intakes VALUES(?,?,?,?)").run(
    "synthetic-text",
    "awaiting_confirmation",
    JSON.stringify({
      textBatches: { batches: [{ state: "complete" }, { state: "pending" }] },
      status: { modelJob: { state: "queued" } },
      autoProcess: { state: "queued", revokedAt: null },
    }),
    "2999-01-01T00:00:00.000Z",
  );
  let alarm = null;
  const memory = new Map();
  const env = {
    DB: sqliteDriver(sql),
    ROUTINE_FIRE: { idFromName: (name) => name },
    syntheticProcessed: ["synthetic-text"],
    syntheticStagedProcessed: [],
  };
  const ctx = {
    id: { equals: (name) => name === api.AUTOMATIC_UPLOAD_WAKEUP },
    storage: {
      async getAlarm() {
        return alarm;
      },
      async setAlarm(value) {
        alarm = value;
      },
      async get(key) {
        return memory.get(key);
      },
      async put(key, value) {
        memory.set(key, value);
      },
    },
  };
  await new api.RoutineFire(ctx, env).alarm();
  assert.ok(alarm, "queued text receives another wake without a new upload");
});

async function postUpload(f, waitUntil) {
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "synthetic.pdf");
  form.set("file", new Blob([textPdf()]), "synthetic.pdf");
  return f.instance.request(
    await f.request(ALICE, "/intake/upload", { method: "POST", form }),
    waitUntil,
  );
}

function uploadScheduler(api, storage, extraEnv = {}) {
  return new api.RoutineFire(
    {
      id: { equals: (name) => name === api.AUTOMATIC_UPLOAD_WAKEUP },
      storage,
    },
    { ROUTINE_FIRE: { idFromName: (name) => name }, ...extraEnv },
  );
}

test(
  "hung upload scheduler does not withhold a durable intakeId from the HTTP receipt",
  { timeout: 15_000 },
  async (t) => {
    let hang;
    t.after(() => clearTimeout(hang));
    const pending = [];
    const f = await runtimeFixture(t, {
      runtimeOptions: { requestDrivenIntake: true },
      beforeRuntime({ env }) {
        env.ROUTINE_FIRE = {
          idFromName: (name) => name,
          get() {
            return {
              scheduleAutomaticUploads() {
                return new Promise((resolve) => {
                  hang = setTimeout(resolve, 6_000);
                });
              },
            };
          },
        };
      },
    });
    const started = Date.now();
    const response = await postUpload(f, (work) => pending.push(work));
    const elapsed = Date.now() - started;
    assert.equal(response.status, 200, await response.clone().text());
    const saved = await response.json();
    assert.equal(typeof saved.intakeId, "string");
    assert.equal(saved.state, "staged");
    assert.equal(pending.length, 1);
    assert.ok(elapsed < 8_000, "upload waited " + elapsed + "ms for scheduler");
    await Promise.all(pending);
    assert.ok(Date.now() - started >= 6_000);
  },
);

test("empty upload alarm is persisted by waitUntil after the bounded receipt", async (t) => {
  const { api } = await bundle(t);
  let alarm = null;
  const fire = uploadScheduler(api, {
    async getAlarm() {
      return alarm;
    },
    async setAlarm(at) {
      alarm = at;
    },
    async get() {
      return undefined;
    },
    async put() {},
  });
  const pending = [];
  const f = await runtimeFixture(t, {
    runtimeOptions: { requestDrivenIntake: true },
    beforeRuntime({ env }) {
      env.ROUTINE_FIRE = {
        idFromName: (name) => name,
        get() {
          return fire;
        },
      };
    },
  });
  const response = await postUpload(f, (work) => pending.push(work));
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(pending.length, 1);
  await Promise.all(pending);
  assert.equal(typeof alarm, "number");
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_intakes").first()).n,
    1,
  );
  assert.equal(typeof saved.intakeId, "string");
});

test("a delayed upload alarm is advanced by a later receipt", async (t) => {
  const { api } = await bundle(t);
  const occupied = Date.now() + 10_000;
  let alarm = occupied;
  let set = 0;
  const fire = uploadScheduler(api, {
    async getAlarm() {
      return alarm;
    },
    async setAlarm(value) {
      alarm = value;
      set++;
    },
    async get() {
      return undefined;
    },
    async put() {},
  });
  const pending = [];
  const f = await runtimeFixture(t, {
    runtimeOptions: { requestDrivenIntake: true },
    beforeRuntime({ env }) {
      env.ROUTINE_FIRE = {
        idFromName: (name) => name,
        get() {
          return fire;
        },
      };
    },
  });
  const response = await postUpload(f, (work) => pending.push(work));
  assert.equal(response.status, 200);
  await Promise.all(pending);
  assert.equal(set, 1);
  assert.ok(alarm < occupied);
});

test("scheduler throw after a durable save does not fake failure or mint a second intake", async (t) => {
  const pending = [];
  const logs = [];
  const oldError = console.error;
  console.error = (value) => logs.push(value);
  t.after(() => (console.error = oldError));
  const f = await runtimeFixture(t, {
    runtimeOptions: { requestDrivenIntake: true },
    beforeRuntime({ env }) {
      env.ROUTINE_FIRE = {
        idFromName: (name) => name,
        get() {
          throw new Error("synthetic occupied RPC");
        },
      };
    },
  });
  const response = await postUpload(f, (work) => pending.push(work));
  assert.equal(response.status, 200);
  const saved = await response.json();
  await Promise.all(pending);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_intakes").first()).n,
    1,
  );
  assert.match(saved.intakeId, /^[0-9a-f-]{36}$/i);
  assert.equal(
    logs.some((row) => JSON.parse(row).step === "intake_dispatch"),
    true,
  );
  const rejected = await f.instance.request(
    new Request("http://127.0.0.1/api/local/v2/intake/upload", {
      method: "POST",
    }),
    (work) => pending.push(work),
  );
  assert.ok(rejected.status >= 400);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_intakes").first()).n,
    1,
  );
});

test(
  "client cancel after the bounded receipt still persists the upload alarm",
  { timeout: 15_000 },
  async (t) => {
    const { api } = await bundle(t);
    let alarm = null;
    const fire = uploadScheduler(api, {
      async getAlarm() {
        return alarm;
      },
      async setAlarm(at) {
        alarm = at;
      },
      async get() {
        return undefined;
      },
      async put() {},
    });
    let hang;
    t.after(() => clearTimeout(hang));
    const pending = [];
    const f = await runtimeFixture(t, {
      runtimeOptions: { requestDrivenIntake: true },
      beforeRuntime({ env }) {
        env.ROUTINE_FIRE = {
          idFromName: (name) => name,
          get() {
            return {
              async scheduleAutomaticUploads() {
                await new Promise((resolve) => {
                  hang = setTimeout(resolve, 6_000);
                });
                return fire.scheduleAutomaticUploads();
              },
            };
          },
        };
      },
    });
    const started = Date.now();
    const response = await postUpload(f, (work) => pending.push(work));
    assert.equal(response.status, 200);
    const saved = await response.json();
    assert.ok(Date.now() - started < 8_000);
    assert.equal(alarm, null);
    await Promise.all(pending);
    assert.equal(typeof alarm, "number");
    assert.equal(typeof saved.intakeId, "string");
  },
);

test("actual authenticated upload notifies only after durable save; rejected upload and status GET never wake work", async (t) => {
  let wakes = 0;
  const f = await runtimeFixture(t, {
    runtimeOptions: { requestDrivenIntake: true },
    beforeRuntime({ env, DB }) {
      env.ROUTINE_FIRE = {
        idFromName: (name) => name,
        get() {
          return {
            async scheduleAutomaticUploads() {
              assert.equal(
                (
                  await DB.prepare(
                    "SELECT count(*) n FROM material_intakes",
                  ).first()
                ).n,
                1,
              );
              wakes++;
            },
          };
        },
      };
    },
  });
  const rejected = await f.instance.request(
    new Request("http://127.0.0.1/api/local/v2/intake/upload", {
      method: "POST",
    }),
  );
  assert.ok(rejected.status >= 400);
  assert.equal(wakes, 0);
  const saved = await f.stage(ALICE);
  assert.equal(wakes, 1);
  assert.equal(
    (await f.call(ALICE, "/intake/status?intakeId=" + saved.intakeId)).status,
    200,
  );
  assert.equal(wakes, 1);
  assert.equal((await f.call(ALICE, "/intake/queue?limit=20")).status, 200);
  assert.equal(wakes, 2);
  let persist;
  f.env.ROUTINE_FIRE.get = () => ({
    scheduleAutomaticUploads() {
      wakes++;
      return new Promise((resolve) => (persist = resolve));
    },
  });
  const pending = [];
  const deferred = await f.instance.request(
    await f.request(ALICE, "/intake/queue?limit=20"),
    (work) => pending.push(work),
  );
  assert.equal(deferred.status, 200);
  assert.equal(pending.length, 1);
  persist();
  await Promise.all(pending);
  assert.equal(wakes, 3);
});

test("native workerd alarm continues after successful upload notification returns, with outbound traffic disabled", async (t) => {
  const { outfile } = await bundle(t, true);
  const mf = new Miniflare({
    modules: true,
    modulesRoot: path.dirname(outfile),
    scriptPath: outfile,
    compatibilityDate: "2026-05-15",
    durableObjects: {
      ROUTINE_FIRE: { className: "RoutineFire", useSQLite: true },
    },
    d1Databases: ["DB"],
    log: new NoOpLog(),
    outboundService() {
      throw new Error("NETWORK_DISABLED");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db.exec("CREATE TABLE events(kind TEXT,value TEXT)");
  const response = await mf.dispatchFetch(
    "https://synthetic.invalid/api/local/v2/intake/upload",
    { method: "POST" },
  );
  assert.equal(await response.text(), "saved");
  let events;
  const deadline = Date.now() + 5000;
  do {
    events = (
      await db.prepare("SELECT kind,value FROM events ORDER BY rowid").all()
    ).results;
    if (events.length === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  assert.deepEqual(events, [
    { kind: "assembly", value: "" },
    { kind: "automatic", value: "* * * * *" },
  ]);
});

test("native workerd learning alarm persists after accepted grade returns and invokes only the dedicated learning runner", async (t) => {
  const { outfile } = await bundle(t, true);
  const mf = new Miniflare({
    modules: true,
    modulesRoot: path.dirname(outfile),
    scriptPath: outfile,
    compatibilityDate: "2026-05-15",
    durableObjects: {
      ROUTINE_FIRE: { className: "RoutineFire", useSQLite: true },
    },
    d1Databases: ["DB"],
    log: new NoOpLog(),
    outboundService() {
      throw Error("NETWORK_DISABLED");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db.exec("CREATE TABLE events(kind TEXT,value TEXT)");
  const response = await mf.dispatchFetch(
    "https://synthetic.invalid/api/local/v2/learning/grade",
    { method: "POST", headers: { "X-Learning-Execution": "background" } },
  );
  assert.equal(await response.text(), "saved");
  const deadline = Date.now() + 5000;
  let events;
  do {
    events = (
      await db.prepare("SELECT kind,value FROM events ORDER BY rowid").all()
    ).results;
    if (events.length === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  assert.deepEqual(events, [
    { kind: "assembly", value: "" },
    { kind: "learning", value: "" },
  ]);
});

test("visual staging wakes the runner and a completed slice schedules the remaining queued visual work", async (t) => {
  const { api } = await bundle(t);
  let wakes = 0,
    alarm = null;
  const namespace = {
    idFromName: (name) => name,
    get: () => ({
      async scheduleAutomaticUploads() {
        wakes++;
      },
    }),
  };
  await api.notifyAutomaticUploadWakeup(
    new Request("https://synthetic.invalid/api/local/v2/intake/visual-batch", {
      method: "POST",
    }),
    new Response("ok"),
    namespace,
  );
  await api.notifyAutomaticUploadWakeup(
    new Request(
      "https://synthetic.invalid/api/local/v2/intake/visual-reclassify",
      { method: "POST" },
    ),
    new Response("ok"),
    namespace,
  );
  assert.equal(wakes, 2);
  const env = {
    ROUTINE_FIRE: namespace,
    syntheticProcessed: ["synthetic-intake"],
    DB: {
      prepare(sql) {
        return {
          bind() {
            return {
              async run() {},
              async first() {
                return sql.includes("$.visualBatches")
                  ? {
                      intakeId: "synthetic-intake",
                      jobState: "queued",
                      unknownOperation: null,
                    }
                  : null;
              },
            };
          },
        };
      },
    },
  };
  const ctx = {
    id: { equals: (other) => other === api.AUTOMATIC_UPLOAD_WAKEUP },
    storage: {
      async getAlarm() {
        return alarm;
      },
      async setAlarm(value) {
        alarm = value;
      },
      async get() {
        return undefined;
      },
      async put() {},
    },
  };
  await new api.RoutineFire(ctx, env).alarm();
  assert.ok(alarm > Date.now());
});

test("completed visual batches wake promptly while stalled or unknown work retains backoff", async (t) => {
  const { api } = await bundle(t);
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const namespace = { idFromName: (name) => name };
  let pending = {
    intakeId: "synthetic-intake",
    jobState: "queued",
    completedBatches: 1,
    unknownOperation: null,
  };
  const env = {
    ROUTINE_FIRE: namespace,
    syntheticProcessed: ["synthetic-intake"],
    DB: {
      prepare(sql) {
        return {
          bind() {
            return {
              async run() {},
              async first() {
                return sql.includes("$.visualBatches") ? pending : null;
              },
            };
          },
        };
      },
    },
  };
  const values = new Map(),
    alarms = [];
  const ctx = {
    id: { equals: (other) => other === api.AUTOMATIC_UPLOAD_WAKEUP },
    storage: {
      async getAlarm() {
        return null;
      },
      async setAlarm(value) {
        alarms.push(value);
      },
      async get(key) {
        return values.get(key);
      },
      async put(key, value) {
        values.set(key, value);
      },
    },
  };
  const instance = new api.RoutineFire(ctx, env);
  await instance.alarm();
  await instance.alarm();
  pending = { ...pending, completedBatches: 2 };
  await instance.alarm();
  pending = { ...pending, intakeId: "second-intake", completedBatches: 1 };
  env.syntheticProcessed = ["second-intake"];
  await instance.alarm();
  pending = { ...pending, intakeId: "synthetic-intake", completedBatches: 2 };
  env.syntheticProcessed = ["synthetic-intake"];
  await instance.alarm();
  now += 5000;
  pending = { ...pending, intakeId: "second-intake", completedBatches: 1 };
  env.syntheticProcessed = ["second-intake"];
  await instance.alarm();
  pending = { ...pending, intakeId: "synthetic-intake", completedBatches: 2 };
  env.syntheticProcessed = ["synthetic-intake"];
  await instance.alarm();
  pending = {
    ...pending,
    jobState: "unknown",
    unknownOperation: "synthetic-child",
  };
  await instance.alarm();
  await instance.alarm();
  assert.deepEqual(
    alarms,
    [100001, 105000, 100001, 105000, 105000, 105001, 110000, 110000],
  );
  assert.equal(
    [...values.keys()].filter((key) => key.startsWith("visual-progress"))
      .length,
    1,
  );
});

test("failed progress marker persistence falls back to delayed continuation", async (t) => {
  const { api } = await bundle(t);
  t.mock.method(Date, "now", () => 100000);
  const namespace = { idFromName: (name) => name };
  const env = {
    ROUTINE_FIRE: namespace,
    syntheticProcessed: ["synthetic-intake"],
    DB: {
      prepare(sql) {
        return {
          bind() {
            return {
              async run() {},
              async first() {
                return sql.includes("$.visualBatches")
                  ? {
                      intakeId: "synthetic-intake",
                      jobState: "queued",
                      completedBatches: 1,
                      unknownOperation: null,
                    }
                  : null;
              },
            };
          },
        };
      },
    },
  };
  let alarm;
  const ctx = {
    id: { equals: (other) => other === api.AUTOMATIC_UPLOAD_WAKEUP },
    storage: {
      async getAlarm() {
        return null;
      },
      async setAlarm(value) {
        alarm = value;
      },
      async get() {
        return undefined;
      },
      async put() {
        throw Error("synthetic storage failure");
      },
    },
  };
  await new api.RoutineFire(ctx, env).alarm();
  assert.equal(alarm, 105000);
});

test("unknown visual capture schedules only one recovery wake per child", async (t) => {
  const { api } = await bundle(t);
  let alarm = null;
  const values = new Map();
  const namespace = { idFromName: (name) => name };
  const env = {
    ROUTINE_FIRE: namespace,
    syntheticProcessed: ["synthetic-intake"],
    DB: {
      prepare(sql) {
        return {
          bind() {
            return {
              async run() {},
              async first() {
                return sql.includes("$.visualBatches")
                  ? {
                      intakeId: "synthetic-intake",
                      jobState: "unknown",
                      unknownOperation: "child-op",
                    }
                  : null;
              },
            };
          },
        };
      },
    },
  };
  const ctx = {
    id: { equals: (other) => other === api.AUTOMATIC_UPLOAD_WAKEUP },
    storage: {
      async getAlarm() {
        return alarm;
      },
      async setAlarm(value) {
        alarm = value;
      },
      async get(key) {
        return values.get(key);
      },
      async put(key, value) {
        values.set(key, value);
      },
    },
  };
  const instance = new api.RoutineFire(ctx, env);
  await instance.alarm();
  assert.ok(alarm > Date.now());
  alarm = null;
  await instance.alarm();
  assert.equal(alarm, null);
});

test("a per-intake queued parse that cannot start does not spin a 1ms alarm", async (t) => {
  const { api } = await bundle(t);
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(
    "CREATE TABLE events(kind TEXT,value TEXT); CREATE TABLE material_intakes(intake_id TEXT,owner_id TEXT,state TEXT,payload TEXT,retention_until TEXT)",
  );
  const ownerId = "11111111-1111-4111-8111-111111111111";
  const intakeId = "22222222-2222-4222-8222-222222222222";
  sql.prepare("INSERT INTO material_intakes VALUES(?,?,?,?,?)").run(
    intakeId,
    ownerId,
    "staged",
    JSON.stringify({
      autoProcess: { state: "queued", revokedAt: null, stage: "parse" },
    }),
    "2999-01-01T00:00:00.000Z",
  );
  t.mock.method(Date, "now", () => 100000);
  let alarm = null;
  const data = new Map();
  const env = {
    DB: sqliteDriver(sql),
    ROUTINE_FIRE: { idFromName: (name) => name },
  };
  const ctx = {
    id: {
      equals: (name) =>
        name === `${api.AUTOMATIC_UPLOAD_TASK_PREFIX}${intakeId}`,
    },
    storage: {
      async getAlarm() {
        return alarm;
      },
      async setAlarm(value) {
        alarm = value;
      },
      async get(key) {
        return key === "task" ? { ownerId, intakeId } : data.get(key);
      },
      async put(key, value) {
        data.set(key, value);
      },
    },
  };
  await new api.RoutineFire(ctx, env).alarm();
  assert.equal(alarm, 105000);

  for (const delay of [10000, 20000, 30000, 60000, 60000]) {
    alarm = null;
    await new api.RoutineFire(ctx, env).alarm();
    assert.equal(alarm, 100000 + delay);
  }
  env.syntheticRuntime = { automaticCandidate: async () => [intakeId] };
  alarm = null;
  await new api.RoutineFire(ctx, env).alarm();
  assert.equal(alarm, 100001);
  delete env.syntheticRuntime;
  alarm = null;
  await new api.RoutineFire(ctx, env).alarm();
  assert.equal(alarm, 105000);

  // A partial checkpoint on a terminal failure is not permission to retry.
  for (const state of ["failed", "queued"]) {
    alarm = null;
    sql.prepare("UPDATE material_intakes SET state='failed',payload=?").run(
      JSON.stringify({
        autoProcess: { state, revokedAt: null },
        pages: [],
        textParse: { totalPages: 10 },
      }),
    );
    await new api.RoutineFire(ctx, env).alarm();
    assert.equal(alarm, null);
  }
});

test("scheduleAutomaticUploadTask avoids redundant task writes and self-heals stale alarms", async (t) => {
  const { api } = await bundle(t);
  const ownerId = "11111111-1111-4111-8111-111111111111";
  const intakeId = "22222222-2222-4222-8222-222222222222";
  let now = 200_000;
  t.mock.method(Date, "now", () => now);
  const stored = new Map();
  let puts = 0;
  let alarm = null;
  const ctx = {
    id: {
      equals: (name) =>
        name === `${api.AUTOMATIC_UPLOAD_TASK_PREFIX}${intakeId}`,
    },
    storage: {
      async get(key) {
        return stored.get(key);
      },
      async put(key, value) {
        puts++;
        stored.set(key, value);
      },
      async getAlarm() {
        return alarm;
      },
      async setAlarm(value) {
        alarm = value;
      },
    },
  };
  const instance = new api.RoutineFire(ctx, {
    ROUTINE_FIRE: { idFromName: (name) => name },
  });
  await instance.scheduleAutomaticUploadTask(ownerId, intakeId);
  assert.equal(puts, 1);
  assert.equal(alarm, 200_001);
  // Repeating with identical task and fresh alarm performs no extra write.
  await instance.scheduleAutomaticUploadTask(ownerId, intakeId);
  assert.equal(puts, 1);
  assert.equal(alarm, 200_001);
  // A stale alarm older than 60s is re-armed instead of staying stuck.
  now = 300_000;
  await instance.scheduleAutomaticUploadTask(ownerId, intakeId);
  assert.equal(puts, 1);
  assert.equal(alarm, 300_001);
});

test("per-intake alarm does not re-arm on unrecoverable unknown recall_questions", async (t) => {
  const { api } = await bundle(t);
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(
    "CREATE TABLE events(kind TEXT,value TEXT); CREATE TABLE material_intakes(intake_id TEXT,owner_id TEXT,state TEXT,payload TEXT,retention_until TEXT)",
  );
  const ownerId = "11111111-1111-4111-8111-111111111111";
  const intakeId = "22222222-2222-4222-8222-222222222222";
  sql.prepare("INSERT INTO material_intakes VALUES(?,?,?,?,?)").run(
    intakeId,
    ownerId,
    "committed",
    JSON.stringify({
      autoProcess: { state: "needs_review", revokedAt: null },
      status: {
        modelJob: { state: "unknown", intent: "recall_questions" },
      },
    }),
    "2999-01-01T00:00:00.000Z",
  );
  let alarm = null;
  const ctx = {
    id: {
      equals: (name) =>
        name === `${api.AUTOMATIC_UPLOAD_TASK_PREFIX}${intakeId}`,
    },
    storage: {
      async getAlarm() {
        return alarm;
      },
      async setAlarm(value) {
        alarm = value;
      },
      async get(key) {
        return key === "task" ? { ownerId, intakeId } : undefined;
      },
      async put() {},
    },
  };
  await new api.RoutineFire(ctx, {
    DB: sqliteDriver(sql),
    ROUTINE_FIRE: { idFromName: (name) => name },
  }).alarm();
  assert.equal(alarm, null);
});

test("a broken task wake cannot block the next owner or lose the retry alarm", async (t) => {
  const { api } = await bundle(t);
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(
    "CREATE TABLE events(kind TEXT,value TEXT); CREATE TABLE material_intakes(intake_id TEXT,owner_id TEXT)",
  );
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const owners = [crypto.randomUUID(), crypto.randomUUID()];
  ids.forEach((id, i) =>
    sql.prepare("INSERT INTO material_intakes VALUES(?,?)").run(id, owners[i]),
  );
  let alarm = null;
  const scheduled = [];
  const persisted = new Map();
  let unavailable = true;
  const ctx = {
    id: { equals: (name) => name === api.AUTOMATIC_UPLOAD_WAKEUP },
    storage: {
      get: async (key) => persisted.get(key),
      put: async (key, value) => {
        persisted.set(key, value);
      },
      delete: async (key) => persisted.delete(key),
      getAlarm: async () => alarm,
      setAlarm: async (value) => {
        alarm = value;
      },
    },
  };
  const env = {
    DB: sqliteDriver(sql),
    syntheticRuntime: { automatic: async () => ids },
    ROUTINE_FIRE: {
      idFromName: (name) => name,
      get: () => ({
        async scheduleAutomaticUploadTask(owner, id) {
          if (unavailable && id === ids[0])
            throw Error("SYNTHETIC_WAKE_FAILURE");
          scheduled.push([owner, id]);
        },
      }),
    },
  };
  const instance = new api.RoutineFire(ctx, env);
  await instance.alarm();
  assert.deepEqual(scheduled, [[owners[1], ids[1]]]);
  assert.ok(alarm > Date.now());
  ids.pop();
  // Consume each alarm and preserve the scheduler state between invocations.
  // No new uploads, queue refreshes or cron ticks may be needed for recovery.
  for (let attempt = 0; attempt < 15; attempt++) {
    alarm = null;
    const before = Date.now();
    await instance.alarm();
    assert.ok(alarm >= before + (attempt >= 4 ? 300000 : 5000));
    assert.ok(alarm <= Date.now() + 300000);
  }
  unavailable = false;
  alarm = null;
  await instance.alarm();
  assert.deepEqual(scheduled.at(-1), [owners[0], ids[0]]);
  // The per-file wake now owns the work. Unchanged successful sweeps still stop.
  assert.equal(alarm, null);
  ids.pop();
  await instance.alarm();
  assert.equal(persisted.size, 0);
});
