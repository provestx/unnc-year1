// Synthetic fixed metadata, files and state only. No Cloudflare or credentials.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  migrationDataSnapshot,
  reviewedMigrationSteps,
} from "../scripts/production-migration-ledger.mjs";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
import {
  inspectPersonalReleasePrerequisites,
  restoreSchemaQuery,
  sourceSchemaQuery,
  sourceJournalQuery,
} from "../scripts/personal-release-preflight.mjs";
import { personalReleaseTargets as target } from "../scripts/personal-release-targets.mjs";
import {
  runPersonalReleaseWorkflow,
  personalWorkflowFailure,
  personalDatabase,
} from "../scripts/personal-release-workflow.mjs";
const sha = "a".repeat(40),
  tree = "b".repeat(40);
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "1",
  RELEASE_SOURCE_SHA: "c".repeat(40),
  RELEASE_SOURCE_TREE: tree,
  UNNC_LEASE_OWNER: "publish-123-1",
};
const sourceFixture = await personalReleaseFixture({ after });
const sourceCatalog = (await sourceFixture.db.prepare(sourceSchemaQuery).all())
  .results;
const sourceJournal = reviewedMigrationSteps().map(({ id, sha256 }) => ({
  migration_id: id,
  sql_hash: sha256,
}));
function observation({
  dirty = false,
  wrongCatalog = false,
  wrongJournal = false,
} = {}) {
  const calls = [];
  const read = async (route, init) => {
    calls.push({ route, init });
    for (const [id, name] of [
      [target.databaseId, target.databaseName],
      [target.restoreDatabaseId, target.restoreDatabaseName],
    ])
      if (route === `/d1/database/${id}`) return { uuid: id, name };
    if (route === `/d1/database/${target.databaseId}/query`) {
      const body = JSON.parse(init.body);
      assert.deepEqual(body.params, []);
      if (body.sql === sourceSchemaQuery)
        return [{ success: true, results: wrongCatalog ? [] : sourceCatalog }];
      assert.equal(body.sql, sourceJournalQuery);
      return [
        {
          success: true,
          results: wrongJournal ? sourceJournal.slice(1) : sourceJournal,
        },
      ];
    }
    if (route === `/d1/database/${target.restoreDatabaseId}/query`) {
      assert.deepEqual(JSON.parse(init.body), {
        sql: restoreSchemaQuery,
        params: [],
      });
      return [
        {
          success: true,
          results: dirty ? [{ name: "restore_fixture", type: "table" }] : [],
        },
      ];
    }
    if (route.endsWith("/settings"))
      return {
        bindings: [
          { type: "d1", name: "DB", id: target.databaseId },
          {
            type: "r2_bucket",
            name: "MATERIAL_ORIGINALS",
            bucket_name: target.originals,
          },
          {
            type: "r2_bucket",
            name: "MATERIAL_CLEAN",
            bucket_name: target.clean,
          },
          { type: "secret_text", name: "SECRET_NAME", text: "SECRET_VALUE" },
        ],
      };
    throw Error("Unexpected synthetic route");
  };
  return { calls, read };
}
function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "personal-workflow-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const directory = path.join(root, "backup"),
    build = path.join(root, "outputs/release-build");
  fs.mkdirSync(directory);
  fs.mkdirSync(build, { recursive: true });
  fs.writeFileSync(
    path.join(build, "workbench-build.tar.gz"),
    "TESTED_ARTIFACT",
  );
  const calls = [],
    original = '{ "enabled": false, "message": "original", "extra": 17 }';
  let payload = original,
    changed = false,
    restoreDirty = false;
  const snapshot = {
    encoding: "synthetic",
    tables: [{ contentHash: "original" }],
  };
  const db = {
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) {
          params = values;
          return statement;
        },
        async all() {
          if (sql.startsWith("SELECT payload"))
            return {
              success: true,
              results: payload === null ? [] : [{ payload }],
            };
          if (sql.startsWith("UPDATE task_sync_state")) {
            payload = params[0];
            return { success: true, results: [] };
          }
          if (sql.startsWith("DELETE FROM task_sync_state")) {
            payload = null;
            return { success: true, results: [] };
          }
          throw Error("Unexpected synthetic SQL");
        },
      };
      return statement;
    },
  };
  const restored = {
    prepare(sql) {
      const statement = {
        sql,
        params: [],
        bind(...params) {
          statement.params = params;
          return statement;
        },
        all: async () => {
          assert.equal(sql, restoreSchemaQuery);
          return { success: true, results: restoreDirty ? [{}] : [] };
        },
      };
      return statement;
    },
    async batch(statements) {
      assert.deepEqual(
        statements.map((s) => s.sql),
        [
          "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
          "SELECT json('personal-release-atomic-probe-reject')",
        ],
      );
      assert.deepEqual(statements[0].params, [
        "release:0013-atomic-probe:123-1",
        "{}",
      ]);
      throw Object.assign(Error("synthetic tail rejection"), {
        code: "UNNC_D1_EXPECTED_ATOMIC_TAIL",
      });
    },
  };
  const options = {
    root,
    env: { ...env, RELEASE_BACKUP_DIR: directory },
    expectedSha: sha,
    checkout: () => sha,
    read: observation().read,
    verifyBuild: () => calls.push("verify-build"),
    database: async (restore) => (restore ? restored : db),
    snapshot: async (database) =>
      database === db && changed ? { changed: true } : snapshot,
    exportSnapshot: async () => snapshot,
    studyLease: async (action, owner) => {
      assert.equal(owner, env.UNNC_LEASE_OWNER);
      calls.push(action);
      return { held: true, expiresAt: Date.now() + 600000 };
    },
    maintenance: async (_query, enabled) => {
      assert.equal(enabled, true);
      calls.push("close");
      payload = '{"enabled":true}';
    },
    backup: async ({ directory }) => {
      calls.push("backup");
      fs.writeFileSync(
        path.join(directory, "database.sql"),
        "SYNTHETIC_EXPORT",
      );
      fs.writeFileSync(
        path.join(directory, "recovery.json"),
        JSON.stringify({
          sha,
          databaseId: target.databaseId,
          recovery: { bookmark: "SYNTHETIC_BOOKMARK" },
        }),
      );
    },
    restore: async () => calls.push("restore"),
    runner: (binding) => {
      assert.equal(binding.db, db);
      assert.equal(binding.resourceId, target.databaseId);
      assert.equal(
        binding.recovery.snapshotHash,
        binding.recovery.restoredSnapshotHash,
      );
      assert.equal(binding.lease.runId, "123-1");
      return {
        inspect: async () => ({ complete: false, next: "0013" }),
        apply: async () => {
          calls.push("migrate");
        },
      };
    },
    verifyMain: async (binding) => {
      assert.equal(binding.sha, sha);
      return { mainSha: sha, sha: env.RELEASE_SOURCE_SHA, tree };
    },
    publish: async (binding) => {
      calls.push("publish");
      assert.equal(binding.readOnly, true);
      assert.equal(binding.reopen, false);
      assert.equal(binding.query instanceof Function, true);
      await binding.assertLease();
      return {
        status: "published-read-only-verified",
        commit: env.RELEASE_SOURCE_SHA,
        sourceTree: tree,
        promotedMainSha: sha,
        maintenance: "enabled",
      };
    },
    ...overrides,
  };
  return {
    options,
    calls,
    root,
    directory,
    original,
    restored,
    payload: () => payload,
    setPayload: (value) => {
      payload = value;
    },
    changeSource: () => {
      changed = true;
    },
    dirtyRestore: () => {
      restoreDirty = true;
    },
  };
}
test("read-only preflight permits only main or the approved audit ref, exact dispatch checkout, and selected metadata", async () => {
  for (const ref of [
    "refs/heads/main",
    "refs/heads/audit/simplified-personal-release-20261026",
  ]) {
    const f = observation(),
      result = await runPersonalReleaseWorkflow({
        mode: "preflight",
        env: { ...env, GITHUB_REF: ref },
        expectedSha: sha,
        checkout: () => sha,
        read: f.read,
      });
    assert.equal(result.observationsComplete, true);
    assert.equal(result.readyToPublish, false);
    assert.equal(result.productionRpoZeroEstablished, false);
    assert.equal(f.calls.length, 6);
    assert.equal(f.calls.filter((c) => c.init.method === "POST").length, 3);
    assert.doesNotMatch(
      JSON.stringify(result),
      /SECRET_NAME|SECRET_VALUE|native|recoverableProtectionKey/,
    );
    assert.equal(
      f.calls.some((c) =>
        /secrets|tokens|lease|export|time_travel|r2\/buckets/.test(c.route),
      ),
      false,
    );
  }
});
test("dirty or unreachable restore target reports selected blockers without cleanup", async () => {
  const dirty = await inspectPersonalReleasePrerequisites(
    observation({ dirty: true }),
  );
  assert.deepEqual(dirty.blockers, ["restoreTargetEmpty"]);
  assert.deepEqual(dirty.metadata.restoreCatalog, {
    state: "nonempty",
    objects: [{ name: "restore_fixture", type: "table" }],
  });
  const failed = await inspectPersonalReleasePrerequisites({
    read: async () => {
      throw Error("SECRET_VALUE");
    },
  });
  assert.equal(failed.observationsComplete, false);
  assert.equal(failed.metadata.restoreCatalog.state, "not-read");
  assert.doesNotMatch(JSON.stringify(failed), /SECRET_VALUE/);
});
test("diagnostic metadata distinguishes textual catalog mismatch from failed reads without adding queries or disclosing bindings", async () => {
  const f = observation();
  const result = await inspectPersonalReleasePrerequisites({
    read: async (route, init) => {
      if (
        route === `/d1/database/${target.databaseId}/query` &&
        JSON.parse(init.body).sql === sourceSchemaQuery
      ) {
        const rows = sourceCatalog.map((row) => ({
          ...row,
          privatePayload: "DO_NOT_EXPORT",
        }));
        rows[0].sql += " ";
        return [{ success: true, results: rows }];
      }
      return f.read(route, init);
    },
  });
  assert.equal(result.metadata.productionCatalog.state, "mismatch");
  assert.notEqual(
    result.metadata.productionCatalog.actualHash,
    result.metadata.productionCatalog.expectedHash,
  );
  assert.equal(
    result.metadata.productionCatalog.objects[0].sql,
    sourceCatalog[0].sql + " ",
  );
  assert.deepEqual(result.metadata.productionJournal.entries, sourceJournal);
  assert.doesNotMatch(
    JSON.stringify(result),
    /DO_NOT_EXPORT|SECRET_NAME|SECRET_VALUE/,
  );
  const unavailable = await inspectPersonalReleasePrerequisites({
    read: async (route, init) => {
      if (route === `/d1/database/${target.restoreDatabaseId}/query`)
        throw Object.assign(Error("PRIVATE_BODY"), { httpStatus: 403 });
      return f.read(route, init);
    },
  });
  assert.deepEqual(unavailable.metadata.restoreCatalog, {
    state: "unavailable",
    httpStatus: 403,
  });
  assert.doesNotMatch(JSON.stringify(unavailable), /PRIVATE_BODY/);
});
test("targeted schema diagnostic runs only the two unresolved SELECTs and never rechecks identity, journal or bindings", async () => {
  const f = observation({ dirty: true, wrongCatalog: true });
  const result = await runPersonalReleaseWorkflow({
    mode: "preflight",
    expectedSha: sha,
    checkout: () => sha,
    env: {
      ...env,
      GITHUB_REF: "refs/heads/audit/simplified-personal-release-20261026",
      PERSONAL_PREFLIGHT_SCOPE: "schema-diagnostic",
    },
    read: f.read,
  });
  assert.equal(result.scope, "schema-diagnostic");
  assert.equal(f.calls.length, 2);
  assert.deepEqual(
    f.calls.map((c) => JSON.parse(c.init.body).sql),
    [restoreSchemaQuery, sourceSchemaQuery],
  );
  assert.deepEqual(Object.keys(result.checks).sort(), [
    "production0012Catalog",
    "restoreTargetEmpty",
  ]);
  assert.equal(result.metadata.productionJournal.state, "not-read");
  assert.equal(result.readyToPublish, false);
});
test("wrong source catalog or predecessor journal blocks prepare before maintenance, lease, backup or restore writes", async (t) => {
  for (const mismatch of [{ wrongCatalog: true }, { wrongJournal: true }]) {
    const f = fixture(t, { read: observation(mismatch).read });
    await assert.rejects(
      runPersonalReleaseWorkflow({ ...f.options, mode: "prepare" }),
      /PERSONAL_RESOURCE_MISMATCH/,
    );
    assert.deepEqual(f.calls, ["verify-build"]);
    assert.equal(f.payload(), f.original);
    const result = await inspectPersonalReleasePrerequisites(
      observation(mismatch),
    );
    assert.deepEqual(result.blockers, [
      mismatch.wrongCatalog ? "production0012Catalog" : "production0012Journal",
    ]);
  }
});
test("source and event mismatches stop before resource reads; production writes remain main-only", async () => {
  let calls = 0;
  const opts = {
    mode: "preflight",
    env,
    expectedSha: sha,
    checkout: () => sha,
    read: async () => {
      calls++;
    },
  };
  for (const patch of [
    { env: { ...env, GITHUB_EVENT_NAME: "push" } },
    { env: { ...env, GITHUB_REF: "refs/heads/arbitrary" } },
    { env: { ...env, GITHUB_REPOSITORY: "other/repo" } },
    { expectedSha: tree },
    { checkout: () => tree },
    { mode: "unknown" },
    {
      mode: "prepare",
      env: {
        ...env,
        GITHUB_REF: "refs/heads/audit/simplified-personal-release-20261026",
      },
    },
  ])
    await assert.rejects(runPersonalReleaseWorkflow({ ...opts, ...patch }));
  assert.equal(calls, 0);
});
test("prepare closes maintenance, acquires once, exports once, verifies existing empty restore, and saves private bound context", async (t) => {
  const f = fixture(t);
  const result = await runPersonalReleaseWorkflow({
    ...f.options,
    mode: "prepare",
  });
  assert.equal(result.status, "prepared");
  assert.equal(result.productionRpoZeroEstablished, false);
  assert.deepEqual(f.calls, [
    "verify-build",
    "close",
    "acquire",
    "backup",
    "restore",
  ]);
  const context = JSON.parse(
    fs.readFileSync(path.join(f.directory, "personal-context.json")),
  );
  assert.equal(context.originalPayload, f.original);
  assert.equal(context.mainSha, sha);
  assert.equal(
    fs.statSync(path.join(f.directory, "personal-context.json")).mode & 0o077,
    0,
  );
  assert.equal(
    fs.statSync(path.join(f.directory, "database.sql")).mode & 0o077,
    0,
  );
  await assert.rejects(
    runPersonalReleaseWorkflow({ ...f.options, mode: "prepare" }),
    /ALREADY_EXISTS/,
  );
});
test("prepare compares an actual SQL export through the default local snapshot reader", async (t) => {
  const f = fixture(t),
    sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const exportedSql =
    "CREATE TABLE specimen(id INTEGER PRIMARY KEY,value TEXT); INSERT INTO specimen VALUES(1,'retained');";
  sql.exec(exportedSql);
  const expected = await migrationDataSnapshot(sqliteDriver(sql));
  f.options.snapshot = async () => expected;
  delete f.options.exportSnapshot;
  const backup = f.options.backup;
  f.options.backup = async (args) => {
    await backup(args);
    fs.writeFileSync(path.join(args.directory, "database.sql"), exportedSql);
  };
  assert.equal(
    (await runPersonalReleaseWorkflow({ ...f.options, mode: "prepare" }))
      .status,
    "prepared",
  );
});
test("restore batch must reject its fixed tail and retain the source snapshot; resolved or partially committed batches stop", async (t) => {
  for (const variant of [
    "no-error",
    "fake-success",
    "partial-commit",
    "undelivered",
    "auth",
  ]) {
    const f = fixture(t);
    if (variant === "no-error") f.restored.batch = async () => undefined;
    if (variant === "fake-success")
      f.restored.batch = async () => [{ success: true }, { success: false }];
    if (variant === "undelivered")
      f.restored.batch = async () => {
        throw Object.assign(Error("not delivered"), {
          code: "UNNC_D1_JSON_OUTCOME_UNKNOWN",
        });
      };
    if (variant === "auth")
      f.restored.batch = async () => {
        throw Error("authentication failed");
      };
    if (variant === "partial-commit") {
      let partial = false;
      f.restored.batch = async () => {
        partial = true;
        throw Object.assign(Error("partial commit"), {
          code: "UNNC_D1_EXPECTED_ATOMIC_TAIL",
        });
      };
      const snapshot = f.options.snapshot;
      f.options.snapshot = (db) =>
        db === f.restored && partial ? { partial: true } : snapshot(db);
    }
    await assert.rejects(
      runPersonalReleaseWorkflow({ ...f.options, mode: "prepare" }),
    );
    assert.equal(
      fs.existsSync(path.join(f.directory, "personal-context.json")),
      false,
    );
    assert.equal(f.calls.includes("migrate"), false);
  }
});
test("actual local D1 batch rejects the probe tail and preserves the complete restored snapshot", async (t) => {
  const local = await personalReleaseFixture(t, { runtime: "D1" });
  const expected = await migrationDataSnapshot(local.db),
    f = fixture(t);
  const recovered = {
    prepare: (sql) =>
      sql === restoreSchemaQuery
        ? { all: async () => ({ success: true, results: [] }) }
        : local.db.prepare(sql),
    async batch(statements) {
      try {
        return await local.db.batch(statements);
      } catch (error) {
        if (!/malformed JSON/i.test(error.message)) throw error;
        // Project the positive local SQL runtime error into the same safe tag
        // supplied by the production transport, without treating delivery errors as proof.
        throw Object.assign(Error("expected local probe tail"), {
          code: "UNNC_D1_EXPECTED_ATOMIC_TAIL",
        });
      }
    },
  };
  const database = f.options.database;
  f.options.database = (restore) => (restore ? recovered : database(false));
  f.options.snapshot = (db) =>
    db === recovered ? migrationDataSnapshot(local.db) : expected;
  f.options.exportSnapshot = async () => expected;
  assert.equal(
    (await runPersonalReleaseWorkflow({ ...f.options, mode: "prepare" }))
      .status,
    "prepared",
  );
  assert.equal(
    await local.db
      .prepare("SELECT count(*) n FROM task_sync_state WHERE id=?")
      .bind("release:0013-atomic-probe:123-1")
      .first("n"),
    0,
  );
});
test("late source writes, mismatching exported/restored data, and a populated restore target abort before migration", async (t) => {
  for (const variant of ["late-write", "export", "restore", "dirty"]) {
    const f = fixture(t);
    if (variant === "late-write") {
      const backup = f.options.backup;
      f.options.backup = async (args) => {
        await backup(args);
        f.changeSource();
      };
    }
    if (variant === "export")
      f.options.exportSnapshot = async () => ({ different: true });
    if (variant === "restore") {
      const snapshot = f.options.snapshot;
      let reads = 0;
      f.options.snapshot = async (db) =>
        ++reads === 3 ? { restored: "different" } : snapshot(db);
    }
    if (variant === "dirty") f.dirtyRestore();
    await assert.rejects(
      runPersonalReleaseWorkflow({ ...f.options, mode: "prepare" }),
    );
    assert.equal(f.calls.includes("migrate"), false);
    assert.equal(f.calls.includes("publish"), false);
    assert.equal(JSON.parse(f.payload()).enabled, true);
    if (variant === "dirty") assert.equal(f.calls.includes("restore"), false);
  }
});
test("publish reuses the one saved backup, applies once, publishes read-only, and restores the exact original payload only on explicit reopen", async (t) => {
  for (const reopen of [false, true]) {
    const f = fixture(t);
    await runPersonalReleaseWorkflow({ ...f.options, mode: "prepare" });
    const result = await runPersonalReleaseWorkflow({
      ...f.options,
      mode: "publish",
      env: {
        ...f.options.env,
        RELEASE_REOPEN_AFTER_VERIFICATION: String(reopen),
      },
    });
    assert.equal(f.calls.filter((x) => x === "backup").length, 1);
    assert.equal(f.calls.filter((x) => x === "acquire").length, 1);
    assert.equal(f.calls.filter((x) => x === "migrate").length, 1);
    assert.equal(result.maintenance, reopen ? "disabled" : "enabled");
    assert.equal(f.payload(), reopen ? f.original : '{"enabled":true}');
  }
});
test("explicit reopen restores an originally absent maintenance row after successful publication", async (t) => {
  const f = fixture(t);
  f.setPayload(null);
  await runPersonalReleaseWorkflow({ ...f.options, mode: "prepare" });
  const result = await runPersonalReleaseWorkflow({
    ...f.options,
    mode: "publish",
    env: { ...f.options.env, RELEASE_REOPEN_AFTER_VERIFICATION: "true" },
  });
  assert.equal(result.maintenance, "disabled");
  assert.equal(f.payload(), null);
});
test("remote main/source/tree changes stop before the irreversible migration apply", async (t) => {
  for (const stale of ["main", "source", "tree", "rejected"]) {
    const f = fixture(t);
    await runPersonalReleaseWorkflow({ ...f.options, mode: "prepare" });
    f.options.verifyMain = async () => {
      if (stale === "rejected") throw Error("remote main advanced");
      return {
        mainSha: stale === "main" ? tree : sha,
        sha: stale === "source" ? sha : env.RELEASE_SOURCE_SHA,
        tree: stale === "tree" ? sha : tree,
      };
    };
    await assert.rejects(
      runPersonalReleaseWorkflow({ ...f.options, mode: "publish" }),
    );
    assert.equal(f.calls.includes("migrate"), false);
    assert.equal(f.calls.includes("publish"), false);
  }
});
test("tampered source/context/archive, missing prepare, completed migration, and unknown migration/publish outcomes stop without retry or reopening", async (t) => {
  for (const variant of [
    "missing",
    "source",
    "archive",
    "context",
    "complete",
    "unknown",
    "publish",
  ]) {
    const f = fixture(t);
    if (variant !== "missing")
      await runPersonalReleaseWorkflow({ ...f.options, mode: "prepare" });
    if (variant === "source") f.changeSource();
    if (variant === "archive")
      fs.appendFileSync(
        path.join(f.root, "outputs/release-build/workbench-build.tar.gz"),
        "CHANGED",
      );
    if (variant === "context") {
      const p = path.join(f.directory, "personal-context.json"),
        c = JSON.parse(fs.readFileSync(p));
      c.lease.owner = "other";
      fs.writeFileSync(p, JSON.stringify(c));
    }
    if (variant === "complete")
      f.options.runner = () => ({
        inspect: async () => ({ complete: true }),
        apply: async () => assert.fail("must not replay"),
      });
    if (variant === "unknown")
      f.options.runner = () => ({
        inspect: async () => ({ complete: false }),
        apply: async () => {
          f.calls.push("migrate");
          throw Error("UNKNOWN_DELIVERY_SECRET");
        },
      });
    if (variant === "publish")
      f.options.publish = async () => {
        f.calls.push("publish");
        throw Error("UNKNOWN_DEPLOYMENT_SECRET");
      };
    await assert.rejects(
      runPersonalReleaseWorkflow({
        ...f.options,
        mode: "publish",
        env: { ...f.options.env, RELEASE_REOPEN_AFTER_VERIFICATION: "true" },
      }),
    );
    assert.ok(f.calls.filter((x) => x === "migrate").length <= 1);
    if (variant !== "missing")
      assert.equal(JSON.parse(f.payload()).enabled, true);
  }
  assert.deepEqual(personalWorkflowFailure({ message: "SECRET" }), {
    code: "PERSONAL_WORKFLOW_CLOSED",
    productionState: "not-confirmed",
    automaticRetry: false,
  });
});
test("default D1 adapter uses the authenticated existing helper only for fixed targets and preserves complete JSON batch", async () => {
  for (const restore of [false, true]) {
    const id = restore ? target.restoreDatabaseId : target.databaseId;
    const calls = [];
    const db = await personalDatabase(restore, async (route, init) => {
      calls.push({ route, init });
      if (init.method === "GET")
        return {
          uuid: id,
          name: restore ? target.restoreDatabaseName : target.databaseName,
        };
      const body = JSON.parse(init.body);
      assert.deepEqual(body.batch, [
        { sql: "SELECT ? value", params: ["synthetic"] },
      ]);
      return [{ success: true, results: [{ value: "synthetic" }] }];
    });
    assert.equal(
      (await db.prepare("SELECT ? value").bind("synthetic").first()).value,
      "synthetic",
    );
    assert.deepEqual(
      calls.map((x) => x.route),
      [`/d1/database/${id}`, `/d1/database/${id}/query`],
    );
  }
});
test("formal workflow persists the single export before migration and cleans personal leases on failure; branch preflight has no write steps", () => {
  const workflow = fs.readFileSync(
    new URL("../../../.github/workflows/publish-site.yml", import.meta.url),
    "utf8",
  );
  const preflight = workflow
    .split("  personal-preflight:")[1]
    .split("  publish:")[0];
  assert.match(
    preflight,
    /refs\/heads\/audit\/simplified-personal-release-20261026/,
  );
  assert.match(preflight, /personal-release-workflow.mjs preflight/);
  assert.doesNotMatch(
    preflight,
    /lease\.mjs|release-backup\.mjs|reopen|--close/,
  );
  const prepare = workflow.indexOf("personal-release-workflow.mjs prepare"),
    save = workflow.indexOf("Save private recovery artifact"),
    publish = workflow.indexOf("personal-release-workflow.mjs publish");
  assert.ok(prepare < save && save < publish);
  assert.equal((workflow.match(/name: release-backup-/g) ?? []).length, 1);
  assert.match(
    workflow,
    /Release own study lease[\s\S]*steps.personal_prepare.outcome == 'failure'/,
  );
  assert.match(workflow, /publish:\n    if: github.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(
    workflow,
    /native handles|PERSONAL_.*SECRET|BACKUP_.*TOKEN/,
  );
});
