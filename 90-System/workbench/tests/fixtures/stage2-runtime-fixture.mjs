import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";
import { personalMaterialsSchemaPlan } from "../../scripts/personal-materials-schema-plan.mjs";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Miniflare, NoOpLog } from "miniflare";
import {
  stage2SchemaPlan,
  inspectStage2DraftCatalog,
} from "../../scripts/stage2-schema-plan.mjs";
import {
  COURSE,
  COURSE_ID,
  syntheticProvider,
  textPdf,
} from "./stage2-dataset.mjs";
import { stage2Api } from "./stage2-api.mjs";

export const ALICE = "11111111-1111-4111-8111-111111111111";
export const BOB = "22222222-2222-4222-8222-222222222222";
export const OWNER = "33333333-3333-4333-8333-333333333333";
export function sqliteDriver(sql) {
  const prepare = (query, values = []) => ({
    query,
    values,
    bind(...args) {
      return prepare(query, args);
    },
    async first(column) {
      const row = sql.prepare(query).get(...values) ?? null;
      return row && column ? row[column] : row;
    },
    async all() {
      return { success: true, results: sql.prepare(query).all(...values) };
    },
    async run() {
      return {
        success: true,
        meta: { changes: Number(sql.prepare(query).run(...values).changes) },
      };
    },
    async raw(options) {
      const statement = sql.prepare(query);
      const rows = statement.all(...values);
      const columns = statement.columns().map((column) => column.name);
      const valuesOnly = rows.map((row) => columns.map((name) => row[name]));
      return options?.columnNames ? [columns, ...valuesOnly] : valuesOnly;
    },
  });
  return {
    prepare,
    async batch(statements) {
      sql.exec("BEGIN IMMEDIATE");
      try {
        const result = statements.map(({ query, values }) => {
          // D1 returns rows for DML RETURNING as well as SELECT. Execute each
          // statement once so maintenance-wrapped all/first preserve that API.
          const results = sql.prepare(query).all(...values);
          return {
            success: true,
            results,
            meta: {
              changes: Number(sql.prepare("SELECT changes() n").get().n),
            },
          };
        });
        sql.exec("COMMIT");
        return result;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(query) {
      const start = performance.now();
      sql.exec(query);
      return { count: 1, duration: performance.now() - start };
    },
  };
}
export async function runtimeFixture(
  t,
  {
    runtime = "SQLite",
    origin = "http://127.0.0.1",
    api,
    provider = syntheticProvider,
    parser,
    parseTimeoutMs,
    materialAdapters,
    beforeTaskPrepare,
    enabled = true,
    ownerPreview = false,
    beforeRuntime,
    extendModules,
    namePolicy,
    runtimeOptions,
    r2Buckets = [],
    personalSchema = true,
  } = {},
) {
  api ??= await stage2Api(t);
  const app = path.resolve(import.meta.dirname, "../..");
  let DB;
  const r2 = {};
  if (runtime === "SQLite") {
    const sql = new DatabaseSync(":memory:");
    sql.exec("PRAGMA foreign_keys=ON");
    t.after(() => sql.close());
    DB = sqliteDriver(sql);
  } else {
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('isolated D1')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: "stage2-preview-synthetic" },
      d1Persist: false,
      r2Buckets,
      r2Persist: false,
      outboundService: () => {
        throw new Error("External calls forbidden");
      },
    });
    t.after(() => mf.dispose());
    DB = await mf.getD1Database("DB");
    for (const name of r2Buckets) r2[name] = await mf.getR2Bucket(name);
  }
  // Keep real D1 statements/batches; the mutable forwarding wrapper permits
  // deterministic response-loss injection instead of patching Miniflare proxy.
  DB = {
    prepare: DB.prepare.bind(DB),
    batch: DB.batch.bind(DB),
    exec: DB.exec.bind(DB),
  };
  const run = (sql, ...values) =>
    DB.prepare(sql)
      .bind(...values)
      .run();
  const files = [
    "schema.sql",
    "migrations/0002-isolated-account-preview.sql",
    "migrations/0003-owner-task-content.sql",
    "migrations/0004-student-email.sql",
    "migrations/0005-password-reset.sql",
  ];
  const sources = [
    ...files.map((name) =>
      fs.readFileSync(path.join(app, "cloud", name), "utf8"),
    ),
    ...stage2SchemaPlan().map((step) => step.sql),
  ];
  for (const source of sources)
    for (const statement of source
      .replace(/--[^\n]*/g, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await run(statement);
  inspectStage2DraftCatalog(
    (await DB.prepare("SELECT name,type,sql FROM sqlite_master").all()).results,
    { requireAll: true },
  );
  if (personalSchema)
    await DB.batch(
      personalMaterialsSchemaPlan().statements.map((sql) => DB.prepare(sql)),
    );
  for (const sql of stage3SchemaPlan(
    "0010-owner-material-lifecycle.sql",
  ).statements.filter((sql) =>
    /^CREATE (?:TABLE|INDEX) IF NOT EXISTS material_(?:lifecycle|receipts_version_scope)/.test(
      sql,
    ),
  ))
    await run(sql);
  const tokens = new Map();
  for (const [id, username, display, digit] of [
    [ALICE, "alice_demo", "Alice_Demo", "1"],
    [BOB, "bob_demo", "Bob_Demo", "2"],
    ...(ownerPreview ? [[OWNER, "owner_demo", "Owner_Demo", "3"]] : []),
  ]) {
    const token = "v2." + digit.repeat(64);
    tokens.set(id, token);
    await run(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,'SYNTHETIC_ONLY','user',?,?)",
      id,
      username,
      Date.now(),
      username + "@example.invalid",
    );
    await run("INSERT INTO account_profiles VALUES(?,?)", id, display);
    await run(
      "INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)",
      await api.tokenHash(token),
      id,
      Date.now(),
      Date.now(),
      Date.now() + 3600000,
    );
  }
  if (ownerPreview)
    await run(
      "INSERT INTO platform_owner VALUES(1,?,'synthetic-owner-1')",
      OWNER,
    );
  await run(
    "INSERT INTO course_catalog VALUES(?,?)",
    COURSE_ID,
    JSON.stringify(COURSE),
  );
  await run(
    "INSERT INTO workbench_snapshot VALUES('personal',?)",
    JSON.stringify({ marker: "SYNTHETIC_LEGACY_UNCHANGED" }),
  );
  const objects = new Map();
  const storage = {
    async put(key, bytes) {
      objects.set(key, Uint8Array.from(bytes));
    },
    async get(key) {
      return objects.has(key) ? Uint8Array.from(objects.get(key)) : null;
    },
    async remove(key) {
      objects.delete(key);
    },
  };
  const jobs = [];
  const env = {
    DB,
    ASSETS: {
      fetch: () => {
        throw new Error("Static fallback forbidden in API fixture");
      },
    },
    ACCOUNTS_ENABLED: "true",
    ACCOUNT_PREVIEW: "isolated-local",
    ACCOUNT_PREVIEW_HTTP_ORIGIN: origin,
    STAGE2_ACCESS_ENABLED: enabled ? "true" : "false",
  };
  let instance;
  await beforeRuntime?.({ env, DB, run, api });
  if (enabled)
    instance = api.createStage2Runtime(env, {
      namePolicy,
      ...runtimeOptions,
      createModules: (ports) => {
        const modulePorts = beforeTaskPrepare
          ? {
              ...ports,
              tasks: {
                ...ports.tasks,
                async prepare(...args) {
                  await beforeTaskPrepare();
                  return ports.tasks.prepare(...args);
                },
              },
            }
          : ports;
        const moduleOptions = {
          storage,
          parser: parser ?? api.createIntakeDocumentParser(),
          provider,
          parseTimeoutMs,
          materialAdapters,
          dispatcher: {
            async enqueue(job) {
              jobs.push({ kind: "parse", ...job });
            },
          },
          async enqueueWork(job) {
            jobs.push(job);
          },
        };
        return extendModules
          ? extendModules(modulePorts, moduleOptions, { env, DB, api })
          : api.createStage2Modules(DB, modulePorts, moduleOptions);
      },
    });
  async function request(
    actor,
    route,
    { method = "GET", input, form, headers = {} } = {},
  ) {
    const token = tokens.get(actor);
    const url =
      route.startsWith("/auth") || route.startsWith("/api")
        ? origin + route
        : origin + "/api/local/v2" + route;
    return new Request(url, {
      method,
      headers: {
        Cookie: "workbench-local=" + token,
        ...(method === "POST"
          ? {
              Origin: origin,
              "X-Workbench-CSRF": await api.tokenHash("csrf:" + token),
              ...(!form ? { "Content-Type": "application/json" } : {}),
            }
          : {}),
        ...headers,
      },
      ...(method === "POST"
        ? { body: form ?? JSON.stringify(input ?? {}) }
        : {}),
    });
  }
  async function call(actor, route, options) {
    return api.cloudRequest(await request(actor, route, options), env);
  }
  async function flush() {
    let count = 0;
    while (jobs.length) {
      if (++count > 100) throw new Error("Unexpected queue loop");
      await instance.process(jobs.shift());
    }
  }
  async function stage(
    actor = ALICE,
    bytes = textPdf(),
    filename = "synthetic.pdf",
  ) {
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", filename);
    form.set("file", new Blob([bytes]), filename);
    const response = await call(actor, "/intake/upload", {
      method: "POST",
      form,
    });
    if (response.status !== 200)
      throw new Error(
        "Upload failed: " + response.status + " " + (await response.text()),
      );
    return response.json();
  }
  async function upload(
    actor = ALICE,
    bytes = textPdf(),
    filename = "synthetic.pdf",
  ) {
    const staged = await stage(actor, bytes, filename);
    await flush();
    const statusResponse = await call(
      actor,
      "/intake/status?intakeId=" + staged.intakeId,
    );
    return statusResponse.json();
  }
  const confirmation = (status) => ({
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: status.intakeId,
    expectedRevision: status.revision,
    draftRevision: status.draft.revision,
    classification: status.draft.value.classification,
    tasks: status.draft.value.tasks,
  });
  return {
    api,
    DB,
    r2,
    run,
    env,
    instance,
    tokens,
    jobs,
    objects,
    storage,
    request,
    call,
    flush,
    upload,
    stage,
    confirmation,
    origin,
  };
}
