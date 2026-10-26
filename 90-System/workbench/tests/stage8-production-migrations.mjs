import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import {
  createReviewedMigrationRunner,
  migrationCatalog,
  migrationDataSnapshot,
  assertMigrationDataPreserved,
  migrationDigest,
  migrationSchemaHash,
  reviewedMigrationSteps,
} from "../scripts/production-migration-ledger.mjs";

import { stage2Api } from "./fixtures/stage2-api.mjs";
import { reviewedGitBlob } from "../scripts/reviewed-release-file-ports.mjs";
import {
  loadReviewedMigrationExecution,
  runReviewedMigrationExecution,
} from "../scripts/reviewed-migration-execution.mjs";
import {
  reviewedMigrationLeaseOwner,
  reviewedMigrationLeaseCheck,
} from "../scripts/reviewed-migration-lease.mjs";
import { proposeReviewedResourceBindingDelta } from "../scripts/reviewed-resource-binding-delta.mjs";

import {
  migrateStage2Schema,
  migrateRestoredStage2Schema,
  createRestoreMigrationDatabase,
  createWranglerMigrationRequest,
  createReviewedMigrationDatabase,
  migrationCommand,
  compareRestoredSqlSnapshots,
  validateRestoreMigrationTarget,
} from "../scripts/migrate-cloud.mjs";

let previousLeaseOwner;
test.beforeEach(() => {
  previousLeaseOwner = process.env.UNNC_LEASE_OWNER;
});
test.afterEach(() => {
  if (previousLeaseOwner === undefined) delete process.env.UNNC_LEASE_OWNER;
  else process.env.UNNC_LEASE_OWNER = previousLeaseOwner;
});

test("restore migration refuses production/default config and stale lease selectors before any port can be supplied", () => {
  const resourceId = "c8f74c6b-2225-4904-bb61-95cefe8f5e21";
  const productionId = "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
  const input = {
    resourceId,
    configuration: {
      account_id: "b47e61f0f5f8d4c78c85f941a07ffa50",
      d1_databases: [
        {
          binding: "DB",
          database_id: resourceId,
          database_name: "unncstudy-restore-verification-20261013",
        },
      ],
    },
  };
  assert.deepEqual(validateRestoreMigrationTarget(input), {
    resourceId,
    accountId: input.configuration.account_id,
    databaseName: "unncstudy-restore-verification-20261013",
    binding: "DB",
  });
  for (const invalid of [
    undefined,
    {},
    { ...input, resourceId: productionId },
    { ...input, leaseResourceId: undefined },
    { ...input, leaseResourceId: productionId },
    { ...input, configuration: undefined },
    {
      ...input,
      configuration: { ...input.configuration, name: "unncstudy-workbench" },
    },
    {
      ...input,
      configuration: { ...input.configuration, account_id: "another-account" },
    },
    {
      ...input,
      configuration: {
        ...input.configuration,
        d1_databases: [
          {
            binding: "DB",
            database_id: productionId,
            database_name: "unncstudy-personal",
          },
        ],
      },
    },
    {
      ...input,
      configuration: {
        ...input.configuration,
        d1_databases: [
          ...input.configuration.d1_databases,
          {
            binding: "SOURCE",
            database_id: productionId,
            database_name: "unncstudy-personal",
          },
        ],
      },
    },
  ])
    assert.throws(
      () => validateRestoreMigrationTarget(invalid),
      /recovery-only/,
    );
});

const publishSource = fs.readFileSync(
  new URL("../scripts/publish-cloud.mjs", import.meta.url),
  "utf8",
);
const publishMigrationSource = publishSource.slice(
  publishSource.indexOf("async function migrateBeforeDeploy("),
  publishSource.indexOf("async function verifyPublicRelease("),
);
function publicationFixture(enabled) {
  const events = [],
    legacyOptions = [];
  const reviewed = {
    sourceRevision,
    query: async () => ({ results: [] }),
    assertLease: async () => events.push("lease"),
    lease: async (action) => events.push("lease:" + action),
  };
  const legacy = async (name, options) => {
    if (enabled) {
      assert.equal(options.query, reviewed.query);
      assert.equal(options.assertLease, reviewed.assertLease);
      if (legacyOptions.length) assert.equal(options, legacyOptions[0]);
    } else assert.equal(options, undefined);
    legacyOptions.push(options);
    events.push(name);
  };
  const factory = new Function(
    "approve1_0Bindings",
    "readBuildCommit",
    "createReviewedMigrationRunner",
    "process",
    "assertPublishLease",
    "readWranglerJson",
    "migrateTaskSchema",
    "migrateAccountSchema",
    "migratePasswordResetSchema",
    "migrateStage2Schema",
    "console",
    publishMigrationSource + ";return migrateBeforeDeploy;",
  );
  const migrate = factory(
    enabled,
    () => sourceRevision,
    (ports) => {
      assert.equal(ports, reviewed);
      return { inspect: async () => events.push("review-inspect") };
    },
    { env: { UNNC_LEASE_OWNER: "synthetic-publish" } },
    async (ports) => {
      if (enabled) {
        assert.equal(ports, reviewed);
        await ports.lease("renew");
        await ports.lease("assert");
      }
      events.push("publish-lease");
    },
    (args) => {
      events.push(args[0]);
      return args[0] === "secret"
        ? [
            "REGISTRATION_PASSWORD_HASH",
            "LOGIN_PASSWORD_HASH",
            "SESSION_SECRET",
          ].map((name) => ({ name }))
        : { bookmark: "synthetic-bookmark" };
    },
    (options) => legacy("0001", options),
    (options) => legacy("0002-0004", options),
    (options) => legacy("0005", options),
    async (ports) => {
      assert.equal(ports, reviewed);
      assert.equal(ports.query, reviewed.query);
      assert.equal(ports.assertLease, reviewed.assertLease);
      await ports.assertLease();
      events.push("0006-0012");
    },
    { log() {} },
  );
  return { migrate, events, reviewed };
}

test("1.0 publication refuses absent or mismatched review ports before legacy DDL and other IO", async () => {
  const f = publicationFixture(true);
  await assert.rejects(f.migrate(), /独立审批/);
  await assert.rejects(
    f.migrate({ reviewedStage2: { sourceRevision: "b".repeat(40) } }),
    /独立审批/,
  );
  for (const key of ["query", "assertLease", "lease"])
    await assert.rejects(
      f.migrate({ reviewedStage2: { ...f.reviewed, [key]: undefined } }),
      /独立审批/,
    );
  assert.deepEqual(f.events, []);
});

test("both publication paths supply reviewed ports and share query/lease references across legacy DDL and all seven reviewed steps", async () => {
  assert.doesNotMatch(publishSource, /UNNC_MIGRATION_APPROVAL_ID/);
  const f = publicationFixture(true);
  await f.migrate({ reviewedStage2: f.reviewed });
  assert.equal(f.events[0], "review-inspect");
  assert.deepEqual(
    f.events.filter((event) => event.startsWith("000")),
    ["0001", "0002-0004", "0005", "0006-0012"],
  );
  const callsites = [
    ...publishSource.matchAll(/await migrateBeforeDeploy\(([\s\S]*?)\);/g),
  ];
  assert.equal(callsites.length, 2);
  for (const [, input] of callsites)
    assert.match(input, /reviewedStage2:\s*await reviewedStage2ForPublish\(\)/);
  const old = publicationFixture(false);
  await old.migrate();
  assert.ok(
    !old.events.includes("review-inspect") && !old.events.includes("0006-0012"),
  );
});

const sourceRevision = "a".repeat(40);
const resourceId = "synthetic-stage8-migration-db";
const approvalId = "synthetic-stage8-migration-review";
const closedEpoch = {
  state: "closed",
  resourceId,
  revision: "11111111-1111-4111-8111-111111111111",
  manifestHash: "b".repeat(64),
};
async function fixture(
  t,
  runtime = "SQLite",
  partial = false,
  first = false,
  options = {},
) {
  const revision = options.sourceRevision ?? sourceRevision;
  let afterBatch,
    beforeBatch,
    failRead = false;
  let base, sqlite;
  if (runtime === "SQLite") {
    const sql = new DatabaseSync(":memory:");
    sqlite = sql;
    sql.exec("PRAGMA foreign_keys=ON");
    t.after(() => sql.close());
    base = sqliteDriver(sql);
  } else {
    const mf = new Miniflare({
      modules: true,
      script:
        "export default {fetch(){return new Response('synthetic migration')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: resourceId },
      d1Persist: false,
      outboundService: () => {
        throw Error("External migration IO forbidden");
      },
    });
    t.after(() => mf.dispose());
    base = await mf.getD1Database("DB");
  }
  let db = {
    prepare: base.prepare.bind(base),
    batch: async (input) => {
      const result = await base.batch((await beforeBatch?.(input)) ?? input);
      await afterBatch?.();
      return result;
    },
  };
  if (options.wrap) db = await options.wrap(db);
  for (const name of [
    "schema.sql",
    "migrations/0002-isolated-account-preview.sql",
    "migrations/0003-owner-task-content.sql",
    "migrations/0004-student-email.sql",
    "migrations/0005-password-reset.sql",
  ]) {
    const source = fs.readFileSync(
      new URL("../cloud/" + name, import.meta.url),
      "utf8",
    );
    for (const statement of source
      .replace(/--[^\n]*/g, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  }
  await db
    .prepare(
      "CREATE TABLE synthetic_admission(singleton INTEGER PRIMARY KEY, state TEXT, revision TEXT, manifest_hash TEXT)",
    )
    .run();
  await db
    .prepare("INSERT INTO synthetic_admission VALUES(1,'closed',?,?)")
    .bind(closedEpoch.revision, closedEpoch.manifestHash)
    .run();
  await db
    .prepare(
      "INSERT INTO auth_users VALUES('11111111-1111-4111-8111-111111111111','alice_demo','SYNTHETIC_HASH_ONLY','user',1,NULL)",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO workbench_snapshot VALUES('synthetic-private','{\"unchanged\":true}')",
    )
    .run();
  if (partial) {
    // Reproduce the historical unjournalled prefix through 0011's first table.
    for (const step of reviewedMigrationSteps()) {
      const defs =
        step.id === "0011" ? step.definitions.slice(0, 1) : step.definitions;
      for (const item of defs) await db.prepare(item.sql).run();
    }
  }
  const initialCatalog = await migrationCatalog(db);
  let anchor = {
    schemaVersion: "unnc-reviewed-migrations-v1",
    approvalId,
    resourceId: options.resourceId ?? resourceId,
    sourceRevision: revision,
    baselineMigration: "0005",
    initialCatalog,
    initialSchemaHash: migrationSchemaHash(initialCatalog),
    migrations: reviewedMigrationSteps().map(({ id, sha256 }) => ({
      id,
      sha256,
    })),
    closedEpoch: {
      ...closedEpoch,
      resourceId: options.resourceId ?? resourceId,
    },
    expiresAt: 1000,
  };
  let rootReads = 0;
  const approvalRoot = {
    async read(id) {
      rootReads++;
      if (failRead) {
        failRead = false;
        throw Error("SYNTHETIC_POST_COMMIT_READ_FAILED");
      }
      return id === approvalId ? structuredClone(anchor) : null;
    },
  };
  const closedFence = {
    database: db,
    async read() {
      const row = await db
        .prepare("SELECT * FROM synthetic_admission WHERE singleton=1")
        .first();
      return {
        state: row.state,
        resourceId: options.resourceId ?? resourceId,
        revision: row.revision,
        manifestHash: row.manifest_hash,
      };
    },
    check(epoch) {
      return {
        sql: "SELECT CASE WHEN (SELECT count(*) FROM synthetic_admission)=1 AND EXISTS(SELECT 1 FROM synthetic_admission WHERE singleton=1 AND state='closed' AND revision=? AND manifest_hash=?) THEN 1 ELSE 0 END",
        bindings: [epoch.revision, epoch.manifestHash],
      };
    },
  };
  let firstInstall, admission, action, api, assembly;
  if (first) {
    api = await stage2Api(t, {
      additionalExports:
        'export * from "./cloud/production-authority.ts";export * from "./cloud/production-admission.ts";export {productionResourceIds} from "./cloud/production-resource-bindings.ts";',
    });
    const input = {
      operationId: "22222222-2222-4222-8222-222222222222",
      revision: closedEpoch.revision,
      state: "closed",
      manifestHash: closedEpoch.manifestHash,
    };
    const review = {
      schemaVersion: "unnc-production-assembly-approval-v1",
      approvalId: "synthetic-assembly",
      sourceRevision: revision,
      deploymentRevision: "synthetic-migrations",
      resourceIds: {
        database: options.resourceId ?? resourceId,
        originals: "synthetic-originals",
        clean: "synthetic-clean",
        background: "synthetic-outbox",
      },
      backgroundKind: "durable_outbox",
      initialClosedRevision: input.revision,
      manifestHash: input.manifestHash,
      schemaHash: anchor.initialSchemaHash,
      modelDispatch: "disabled",
      expiresAt: 1000,
      evidence: Object.fromEntries(
        [
          "schema",
          "nativeIdentity",
          "privateResources",
          "backgroundRecovery",
          "completeBackupRestore",
          "permissionAudit",
          "sourceValidation",
        ].map((kind, i) => [kind, String(i + 1).repeat(64)]),
      ),
    };
    assembly = review;
    const authority = await api.loadProductionAssemblyAuthority({
      database: db,
      approvalId: review.approvalId,
      sourceRevision: revision,
      resourceIds: review.resourceIds,
      now: () => 100,
      root: {
        read: async () => structuredClone(review),
        readEvidence: async (kind, digest) => ({
          kind,
          digest,
          approvalId: review.approvalId,
          sourceRevision: revision,
          manifestHash: input.manifestHash,
          method:
            kind === "completeBackupRestore"
              ? "d1-export-restore"
              : kind === "permissionAudit"
                ? "review"
                : "verified",
          summary: "SYNTHETIC ONLY",
        }),
      },
    });
    action = {
      schemaVersion: "unnc-production-admission-action-v1",
      approvalId: "synthetic-initialize",
      resourceId: options.resourceId ?? resourceId,
      sourceRevision: revision,
      assemblyDigest: api.productionAssemblyDigest(authority, db),
      action: "initialize",
      inputDigest: await api.releaseDigest(
        api.releaseCanonicalJson({ action: "initialize", input }),
      ),
      expiresAt: 1000,
      checks: [closedFence.check(closedEpoch)],
    };
    const actionRoot = {
      read: async () => structuredClone(action),
      readOperation: async () => structuredClone(action),
    };
    admission = api.createReviewedProductionAdmissionController({
      database: db,
      authority,
      root: actionRoot,
      now: () => 100,
    });
    anchor = {
      ...anchor,
      firstInstall: {
        approvalId: action.approvalId,
        input,
        deploymentRevision: review.deploymentRevision,
      },
      closedEpoch: {
        ...closedEpoch,
        resourceId: options.resourceId ?? resourceId,
        deploymentRevision: review.deploymentRevision,
      },
    };
    firstInstall = {
      database: db,
      prepare: (init) =>
        admission.prepareInitialize(init.approvalId, init.input),
    };
    const initialization = await firstInstall.prepare(anchor.firstInstall);
    closedFence.read = async () => ({
      ...(await (api.hasReleaseMaintenance(db)
        ? api.maintenanceSnapshot(db)
        : initialization.read())),
      resourceId: options.resourceId ?? resourceId,
    });
    closedFence.check = () => initialization.check;
    firstInstall.verifyPersisted = () =>
      api.verifyReviewedProductionAdmissionState(db, authority, actionRoot);
    firstInstall.bind = () =>
      api.bindProductionReleaseMaintenance(db, authority);
  }
  const runner = () =>
    createReviewedMigrationRunner({
      db,
      resourceId: options.resourceId ?? resourceId,
      sourceRevision: revision,
      approvalId,
      approvalRoot,
      closedFence,
      firstInstall,
      now: () => 100,
    });
  return {
    db,
    sqlite,
    runner,
    approvalRoot,
    closedFence,
    anchor: () => anchor,
    changeAnchor: (value) => {
      anchor = value;
    },
    rootReads: () => rootReads,
    firstInstall,
    admission,
    api,
    assembly: () => structuredClone(assembly),
    action: () => structuredClone(action),
    changeAction: (value) => {
      action = { ...action, ...value };
    },
    beforeBatch: (fn) => {
      beforeBatch = fn;
    },
    afterBatch: (fn) => {
      afterBatch = fn;
    },
    failRead: () => {
      failRead = true;
    },
  };
}
async function protectedDigest(db) {
  return migrationDigest([
    (await db.prepare("SELECT * FROM auth_users ORDER BY id").all()).results,
    (await db.prepare("SELECT * FROM workbench_snapshot ORDER BY id").all())
      .results,
  ]);
}
const recoveryTarget = {
  resourceId: "c8f74c6b-2225-4904-bb61-95cefe8f5e21",
  configuration: {
    account_id: "b47e61f0f5f8d4c78c85f941a07ffa50",
    d1_databases: [
      {
        binding: "DB",
        database_id: "c8f74c6b-2225-4904-bb61-95cefe8f5e21",
        database_name: "unncstudy-restore-verification-20261013",
      },
    ],
  },
};
const byteHash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function gitMigrationFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-migration-git-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync("/usr/bin/git", ["-C", root, ...args], {
      encoding: "utf8",
      timeout: 10000,
      env: {
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_AUTHOR_NAME: "Synthetic migration test",
        GIT_AUTHOR_EMAIL: "synthetic@example.invalid",
        GIT_COMMITTER_NAME: "Synthetic migration test",
        GIT_COMMITTER_EMAIL: "synthetic@example.invalid",
      },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (files) => {
    for (const [name, bytes] of Object.entries(files)) {
      const filename = path.join(root, name);
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      fs.writeFileSync(filename, bytes);
    }
    git("add", ".");
    git("commit", "-m", "Synthetic fixed migration review");
    return git("rev-parse", "HEAD");
  };
  git("init", "-b", "main");
  const files = Object.fromEntries(
    reviewedMigrationSteps().map((step) => [
      "90-System/workbench/" + step.path,
      fs.readFileSync(new URL("../" + step.path, import.meta.url)),
    ]),
  );
  return { root, git, commit, files, sourceRevision: commit(files) };
}
// Genuine review parsers/authority consume these synthetic, content-addressed
// records. Only the Wrangler subprocess and its remote database are replaced.
async function executionFixture(t, production = false) {
  const target = structuredClone(recoveryTarget);
  if (production) {
    target.resourceId = "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
    target.configuration.d1_databases[0].database_id = target.resourceId;
    target.configuration.d1_databases[0].database_name = "unncstudy-personal";
  }
  const git = gitMigrationFixture(t),
    f = await fixture(t, "SQLite", false, true, {
      resourceId: target.resourceId,
      sourceRevision: git.sourceRevision,
    });
  const assembly = f.assembly(),
    records = {};
  assembly.resourceIds = {
    ...f.api.productionResourceIds,
    database: target.resourceId,
    background: target.resourceId,
  };
  for (const kind of Object.keys(assembly.evidence)) {
    const evidence = {
      method:
        kind === "completeBackupRestore"
          ? "d1-export-restore"
          : kind === "permissionAudit"
            ? "review"
            : "verified",
      summary: "SYNTHETIC ONLY: local execution wiring",
    };
    const digest = await f.api.releaseDigest(
      f.api.releaseCanonicalJson(evidence),
    );
    assembly.evidence[kind] = digest;
    records[`release-reviews/evidence/${kind}/${digest}.json`] = {
      binding: {
        approvalId: assembly.approvalId,
        sourceRevision: git.sourceRevision,
        manifestHash: assembly.manifestHash,
      },
      evidence,
    };
  }
  records[`release-reviews/assembly/${assembly.approvalId}.json`] = assembly;
  const action = f.action();
  if (production) {
    process.env.UNNC_LEASE_OWNER = reviewedMigrationLeaseOwner(
      git.sourceRevision,
    );
    action.checks.push(reviewedMigrationLeaseCheck(git.sourceRevision));
  }
  action.assemblyDigest = await f.api.releaseDigest(
    f.api.releaseCanonicalJson(assembly),
  );
  records[`release-reviews/admission/${action.approvalId}.json`] = action;
  records[
    `release-reviews/admission-operations/${f.anchor().firstInstall.input.operationId}.json`
  ] = action;
  const anchor = {
    ...f.anchor(),
    approvedAt: 0,
    databaseName: target.configuration.d1_databases[0].database_name,
    action: "restore-migrations-0006-0012",
    assemblyApprovalId: assembly.approvalId,
    initialDataSnapshot: await migrationDataSnapshot(f.db),
  };
  records[`release-reviews/migration/${approvalId}.json`] = anchor;
  records[`release-reviews/deployments/${git.sourceRevision}.json`] = {
    schemaVersion: "unnc-production-bootstrap-v1",
    sourceRevision: git.sourceRevision,
    assemblyApprovalId: assembly.approvalId,
    migrationApprovalId: approvalId,
  };
  const anchorPath = "reviews/migration.json",
    files = Object.fromEntries(
      Object.entries(records).map(([key, record]) => [
        "reviews/" + key,
        Buffer.from(JSON.stringify(record)),
      ]),
    );
  files[anchorPath] = Buffer.from(JSON.stringify(anchor));
  const revision = git.commit(files);
  const review = {
    sourceRevision: git.sourceRevision,
    approvalId,
    gitReview: {
      root: git.root,
      revision,
      path: anchorPath,
      sha256: byteHash(files[anchorPath]),
    },
    records: Object.fromEntries(
      Object.keys(records).map((key) => [
        key,
        {
          revision,
          path: "reviews/" + key,
          sha256: byteHash(files["reviews/" + key]),
        },
      ]),
    ),
  };
  const configPath = path.join(git.root, "restore-config.json");
  fs.writeFileSync(configPath, JSON.stringify(target.configuration));
  const calls = [];
  const execute = async (file, args, options) => {
    assert.equal(file, process.execPath);
    assert.ok(path.isAbsolute(args[0]));
    assert.equal(
      fs.realpathSync(args[0]),
      fs.realpathSync(
        new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url),
      ),
    );
    assert.equal(args[args.indexOf("--env-file") + 1], "/dev/null");
    assert.deepEqual(
      JSON.parse(fs.readFileSync(args[args.indexOf("--config") + 1], "utf8")),
      target.configuration,
    );
    if (args[1] === "r2") {
      assert.equal(production, true, "restore must not read R2");
      assert.deepEqual(args.slice(1, 4), ["r2", "object", "get"]);
      assert.ok(args.includes("--remote") && args.includes("--pipe"));
      assert.equal(options.encoding, "buffer");
      const prefix = "unncstudy-private-originals/";
      assert.ok(args[4].startsWith(prefix));
      const key = args[4].slice(prefix.length);
      assert.ok(Object.hasOwn(records, key));
      calls.push("r2:" + key);
      return { stdout: Buffer.from(JSON.stringify(records[key])) };
    }
    assert.equal(args[1], "d1");
    assert.equal(args[3], target.configuration.d1_databases[0].database_name);
    calls.push(args[2]);
    if (args[2] === "info")
      return {
        stdout: JSON.stringify({
          uuid: target.resourceId,
          name: args[3],
        }),
      };
    assert.equal(args[2], "execute");
    assert.ok(options.signal instanceof AbortSignal);
    let remaining = args[args.indexOf("--command") + 1];
    const results = [];
    f.sqlite.exec("BEGIN IMMEDIATE");
    try {
      while (remaining.trim()) {
        const statement = f.sqlite.prepare(remaining),
          parsed = statement.sourceSQL;
        assert.ok(parsed.length > 0 && remaining.startsWith(parsed));
        assert.doesNotMatch(parsed, /^\s*;/);
        results.push({
          success: true,
          results: statement.all(),
          meta: {
            changes: Number(f.sqlite.prepare("SELECT changes() n").get().n),
          },
        });
        remaining = remaining.slice(parsed.length);
      }
      f.sqlite.exec("COMMIT");
    } catch (error) {
      f.sqlite.exec("ROLLBACK");
      throw error;
    }
    return { stdout: JSON.stringify(results) };
  };
  const input = { configPath, review, execute, now: () => 100 };
  return { ...f, git, input, anchor, calls, target, records };
}
test("real reviewed execution factory loads synthetic Git evidence, creates its own authority and migrates all seven steps through one SQLite-backed Wrangler stub", async (t) => {
  const f = await executionFixture(t);
  const execution = await loadReviewedMigrationExecution(f.input);
  assert.notEqual(execution.db, f.db);
  assert.deepEqual(execution.target, recoveryTarget);
  assert.equal(execution.sourceRevision, f.git.sourceRevision);
  assert.equal(execution.approvalId, approvalId);
  assert.equal(execution.lease, undefined);
  assert.equal(execution.assertLease, undefined);
  assert.deepEqual(
    (await execution.query("SELECT ? AS value", ["SYNTHETIC_QUERY"])).results,
    [{ value: "SYNTHETIC_QUERY" }],
  );
  const result = await migrateRestoredStage2Schema(execution);
  assert.deepEqual(
    result.receipts.map((receipt) => receipt.migrationId),
    ["0006", "0007", "0008", "0009", "0010", "0011", "0012"],
  );
  assert.equal(result.schema.complete, true);
  assert.equal(result.schema.fenceState, "closed");
  assertMigrationDataPreserved(
    f.anchor.initialDataSnapshot,
    result.preservation,
  );
  assert.equal(f.calls[0], "info");
  assert.ok(f.calls.slice(1).every((call) => call === "execute"));
  const replay = await migrateRestoredStage2Schema(execution);
  assert.deepEqual(replay.receipts, result.receipts);
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM workbench_migration_journal").get()
      .n,
    7,
  );
});
test("production binding action root rechecks the complete source evidence hash, assembly binding and requested source and returns isolated clones", async (t) => {
  const f = await executionFixture(t, true);
  const sourceCommit = f.git.sourceRevision;
  const assembly =
    f.records[
      "release-reviews/assembly/" + f.anchor.assemblyApprovalId + ".json"
    ];
  const projected = (raw) => ({ ...raw, fingerprint: migrationDigest(raw) });
  const bindings = [
    projected({ name: "DB", type: "d1", database_id: f.target.resourceId }),
    projected({ name: "ASSETS", type: "assets" }),
    projected({ name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" }),
    ...[
      "REGISTRATION_PASSWORD_HASH",
      "LOGIN_PASSWORD_HASH",
      "SESSION_SECRET",
    ].map((name) => ({ name, type: "secret_text" })),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const proposal = proposeReviewedResourceBindingDelta({
    sourceCommit,
    baseline: {
      accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
      workerName: "unncstudy-workbench",
      bindings,
      settingsBindings: structuredClone(bindings),
    },
    preservedMetadata: Object.fromEntries(
      [
        "nonBindingSettingsSha256",
        "routesSha256",
        "cronSha256",
        "assetRetentionSha256",
        "authSecretMetadataSha256",
      ].map((name) => [name, "d".repeat(64)]),
    ),
  });
  const scope = (phase) => ({
    action: "add-exact-material-r2-bindings",
    accountId: proposal.accountId,
    workerName: proposal.workerName,
    sourceCommit,
    baselineSha256: proposal.baselineSha256,
    proposalSha256: proposal.proposalSha256,
    phase,
  });
  const approvals = Object.fromEntries(
    ["candidate", "applied"].map((phase) => [
      phase,
      {
        schemaVersion: "unnc-reviewed-resource-binding-action-v1",
        ...scope(phase),
        expiresAt: 1000,
        additions: proposal.additions,
        inventoryReceiptSha256: {
          "unncstudy-private-originals": "e".repeat(64),
          "unncstudy-private-clean": "f".repeat(64),
        },
      },
    ]),
  );
  const evidence = {
    method: "verified",
    summary: "SYNTHETIC ONLY: source-bound binding actions",
    resourceBindingDelta: { proposal, approvals },
  };
  const digest = await f.api.releaseDigest(
    f.api.releaseCanonicalJson(evidence),
  );
  const record = {
    binding: {
      approvalId: assembly.approvalId,
      sourceRevision: sourceCommit,
      manifestHash: assembly.manifestHash,
    },
    evidence,
  };
  f.records["release-reviews/evidence/sourceValidation/" + digest + ".json"] =
    record;
  assembly.evidence.sourceValidation = digest;
  const assemblyDigest = await f.api.releaseDigest(
    f.api.releaseCanonicalJson(assembly),
  );
  for (const [key, value] of Object.entries(f.records))
    if (
      key.startsWith("release-reviews/admission/") ||
      key.startsWith("release-reviews/admission-operations/")
    )
      value.assemblyDigest = assemblyDigest;
  const execution = await loadReviewedMigrationExecution({
    ...f.input,
    production: true,
    review: { sourceRevision: sourceCommit },
  });
  assert.deepEqual(execution.bindingDeltaProposal, proposal);
  const first = await execution.bindingDeltaRoot.read(scope("candidate"));
  first.additions[0].bucket_name = "synthetic-unapproved-change";
  assert.deepEqual(
    await execution.bindingDeltaRoot.read(scope("candidate")),
    approvals.candidate,
  );
  assert.deepEqual(
    await execution.bindingDeltaRoot.read(scope("applied")),
    approvals.applied,
  );
  await assert.rejects(
    execution.bindingDeltaRoot.read({
      ...scope("candidate"),
      sourceCommit: "e".repeat(40),
    }),
    /migration closed/,
  );
  execution.bindingDeltaProposal.baselineSha256 = "a".repeat(64);
  assert.deepEqual(
    await execution.bindingDeltaRoot.read(scope("candidate")),
    approvals.candidate,
  );
  record.evidence.summary += " tampered without rehash";
  await assert.rejects(
    execution.bindingDeltaRoot.read(scope("candidate")),
    /migration closed/,
  );
  record.evidence.summary = evidence.summary.replace(
    " tampered without rehash",
    "",
  );
  record.binding.sourceRevision = "e".repeat(40);
  await assert.rejects(
    execution.bindingDeltaRoot.read(scope("candidate")),
    /migration closed/,
  );
  record.binding.sourceRevision = sourceCommit;
  const originalManifest = assembly.manifestHash;
  assembly.manifestHash = "a".repeat(64);
  await assert.rejects(
    execution.bindingDeltaRoot.read(scope("candidate")),
    /migration closed/,
  );
  assembly.manifestHash = originalManifest;
  assert.deepEqual(
    await execution.bindingDeltaRoot.read(scope("candidate")),
    approvals.candidate,
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM study_writer_lease").get().n,
    0,
  );
});
test("production factory reads synthetic R2 reviews and shares its inspected database with lease, while mismatched approval cannot create lease or journal rows", async (t) => {
  const f = await executionFixture(t, true),
    before = await migrationDataSnapshot(f.db);
  const input = {
    ...f.input,
    review: { sourceRevision: f.git.sourceRevision },
    production: true,
  };
  const execution = await loadReviewedMigrationExecution(input);
  assert.deepEqual(execution.target, f.target);
  assert.equal(execution.approvalId, approvalId);
  assert.equal(typeof execution.lease, "function");
  assert.equal(typeof execution.assertLease, "function");
  assertMigrationDataPreserved(before, await migrationDataSnapshot(f.db));
  assert.ok(
    f.calls.includes(
      `r2:release-reviews/deployments/${f.git.sourceRevision}.json`,
    ),
  );
  assert.ok(
    f.calls.includes(`r2:release-reviews/migration/${approvalId}.json`),
  );
  const owner = reviewedMigrationLeaseOwner(f.git.sourceRevision),
    previousOwner = process.env.UNNC_LEASE_OWNER;
  try {
    process.env.UNNC_LEASE_OWNER = owner;
    assert.equal((await execution.lease("acquire", owner)).held, true);
    assert.equal((await execution.assertLease()).held, true);
    assert.equal(
      (
        await execution.query(
          "SELECT owner FROM study_writer_lease WHERE id=?",
          ["study"],
        )
      ).results[0].owner,
      owner,
    );
    assert.equal(
      f.sqlite
        .prepare("SELECT owner FROM study_writer_lease WHERE id='study'")
        .get().owner,
      owner,
    );
    await execution.lease("release", owner);
  } finally {
    if (previousOwner === undefined) delete process.env.UNNC_LEASE_OWNER;
    else process.env.UNNC_LEASE_OWNER = previousOwner;
  }
  assertMigrationDataPreserved(before, await migrationDataSnapshot(f.db));
  const denied = await executionFixture(t, true),
    deniedBefore = await migrationDataSnapshot(denied.db);
  denied.records[
    `release-reviews/migration/${approvalId}.json`
  ].initialSchemaHash = "0".repeat(64);
  await assert.rejects(
    loadReviewedMigrationExecution({
      ...denied.input,
      review: { sourceRevision: denied.git.sourceRevision },
      production: true,
    }),
    /mismatched independent approval/,
  );
  assert.equal(
    denied.sqlite.prepare("SELECT count(*) n FROM study_writer_lease").get().n,
    0,
  );
  assert.equal(
    denied.sqlite
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='workbench_migration_journal'",
      )
      .get().n,
    0,
  );
  assertMigrationDataPreserved(
    deniedBefore,
    await migrationDataSnapshot(denied.db),
  );
});

test("reviewed migration preserves the complete old snapshot while excluding only its exact active source lease", async (t) => {
  const f = await executionFixture(t, true);
  const execution = await loadReviewedMigrationExecution({
    ...f.input,
    review: { sourceRevision: f.git.sourceRevision },
    production: true,
  });
  const owner = reviewedMigrationLeaseOwner(f.git.sourceRevision);
  assert.equal(execution.leaseOwner, owner);
  assert.equal(Object.isFrozen(execution), true);
  assert.throws(() => execution.lease("acquire", "another-run"), /closed/);
  assert.equal((await execution.lease("acquire")).held, true);
  assert.throws(
    () => assertMigrationDataPreserved(f.anchor.initialDataSnapshot, {}),
    /complete preservation/,
  );
  await execution.verifyPreservation();
  const raw = await migrationDataSnapshot(execution.db);
  assert.throws(
    () => assertMigrationDataPreserved(f.anchor.initialDataSnapshot, raw),
    /old table rows/,
  );
  const migrated = await migrateStage2Schema(execution);
  assert.equal(migrated.schema.complete, true);
  await execution.verifyPreservation();
  assert.equal((await execution.assertLease()).held, true);
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM study_writer_lease").get().n,
    1,
  );

  f.sqlite
    .prepare("INSERT INTO study_writer_lease VALUES('other',?,?)")
    .run(owner, 100000);
  await assert.rejects(execution.verifyPreservation(), /old table rows/);
  f.sqlite
    .prepare(
      "UPDATE study_writer_lease SET owner='another-run' WHERE id='other'",
    )
    .run();
  await assert.rejects(execution.verifyPreservation(), /old table rows/);
  f.sqlite.prepare("DELETE FROM study_writer_lease WHERE id='other'").run();
  f.sqlite
    .prepare("INSERT INTO study_writer_lease VALUES(NULL,?,100000)")
    .run(owner);
  const nullIdSnapshot = await migrationDataSnapshot(execution.db, {
    runningStudyLeaseOwner: owner,
  });
  assert.equal(
    nullIdSnapshot.tables.find((table) => table.name === "study_writer_lease")
      .rowCount,
    1,
    "NULL-id same-owner rows remain visible in the typed preservation snapshot",
  );
  await assert.rejects(execution.verifyPreservation(), /old table rows/);
  f.sqlite.prepare("DELETE FROM study_writer_lease WHERE id IS NULL").run();
  f.sqlite
    .prepare("UPDATE study_writer_lease SET expires_at=0 WHERE id='study'")
    .run();
  await assert.rejects(execution.verifyPreservation(), /租约已失效/);
  f.sqlite
    .prepare(
      "UPDATE study_writer_lease SET expires_at=100000.5 WHERE id='study'",
    )
    .run();
  await assert.rejects(execution.verifyPreservation(), /migration closed/);
  f.sqlite
    .prepare("UPDATE study_writer_lease SET expires_at=100000 WHERE id='study'")
    .run();
  f.sqlite
    .prepare(
      "UPDATE workbench_snapshot SET payload='{}' WHERE id='synthetic-private'",
    )
    .run();
  await assert.rejects(execution.verifyPreservation(), /old table rows/);
});

test("migration lease predicate excludes only the approved source's study row", () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec(
      "CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
    );
    const sourceRevision = "a".repeat(40);
    const check = reviewedMigrationLeaseCheck(sourceRevision);
    assert.deepEqual(check.bindings, ["publish-" + sourceRevision]);
    const value = () =>
      Object.values(sqlite.prepare(check.sql).get(...check.bindings))[0];
    assert.equal(value(), 1);
    sqlite
      .prepare("INSERT INTO study_writer_lease VALUES('study',?,100000)")
      .run(reviewedMigrationLeaseOwner(sourceRevision));
    assert.equal(value(), 1);
    sqlite
      .prepare("INSERT INTO study_writer_lease VALUES(NULL,?,100000)")
      .run(reviewedMigrationLeaseOwner(sourceRevision));
    assert.equal(value(), 0, "NULL-id same-owner rows cannot be excluded");
    sqlite.exec("DELETE FROM study_writer_lease WHERE id IS NULL");
    assert.equal(value(), 1);
    sqlite.exec(
      "INSERT INTO study_writer_lease VALUES('another','foreign-run',100000)",
    );
    assert.equal(value(), 0);
    sqlite.exec(
      "DELETE FROM study_writer_lease WHERE id='another';UPDATE study_writer_lease SET owner='foreign-run'",
    );
    assert.equal(value(), 0);
    for (const invalid of [
      undefined,
      approvalId,
      "A".repeat(40),
      "a".repeat(39),
    ])
      assert.throws(() => reviewedMigrationLeaseOwner(invalid), /unavailable/);
  } finally {
    sqlite.close();
  }
});

test("production initialization requires the reviewed source's exact lease predicate before any write", async (t) => {
  const f = await executionFixture(t, true);
  const action =
    f.records["release-reviews/admission/synthetic-initialize.json"];
  action.checks[action.checks.length - 1] = reviewedMigrationLeaseCheck(
    "e".repeat(40),
  );
  await assert.rejects(
    loadReviewedMigrationExecution({
      ...f.input,
      review: { sourceRevision: f.git.sourceRevision },
      production: true,
    }),
    /migration closed/,
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM study_writer_lease").get().n,
    0,
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='workbench_migration_journal'",
      )
      .get().n,
    0,
  );
});
test("production factory rejects missing or mismatched workflow owners and a nonzero lease baseline without writing", async (t) => {
  const f = await executionFixture(t, true);
  const input = {
    ...f.input,
    review: { sourceRevision: f.git.sourceRevision },
    production: true,
  };
  const changes = f.sqlite.prepare("SELECT total_changes() n").get().n;
  const owner = reviewedMigrationLeaseOwner(f.git.sourceRevision);
  for (const wrongOwner of [
    undefined,
    "publish-123-1",
    "publish-" + "e".repeat(40),
  ]) {
    if (wrongOwner === undefined) delete process.env.UNNC_LEASE_OWNER;
    else process.env.UNNC_LEASE_OWNER = wrongOwner;
    await assert.rejects(
      loadReviewedMigrationExecution(input),
      /migration closed/,
    );
    assert.equal(f.sqlite.prepare("SELECT total_changes() n").get().n, changes);
  }
  process.env.UNNC_LEASE_OWNER = owner;
  const key = `release-reviews/migration/${approvalId}.json`;
  f.records[key] = structuredClone(f.records[key]);
  f.records[key].initialDataSnapshot.tables.find(
    (table) => table.name === "study_writer_lease",
  ).rowCount = 1;
  await assert.rejects(
    loadReviewedMigrationExecution(input),
    /migration closed/,
  );
  assert.equal(f.sqlite.prepare("SELECT total_changes() n").get().n, changes);
});
test("production factory refuses missing, invalid or mismatched deployment migration approval bindings before any D1 write", async (t) => {
  const f = await executionFixture(t, true),
    deploymentKey = `release-reviews/deployments/${f.git.sourceRevision}.json`,
    migrationKey = `release-reviews/migration/${approvalId}.json`,
    deployment = structuredClone(f.records[deploymentKey]),
    migration = structuredClone(f.records[migrationKey]),
    before = await migrationDataSnapshot(f.db),
    changes = f.sqlite.prepare("SELECT total_changes() n").get().n;
  for (const [risk, mutate, expected = /migration closed/] of [
    ["missing migration approval", (d) => delete d.migrationApprovalId],
    [
      "invalid migration locator",
      (d) => (d.migrationApprovalId = "../unreviewed"),
      /Production review records unavailable; admission closed/,
    ],
    ["deployment source mismatch", (d) => (d.sourceRevision = "b".repeat(40))],
    [
      "migration record approval mismatch",
      (_, m) => (m.approvalId = "another-migration"),
    ],
  ]) {
    f.records[deploymentKey] = structuredClone(deployment);
    f.records[migrationKey] = structuredClone(migration);
    mutate(f.records[deploymentKey], f.records[migrationKey]);
    await assert.rejects(
      loadReviewedMigrationExecution({
        ...f.input,
        review: { sourceRevision: f.git.sourceRevision },
        production: true,
      }),
      expected,
      risk,
    );
    assert.equal(
      f.sqlite.prepare("SELECT total_changes() n").get().n,
      changes,
      risk,
    );
    assert.equal(
      f.sqlite.prepare("SELECT count(*) n FROM study_writer_lease").get().n,
      0,
      risk,
    );
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT count(*) n FROM sqlite_schema WHERE name='workbench_migration_journal'",
        )
        .get().n,
      0,
      risk,
    );
    assertMigrationDataPreserved(before, await migrationDataSnapshot(f.db));
  }
});
test("reviewed execution factory rejects wrong targets, evidence hashes and expired authority without creating a journal or changing private rows", async (t) => {
  const f = await executionFixture(t),
    before = await migrationDataSnapshot(f.db);
  const invalidConfig = path.join(f.git.root, "wrong-target.json");
  fs.writeFileSync(
    invalidConfig,
    JSON.stringify({
      ...recoveryTarget.configuration,
      d1_databases: [
        {
          ...recoveryTarget.configuration.d1_databases[0],
          database_id: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
        },
      ],
    }),
  );
  await assert.rejects(
    loadReviewedMigrationExecution({ ...f.input, configPath: invalidConfig }),
    /recovery-only/,
  );
  assert.equal(f.calls.length, 0);
  const review = structuredClone(f.input.review),
    key = Object.keys(review.records)[0];
  review.records[key].sha256 = "0".repeat(64);
  await assert.rejects(
    loadReviewedMigrationExecution({ ...f.input, review }),
    /release closed/,
  );
  await assert.rejects(
    loadReviewedMigrationExecution({ ...f.input, now: () => 1000 }),
    /admission closed|migration closed/,
  );
  assert.ok(
    !f.sqlite
      .prepare(
        "SELECT name FROM sqlite_schema WHERE name='workbench_migration_journal'",
      )
      .get(),
  );
  assertMigrationDataPreserved(before, await migrationDataSnapshot(f.db));
});
test("the actual restore CLI handler rejects extra or production actions before execution and uses the genuine factory for all seven migrations", async (t) => {
  const f = await executionFixture(t),
    descriptor = path.join(f.git.root, "review-descriptor.json");
  fs.writeFileSync(descriptor, JSON.stringify(f.input.review));
  for (const args of [
    [],
    ["production-stage2", f.input.configPath, descriptor],
    ["restore-stage2", f.input.configPath, descriptor, "--yes"],
  ])
    await assert.rejects(
      runReviewedMigrationExecution(args, f.input),
      /migration closed/,
    );
  assert.equal(f.calls.length, 0);
  const result = await runReviewedMigrationExecution(
    ["restore-stage2", f.input.configPath, descriptor],
    { execute: f.input.execute, now: f.input.now, production: true },
  );
  assert.deepEqual(
    result.receipts.map((receipt) => receipt.migrationId),
    ["0006", "0007", "0008", "0009", "0010", "0011", "0012"],
  );
  assert.equal(result.schema.complete, true);
  assertMigrationDataPreserved(
    f.anchor.initialDataSnapshot,
    result.preservation,
  );
  assert.ok(!JSON.stringify(result).includes("SYNTHETIC_HASH_ONLY"));
});
test("fixed Git migration blobs ignore changed worktree files and reject wrong hashes, missing objects and non-commit OIDs without fallback", async (t) => {
  const g = gitMigrationFixture(t);
  for (const [name, bytes] of Object.entries(g.files)) {
    fs.writeFileSync(path.join(g.root, name), "SYNTHETIC_UNREVIEWED_DISK_SQL");
    assert.deepEqual(
      await reviewedGitBlob(g.root, g.sourceRevision, name, byteHash(bytes)),
      bytes,
    );
    fs.writeFileSync(path.join(g.root, name), bytes);
    for (const [revision, filename, hash] of [
      [g.sourceRevision, name, "0".repeat(64)],
      ["0".repeat(40), name, byteHash(bytes)],
      [g.sourceRevision, "missing.sql", byteHash(bytes)],
      [g.git("rev-parse", "HEAD^{tree}"), name, byteHash(bytes)],
      [g.git("rev-parse", "HEAD:" + name), name, byteHash(bytes)],
    ])
      await assert.rejects(
        reviewedGitBlob(g.root, revision, filename, hash),
        /release closed/,
      );
  }
});
test("fixed Git restore review binds target and two-hour window on every write and parses all seven reviewed SQL objects (0006-0012) without disk rereads", async (t) => {
  const g = gitMigrationFixture(t),
    events = [];
  let raw;
  const f = await fixture(t, "SQLite", false, true, {
    resourceId: recoveryTarget.resourceId,
    sourceRevision: g.sourceRevision,
    wrap: async (db) => {
      raw = db;
      return createRestoreMigrationDatabase({
        target: recoveryTarget,
        request: localRecoveryRequest(db, events),
      });
    },
  });
  const anchor = {
    ...f.anchor(),
    approvedAt: 0,
    databaseName: recoveryTarget.configuration.d1_databases[0].database_name,
    action: "restore-migrations-0006-0012",
    initialDataSnapshot: await migrationDataSnapshot(f.db),
  };
  const reviewPath = "reviews/restore-migrations.json";
  const review = (change = {}) => {
    const bytes = Buffer.from(JSON.stringify({ ...anchor, ...change }));
    return {
      root: g.root,
      revision: g.commit({ [reviewPath]: bytes }),
      path: reviewPath,
      sha256: byteHash(bytes),
    };
  };
  let now = 100;
  const input = {
    target: recoveryTarget,
    db: f.db,
    resourceId: recoveryTarget.resourceId,
    sourceRevision: g.sourceRevision,
    approvalId,
    closedFence: f.closedFence,
    firstInstall: f.firstInstall,
    now: () => now,
  };
  const before = events.length;
  for (const change of [
    { approvalId: "another-approval" },
    { resourceId },
    { databaseName: "unncstudy-personal" },
    { action: "production-migrations" },
    { approvedAt: 101 },
    { expiresAt: 100 },
    { expiresAt: 7_200_001 },
  ])
    await assert.rejects(
      migrateRestoredStage2Schema({ ...input, gitReview: review(change) }),
      /recovery target/,
    );
  const gitReview = review();
  assert.notEqual(gitReview.revision, g.sourceRevision);
  await assert.rejects(
    migrateRestoredStage2Schema({
      ...input,
      gitReview: { ...gitReview, sha256: "0".repeat(64) },
    }),
    /release closed/,
  );
  assert.equal(events.length, before);
  const readFile = fs.readFileSync;
  const migrationPaths = new Set(
    reviewedMigrationSteps().map(
      (step) => new URL("../" + step.path, import.meta.url).pathname,
    ),
  );
  t.mock.method(fs, "readFileSync", (filename, ...args) => {
    const name = filename instanceof URL ? filename.pathname : String(filename);
    assert.ok(
      !migrationPaths.has(name),
      "reviewed SQL must come from Git bytes",
    );
    return readFile(filename, ...args);
  });
  const completed = await migrateRestoredStage2Schema({ ...input, gitReview });
  assert.deepEqual(
    completed.receipts.map((row) => row.migrationId),
    ["0006", "0007", "0008", "0009", "0010", "0011", "0012"],
  );
  assertMigrationDataPreserved(
    anchor.initialDataSnapshot,
    completed.preservation,
  );
  assert.equal(completed.schema.complete, true);
  assert.equal(completed.schema.fenceState, "closed");
  t.mock.restoreAll();
  const expiresDuringRun = await fixture(t, "SQLite", false, true, {
    resourceId: recoveryTarget.resourceId,
    sourceRevision: g.sourceRevision,
    wrap: async (db) => {
      raw = db;
      return createRestoreMigrationDatabase({
        target: recoveryTarget,
        request: localRecoveryRequest(db, events),
      });
    },
  });
  assert.deepEqual(expiresDuringRun.anchor(), f.anchor());
  let expired = false;
  expiresDuringRun.afterBatch(async () => {
    if (
      !expired &&
      (await migrationCatalog(raw)).some(
        (row) => row.name === "workbench_migration_journal",
      ) &&
      (
        await raw
          .prepare("SELECT count(*) n FROM workbench_migration_journal")
          .first()
      ).n === 1
    ) {
      expired = true;
      now = anchor.expiresAt;
    }
  });
  await assert.rejects(
    migrateRestoredStage2Schema({
      ...input,
      db: expiresDuringRun.db,
      closedFence: expiresDuringRun.closedFence,
      firstInstall: expiresDuringRun.firstInstall,
      gitReview,
    }),
    /recovery target/,
  );
  assert.equal(expired, true);
  assert.equal(
    (
      await raw
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    1,
  );
});
test("local SQL comparison CLI reports complete preserved old tables without bodies and refuses a production target", async (t) => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-sql-comparison-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const config = path.join(directory, "restore-config.json");
  const files = ["source.sql", "before.sql", "after.sql"].map((name) =>
    path.join(directory, name),
  );
  const sql =
    "CREATE TABLE study_writer_lease(id TEXT,owner TEXT,expires_at INTEGER);INSERT INTO study_writer_lease VALUES('writer','expired-owner',1);CREATE TABLE old_data(value);INSERT INTO old_data VALUES('SYNTHETIC_PRIVATE_BODY'),(NULL),(x'0061'),('duplicate'),('duplicate');";
  fs.writeFileSync(config, JSON.stringify(recoveryTarget.configuration), {
    mode: 0o600,
  });
  for (const [i, file] of files.entries())
    fs.writeFileSync(
      file,
      sql + (i === 2 ? "CREATE TABLE additive_new(value);" : ""),
      { mode: 0o600 },
    );
  const cli = new URL("../scripts/migrate-cloud.mjs", import.meta.url).pathname;
  const result = spawnSync(
    process.execPath,
    [cli, "compare-restored-sql", config, ...files],
    { env: {}, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes("SYNTHETIC_PRIVATE_BODY"));
  const report = JSON.parse(result.stdout);
  assert.equal(report.declaredTarget.resourceId, recoveryTarget.resourceId);
  assert.equal(report.snapshots.length, 3);
  assert.equal(
    report.snapshots[0].snapshot.tables.find((row) => row.name === "old_data")
      .rowCount,
    5,
  );
  assert.ok(
    report.snapshots[2].snapshot.tables.some(
      (row) => row.name === "additive_new",
    ),
  );
  const wrong = { ...recoveryTarget, resourceId };
  await assert.rejects(
    compareRestoredSqlSnapshots({
      target: wrong,
      files: ["missing-source.sql", "missing-restore.sql"],
    }),
    /recovery-only/,
  );
  fs.writeFileSync(
    config,
    JSON.stringify({
      ...recoveryTarget.configuration,
      d1_databases: [
        {
          ...recoveryTarget.configuration.d1_databases[0],
          database_id: resourceId,
        },
      ],
    }),
  );
  const refused = spawnSync(
    process.execPath,
    [cli, "compare-restored-sql", config, ...files],
    { env: {}, encoding: "utf8" },
  );
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, "");
});
// Only this stub executes SQL, in disposable SQLite; Wrangler is never launched.
function wranglerRequestFixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const calls = [];
  let native = {
      uuid: recoveryTarget.resourceId,
      name: recoveryTarget.configuration.d1_databases[0].database_name,
    },
    rows = [{ success: true, results: [{ n: 1 }] }],
    failure,
    output;
  const execute = async (file, args, options) => {
    assert.equal(file, process.execPath);
    assert.ok(path.isAbsolute(args[0]));
    assert.equal(
      fs.realpathSync(args[0]),
      fs.realpathSync(
        new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url),
      ),
    );
    assert.ok(options.signal instanceof AbortSignal);
    assert.notEqual(options.shell, true);
    const configPath = args[args.indexOf("--config") + 1];
    assert.deepEqual(
      JSON.parse(fs.readFileSync(configPath, "utf8")),
      recoveryTarget.configuration,
    );
    assert.equal(fs.statSync(configPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(configPath)).mode & 0o777, 0o700);
    assert.equal(args[args.indexOf("--env-file") + 1], "/dev/null");
    assert.ok(args.includes("--json"));
    assert.ok(!args.includes("--file"));
    const index = args.indexOf("d1"),
      command = args[args.indexOf("--command") + 1];
    assert.equal(
      args[index + 2],
      recoveryTarget.configuration.d1_databases[0].database_name,
    );
    calls.push({ verb: args[index + 1], command, configPath });
    if (args[index + 1] === "info")
      return { stdout: Buffer.from(JSON.stringify(native)) };
    assert.equal(args[index + 1], "execute");
    assert.ok(args.includes("--remote"));
    if (failure) throw failure;
    sql.exec("BEGIN IMMEDIATE");
    try {
      sql.exec(command);
      sql.exec("COMMIT");
    } catch {
      sql.exec("ROLLBACK");
      throw Object.assign(new Error("SYNTHETIC_PRIVATE_SQL_ERROR"), {
        stderr: "SYNTHETIC_PRIVATE_STDERR",
      });
    }
    return { stdout: output ?? JSON.stringify(rows) };
  };
  return {
    calls,
    sql,
    execute,
    request: () =>
      createWranglerMigrationRequest({
        target: recoveryTarget,
        execute,
      }),
    native: (value) => {
      native = value;
    },
    rows: (value) => {
      rows = value;
    },
    failure: (value) => {
      failure = value;
    },
    output: (value) => {
      output = value;
    },
  };
}
const requestOptions = (method, body) => ({
  method,
  redirect: "error",
  signal: new AbortController().signal,
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const recoveryEndpoint = `https://api.cloudflare.com/client/v4/accounts/${recoveryTarget.configuration.account_id}/d1/database/${recoveryTarget.resourceId}`;
const closedTransport = (error) => {
  assert.match(error.message, /target mismatch|migration closed/);
  assert.ok(!error.message.includes("SYNTHETIC_PRIVATE"));
  assert.equal(error.cause, undefined);
  return true;
};
test("Wrangler OAuth request stub uses only exact restore info/query commands and refuses selectors before executing a child", async (t) => {
  const f = wranglerRequestFixture(t);
  assert.throws(
    () =>
      createWranglerMigrationRequest({
        target: { ...recoveryTarget, resourceId },
        execute: f.execute,
      }),
    /recovery-only/,
  );
  assert.equal(f.calls.length, 0);
  const request = f.request();
  const info = await request(recoveryEndpoint, requestOptions("GET"));
  assert.deepEqual((await info.json()).result, {
    uuid: recoveryTarget.resourceId,
    name: recoveryTarget.configuration.d1_databases[0].database_name,
  });
  const response = await request(
    recoveryEndpoint + "/query",
    requestOptions("POST", {
      batch: [{ sql: "SELECT ? AS n", params: [1] }],
    }),
  );
  assert.deepEqual((await response.json()).result, [
    { success: true, results: [{ n: 1 }] },
  ]);
  assert.deepEqual(
    f.calls.map((call) => call.verb),
    ["info", "execute"],
  );
  for (const [url, method] of [
    [recoveryEndpoint.replace(recoveryTarget.resourceId, resourceId), "GET"],
    [recoveryEndpoint + "/query", "GET"],
    [recoveryEndpoint, "DELETE"],
  ])
    await assert.rejects(request(url, requestOptions(method)), closedTransport);
  await assert.rejects(
    request(recoveryEndpoint, {
      ...requestOptions("GET"),
      signal: AbortSignal.abort(),
    }),
    closedTransport,
  );
  assert.equal(f.calls.length, 2);
  const mutable = structuredClone(recoveryTarget);
  const pinned = createWranglerMigrationRequest({
    target: mutable,
    execute: f.execute,
  });
  mutable.configuration.d1_databases[0].database_id =
    "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
  const stillApproved = await pinned(recoveryEndpoint, requestOptions("GET"));
  assert.equal(
    (await stillApproved.json()).result.uuid,
    recoveryTarget.resourceId,
  );
  assert.equal(f.calls.length, 3);
  const cwd = process.cwd(),
    differentCwd = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-command-cwd-"));
  try {
    process.chdir(differentCwd);
    const elsewhere = await request(recoveryEndpoint, requestOptions("GET"));
    assert.equal(
      (await elsewhere.json()).result.uuid,
      recoveryTarget.resourceId,
    );
  } finally {
    process.chdir(cwd);
    fs.rmSync(differentCwd, { recursive: true, force: true });
  }
  assert.equal(f.calls.length, 4);
  assert.ok(
    f.calls.every((call) => !fs.existsSync(path.dirname(call.configPath))),
  );
});
test("SQLite parses exactly one command per real 0006-0012 definition, including complete BEGIN END triggers, without empty separators", async (t) => {
  const f = await fixture(t),
    steps = reviewedMigrationSteps();
  assert.deepEqual(
    steps.map((step) => step.id),
    ["0006", "0007", "0008", "0009", "0010", "0011", "0012"],
  );
  const batch = steps.flatMap((step) =>
    step.definitions.map(({ sql }) => ({ sql, params: [] })),
  );
  assert.ok(
    batch.some(({ sql }) =>
      /^CREATE TRIGGER\b[\s\S]*\bBEGIN\b[\s\S]*\bEND;/.test(sql),
    ),
  );
  let suffix = migrationCommand(batch),
    count = 0;
  while (suffix.trim()) {
    const statement = f.sqlite.prepare(suffix),
      parsed = statement.sourceSQL;
    assert.ok(parsed.length > 0 && suffix.startsWith(parsed));
    assert.doesNotMatch(
      parsed,
      /^\s*;/,
      "SQLite skipped an empty SQL separator",
    );
    statement.run();
    suffix = suffix.slice(parsed.length);
    count++;
  }
  assert.equal(count, batch.length);
  const catalog = await migrationCatalog(f.db);
  for (const step of steps)
    for (const definition of step.definitions)
      assert.ok(catalog.some((row) => row.name === definition.name));
});
test("one Wrangler command retains guards, DDL and exact bound receipt bytes; invalid bindings/results and failed tail guards close without raw child errors", async (t) => {
  const f = wranglerRequestFixture(t),
    request = f.request(),
    db = await createReviewedMigrationDatabase({
      target: recoveryTarget,
      request,
    });
  const value = "SYNTHETIC_'?雪\0",
    hash = "a".repeat(64);
  f.rows(Array.from({ length: 4 }, () => ({ success: true, results: [] })));
  await db.batch([
    db
      .prepare("SELECT CASE WHEN ?=? THEN 1 ELSE json('guard-failed') END")
      .bind(hash, hash),
    db
      .prepare(
        "SELECT ? AS [null?], ? AS `number?`, '?' AS literal, 'it''s ?' AS escaped /* ? */ -- ?\n",
      )
      .bind(null, -2.5),
    db.prepare("CREATE TABLE synthetic_receipt(value TEXT,hash TEXT)"),
    db.prepare("INSERT INTO synthetic_receipt VALUES(?,?)").bind(value, hash),
  ]);
  assert.equal(f.calls.length, 2);
  const command = f.calls[1].command;
  assert.ok(command.indexOf("guard-failed") < command.indexOf("CREATE TABLE"));
  assert.ok(command.indexOf("CREATE TABLE") < command.indexOf("INSERT INTO"));
  assert.ok(
    command.includes(
      "CAST(X'" + Buffer.from(value).toString("hex") + "' AS TEXT)",
    ),
  );
  assert.deepEqual(
    { ...f.sql.prepare("SELECT * FROM synthetic_receipt").get() },
    { value, hash },
  );
  const before = f.calls.length;
  for (const item of [
    { sql: "SELECT ?", params: [] },
    { sql: "SELECT ?", params: [1, 2] },
    { sql: "SELECT ?1", params: [1] },
    { sql: "SELECT :name", params: [] },
    { sql: "SELECT @name", params: [] },
    { sql: "SELECT $name", params: [] },
  ])
    await assert.rejects(
      request(
        recoveryEndpoint + "/query",
        requestOptions("POST", { batch: [item] }),
      ),
      closedTransport,
    );
  assert.equal(f.calls.length, before);
  await assert.rejects(
    db.batch([
      db.prepare("CREATE TABLE synthetic_rolled_back(value)"),
      db.prepare("INSERT INTO synthetic_rolled_back VALUES(1)"),
      db.prepare("SELECT json('tail-guard-failed')"),
    ]),
    closedTransport,
  );
  assert.equal(f.calls.length, before + 1);
  assert.equal(
    f.sql
      .prepare(
        "SELECT name FROM sqlite_schema WHERE name='synthetic_rolled_back'",
      )
      .get(),
    undefined,
  );
  for (const rows of [
    null,
    [],
    [{ success: false, results: [] }],
    [{ success: true, results: {} }],
  ]) {
    f.rows(rows);
    await assert.rejects(db.prepare("SELECT 1").all(), closedTransport);
  }
  f.output("SYNTHETIC_PRIVATE_BAD_JSON");
  await assert.rejects(db.prepare("SELECT 1").all(), closedTransport);
  f.output(undefined);
  f.failure(
    Object.assign(new Error("SYNTHETIC_PRIVATE_ERROR"), {
      stdout: "SYNTHETIC_PRIVATE_BODY",
    }),
  );
  await assert.rejects(db.prepare("SELECT 1").all(), closedTransport);
  f.native({ uuid: resourceId, name: "wrong-name" });
  await assert.rejects(
    createReviewedMigrationDatabase({ target: recoveryTarget, request }),
    closedTransport,
  );
  assert.ok(
    f.calls.every((call) => !fs.existsSync(path.dirname(call.configPath))),
  );
});

function localRecoveryRequest(db, events) {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${recoveryTarget.configuration.account_id}/d1/database/${recoveryTarget.resourceId}`;
  return async (url, options) => {
    assert.ok(
      !Object.keys(options.headers).some((key) => /authorization/i.test(key)),
    );
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    events.push({ url, method: options.method });
    if (options.method === "GET") {
      assert.equal(url, endpoint);
      return {
        ok: true,
        json: async () => ({
          success: true,
          result: {
            uuid: recoveryTarget.resourceId,
            name: recoveryTarget.configuration.d1_databases[0].database_name,
          },
        }),
      };
    }
    assert.equal(url, endpoint + "/query");
    const body = JSON.parse(options.body);
    assert.deepEqual(Object.keys(body), ["batch"]);
    const result = await db.batch(
      body.batch.map(({ sql, params }) => db.prepare(sql).bind(...params)),
    );
    return {
      ok: true,
      json: async () => JSON.parse(JSON.stringify({ success: true, result })),
    };
  };
}
test("recovery transport uses a fixed native target and one atomic batch, rejecting bare DBs, wrong identity and foreign statements", async (t) => {
  const f = await fixture(t);
  const events = [];
  const request = localRecoveryRequest(f.db, events);
  for (const invalid of [
    undefined,
    {},
    { target: recoveryTarget },
    { target: { ...recoveryTarget, resourceId }, request },
  ])
    await assert.rejects(
      createRestoreMigrationDatabase(invalid),
      /recovery-only|recovery target/,
    );
  assert.equal(events.length, 0);
  for (const result of [null, { uuid: resourceId, name: "unncstudy-personal" }])
    await assert.rejects(
      createRestoreMigrationDatabase({
        target: recoveryTarget,
        request: async () => ({
          ok: true,
          json: async () => ({ success: true, result }),
        }),
      }),
      /recovery target/,
    );
  const db = await createRestoreMigrationDatabase({
    target: recoveryTarget,
    request,
  });
  const count = events.length;
  await assert.rejects(db.batch([f.db.prepare("SELECT 1")]), /recovery target/);
  await assert.rejects(
    migrateRestoredStage2Schema({ target: recoveryTarget, db: f.db }),
    /recovery target/,
  );
  await assert.rejects(
    migrateRestoredStage2Schema({
      target: recoveryTarget,
      db: { ...db },
      resourceId: recoveryTarget.resourceId,
    }),
    /recovery target/,
  );
  await assert.rejects(
    migrateRestoredStage2Schema({ target: recoveryTarget, db, resourceId }),
    /recovery target/,
  );
  assert.equal(events.length, count);
  await assert.rejects(
    db.batch([
      db.prepare("CREATE TABLE synthetic_atomic_probe(value)"),
      db.prepare("INSERT INTO synthetic_atomic_probe VALUES(1)"),
      db.prepare("SELECT json('synthetic-atomic-failure')"),
    ]),
  );
  assert.equal(events.length, count + 1);
  assert.ok(
    !(await migrationCatalog(db)).some(
      (row) => row.name === "synthetic_atomic_probe",
    ),
  );
  // Guard installation needs this stable facade to be mutable. The restore
  // capability still rejects replaced methods on the same branded object.
  const observed = events.length;
  for (const key of ["prepare", "batch"]) {
    const original = db[key];
    db[key] = f.db[key];
    await assert.rejects(
      migrateRestoredStage2Schema({
        target: recoveryTarget,
        db,
        resourceId: recoveryTarget.resourceId,
      }),
      /recovery target/,
    );
    db[key] = original;
  }
  assert.equal(events.length, observed);
});
test("recovery route preserves copied lease without lease checks and resumes the approved real first-install runner after a hash-read interruption", async (t) => {
  const events = [];
  let raw,
    interrupt = false;
  const f = await fixture(t, "SQLite", false, true, {
    resourceId: recoveryTarget.resourceId,
    wrap: async (db) => {
      raw = db;
      const request = localRecoveryRequest(db, events);
      return createRestoreMigrationDatabase({
        target: recoveryTarget,
        request: async (url, options) => {
          if (
            interrupt &&
            options.method === "POST" &&
            options.body.includes("json_group_array(json_array(")
          ) {
            const catalog = await migrationCatalog(raw);
            if (
              catalog.some(
                (row) => row.name === "workbench_migration_journal",
              ) &&
              (
                await raw
                  .prepare("SELECT count(*) n FROM workbench_migration_journal")
                  .first()
              ).n === 3
            ) {
              interrupt = false;
              throw Error("SYNTHETIC_RECOVERY_HASH_READ_INTERRUPTED");
            }
          }
          return request(url, options);
        },
      });
    },
  });
  await f.db
    .prepare(
      "INSERT INTO study_writer_lease VALUES('writer','expired-other-owner',1)",
    )
    .run();
  f.changeAnchor({
    ...f.anchor(),
    initialDataSnapshot: await migrationDataSnapshot(f.db),
  });
  const input = {
    target: recoveryTarget,
    db: f.db,
    resourceId: recoveryTarget.resourceId,
    sourceRevision,
    approvalId,
    approvalRoot: f.approvalRoot,
    closedFence: f.closedFence,
    firstInstall: f.firstInstall,
    now: () => 100,
  };
  interrupt = true;
  await assert.rejects(
    migrateRestoredStage2Schema(input),
    /HASH_READ_INTERRUPTED/,
  );
  assert.equal(
    (
      await raw
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    3,
  );
  assert.ok(
    !(await migrationCatalog(f.db)).some(
      (row) => row.name === "release_maintenance",
    ),
  );
  const beforeReplay = events.length;
  const completed = await migrateRestoredStage2Schema(input);
  assert.equal(completed.receipts.length, 7);
  assert.equal(completed.schema.complete, true);
  assert.equal(completed.schema.fenceState, "closed");
  const initialized = await f.firstInstall.prepare(f.anchor().firstInstall);
  assert.deepEqual(await initialized.read(), initialized.snapshot);
  const persisted = await f.db
    .prepare("SELECT receipt FROM release_maintenance WHERE singleton=1")
    .first();
  assert.deepEqual(JSON.parse(persisted.receipt), initialized.receipt);
  assertMigrationDataPreserved(
    f.anchor().initialDataSnapshot,
    completed.preservation,
  );
  assert.deepEqual(
    await f.db.prepare("SELECT * FROM study_writer_lease").first(),
    { id: "writer", owner: "expired-other-owner", expires_at: 1 },
  );
  assert.ok(
    !events.slice(beforeReplay).some((event) => event.method === "GET"),
  );
  const replay = await migrateRestoredStage2Schema(input);
  assert.deepEqual(replay.receipts, completed.receipts);
  assert.equal(
    (
      await raw
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    7,
  );
});
test("preservation permits data churn only in five ephemeral auth tables while retaining their schemas", async (t) => {
  const f = await fixture(t);
  const snapshot = await migrationDataSnapshot(f.db);
  for (const name of [
    "auth_rate_limits",
    "auth_form_tokens",
    "auth_sessions",
    "login_attempts",
    "auth_password_reset_tokens",
  ]) {
    const changedData = structuredClone(snapshot);
    const table = changedData.tables.find((row) => row.name === name);
    assert.ok(table, name);
    table.rowCount++;
    table.contentHash = migrationDigest({ name, changedData: true });
    assert.doesNotThrow(
      () => assertMigrationDataPreserved(snapshot, changedData),
      name,
    );

    const changedSchema = structuredClone(snapshot);
    changedSchema.tables.find((row) => row.name === name).schemaHash =
      migrationDigest({ name, changedSchema: true });
    assert.throws(
      () => assertMigrationDataPreserved(snapshot, changedSchema),
      /old table/,
      name,
    );
  }
  for (const name of [
    "workbench_snapshot",
    "auth_users",
    "auth_revoked_legacy",
  ]) {
    const changedData = structuredClone(snapshot);
    const table = changedData.tables.find((row) => row.name === name);
    assert.ok(table, name);
    table.rowCount++;
    table.contentHash = migrationDigest({ name, changedData: true });
    assert.throws(
      () => assertMigrationDataPreserved(snapshot, changedData),
      /old table/,
      name,
    );
  }
});
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: complete old-table hashes retain lease, duplicates and storage types across registered migrations`, async (t) => {
    const f = await fixture(t, runtime);
    const ordinary =
      runtime === "SQLite" ? "_cf_application_data" : "application_data";
    for (const sql of [
      "INSERT INTO study_writer_lease VALUES('writer','old-owner',1)",
      `CREATE TABLE ${ordinary}(value)`,
      "CREATE TABLE typed_cells(value, generated TEXT GENERATED ALWAYS AS (typeof(value)) VIRTUAL)",
      "CREATE INDEX typed_lookup ON typed_cells(value)",
      "CREATE VIEW typed_view AS SELECT * FROM typed_cells",
      "CREATE TRIGGER typed_guard BEFORE DELETE ON typed_cells BEGIN SELECT RAISE(ABORT,'keep old cells'); END",
      "INSERT INTO typed_cells(value) VALUES(NULL),(''),(x''),(9007199254740993),(9007199254740994),(1.0000000000000002),(1.0000000000000004),('duplicate'),('duplicate'),(x'0061')",
      `INSERT INTO ${ordinary} VALUES('included')`,
    ])
      await f.db.prepare(sql).run();
    await f.db
      .prepare("INSERT INTO typed_cells(value) VALUES(?)")
      .bind("a\u0000b")
      .run();
    const before = await migrationDataSnapshot(f.db);
    assert.ok(before.tables.some((row) => row.name === "study_writer_lease"));
    assert.ok(before.tables.some((row) => row.name === ordinary));
    assert.equal(
      before.tables.find((row) => row.name === "typed_cells").rowCount,
      11,
    );
    assert.equal(
      before.objects.filter((row) => row.name.startsWith("typed_")).length,
      4,
    );
    const catalog = await migrationCatalog(f.db);
    f.changeAnchor({
      ...f.anchor(),
      initialCatalog: catalog,
      initialSchemaHash: migrationSchemaHash(catalog),
    });
    const runner = f.runner();
    for (const step of reviewedMigrationSteps())
      await runner.applyNext(step.id);
    const after = await migrationDataSnapshot(f.db);
    assertMigrationDataPreserved(before, after);
    assert.ok(after.tables.length > before.tables.length);
    assert.notEqual(before.schemaHash, after.schemaHash);
    await f.db
      .prepare("UPDATE study_writer_lease SET owner='changed-owner'")
      .run();
    const changed = await migrationDataSnapshot(f.db);
    assert.throws(
      () => assertMigrationDataPreserved(before, changed),
      /old table/,
    );
  });
}
test("preservation hashes distinguish NULL, storage type, full integers, close reals, text bytes and duplicate count", async (t) => {
  const f = await fixture(t);
  await f.db.prepare("CREATE TABLE hash_probe(value)").run();
  for (const [left, right] of [
    ["NULL", "''"],
    ["''", "x''"],
    ["9007199254740993", "9007199254740994"],
    ["1.0000000000000002", "1.0000000000000004"],
    ["'a'||char(0)||'b'", "'a'"],
    ["'a'", "x'61'"],
  ]) {
    await f.db.prepare("DELETE FROM hash_probe").run();
    await f.db.prepare(`INSERT INTO hash_probe VALUES(${left})`).run();
    const before = await migrationDataSnapshot(f.db);
    await f.db.prepare(`UPDATE hash_probe SET value=${right}`).run();
    const after = await migrationDataSnapshot(f.db);
    assert.throws(
      () => assertMigrationDataPreserved(before, after),
      /old table/,
    );
  }
  const before = await migrationDataSnapshot(f.db);
  await f.db
    .prepare("INSERT INTO hash_probe SELECT value FROM hash_probe")
    .run();
  const after = await migrationDataSnapshot(f.db);
  assert.throws(() => assertMigrationDataPreserved(before, after), /old table/);
});
test("preservation reads reject missing results, schema races, truncated data, count mismatch and oversize responses", async (t) => {
  const f = await fixture(t);
  const baseBatch = f.db.batch;
  for (const corrupt of [
    (rows) => rows.slice(1),
    (rows) => {
      rows[2].success = false;
      return rows;
    },
    (rows) => {
      rows[0].results.pop();
      return rows;
    },
    (rows) => {
      rows.at(-1).results.pop();
      return rows;
    },
    (rows) => {
      rows[2].results[0].encoded = "[";
      return rows;
    },
    (rows) => {
      rows[2].results[0].n++;
      return rows;
    },
    (rows) => {
      rows[2].results[0].encoded = " ".repeat(8 * 1024 * 1024 + 1);
      return rows;
    },
  ]) {
    f.db.batch = async (statements) => {
      const result = await baseBatch(statements);
      return statements[0].query.includes("sqlite_schema")
        ? corrupt(result)
        : result;
    };
    await assert.rejects(migrationDataSnapshot(f.db), /preservation/);
  }
  f.db.batch = baseBatch;
  const snapshot = await migrationDataSnapshot(f.db);
  for (const changed of [
    { ...snapshot, tables: snapshot.tables.slice(1) },
    { ...snapshot, objects: [...snapshot.objects, snapshot.objects[0]] },
    { ...snapshot, encoding: "unsupported" },
  ])
    assert.throws(
      () => assertMigrationDataPreserved(snapshot, changed),
      /preservation|old table/,
    );
});
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: all registered reviewed steps persist immutable receipts and replay committed response loss without rewriting private rows`, async (t) => {
    const f = await fixture(t, runtime);
    const before = await protectedDigest(f.db);
    const runner = f.runner();
    assert.deepEqual((await runner.inspect()).applied, []);
    const baseBatch = f.db.batch;
    let lost = false;
    f.db.batch = async (statements) => {
      const result = await baseBatch(statements);
      if (
        !lost &&
        (
          await f.db
            .prepare("SELECT count(*) n FROM workbench_migration_journal")
            .first()
        ).n === 1
      ) {
        lost = true;
        throw Error("SYNTHETIC_COMMITTED_RESPONSE_LOST");
      }
      return result;
    };
    for (const step of reviewedMigrationSteps()) {
      const receipt = await runner.applyNext(step.id);
      assert.equal(receipt.migrationId, step.id);
      assert.equal(receipt.sqlHash, step.sha256);
    }
    assert.equal(lost, true);
    assert.equal((await f.runner().inspect()).complete, true);
    assert.equal((await f.runner().applyNext("0011")).migrationId, "0011");
    assert.equal(
      (
        await f.db
          .prepare("SELECT count(*) n FROM workbench_migration_journal")
          .first()
      ).n,
      7,
    );
    assert.equal(await protectedDigest(f.db), before);
    await assert.rejects(
      f.db
        .prepare("UPDATE workbench_migration_journal SET sql_hash=?")
        .bind("c".repeat(64))
        .run(),
      /immutable/,
    );
    await assert.rejects(
      f.db.prepare("DELETE FROM workbench_migration_journal").run(),
      /immutable/,
    );
    assert.equal(
      (await f.db.prepare("PRAGMA foreign_key_check").all()).results.length,
      0,
    );
  });
}
test("an independently approved exact partial 0011 catalog resumes missing DDL instead of recreating existing non-idempotent tables", async (t) => {
  const f = await fixture(t, "SQLite", true);
  const runner = f.runner();
  const before = await protectedDigest(f.db);
  for (const step of reviewedMigrationSteps()) await runner.applyNext(step.id);
  assert.equal((await runner.inspect()).complete, true);
  assert.equal(await protectedDigest(f.db), before);
});
test("missing independent root, wrong source/resource/SQL or expired review rejects before journal creation", async (t) => {
  const f = await fixture(t);
  assert.throws(
    () => createReviewedMigrationRunner({ db: f.db }),
    /independent approval/,
  );
  for (const mutate of [
    (a) => ({ ...a, sourceRevision: "c".repeat(40) }),
    (a) => ({ ...a, resourceId: "another-db" }),
    (a) => ({ ...a, migrations: [{ id: "0006", sha256: "d".repeat(64) }] }),
    (a) => ({ ...a, expiresAt: 100 }),
  ]) {
    const good = f.anchor();
    f.changeAnchor(mutate(good));
    await assert.rejects(f.runner().applyNext("0006"), /approval/);
    f.changeAnchor(good);
  }
  assert.equal(
    (await migrationCatalog(f.db)).some(
      (row) => row.name === "workbench_migration_journal",
    ),
    false,
  );
});
test("atomic fence rejects close-open-close during the actual migration batch without partial DDL or a receipt", async (t) => {
  const f = await fixture(t);
  const runner = f.runner();
  await runner.applyNext("0006");
  const beforeCatalog = migrationSchemaHash(await migrationCatalog(f.db));
  const baseBatch = f.db.batch;
  f.db.batch = async (statements) => {
    await f.db
      .prepare(
        "UPDATE synthetic_admission SET revision='22222222-2222-4222-8222-222222222222' WHERE singleton=1",
      )
      .run();
    return baseBatch(statements);
  };
  await assert.rejects(runner.applyNext("0007"), /epoch|migration-closed/);
  assert.equal(
    migrationSchemaHash(await migrationCatalog(f.db)),
    beforeCatalog,
  );
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    1,
  );
});
test("schema drift and independently changed approval are rejected on an existing runner", async (t) => {
  const f = await fixture(t);
  const runner = f.runner();
  await runner.applyNext("0006");
  const good = f.anchor();
  f.changeAnchor({ ...good, expiresAt: 999 });
  await assert.rejects(runner.applyNext("0007"), /approval or epoch changed/);
  f.changeAnchor(good);
  await f.db.prepare("CREATE TABLE unreviewed_drift(x TEXT)").run();
  await assert.rejects(runner.applyNext("0007"), /catalog drift/);
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    1,
  );
});

test("catalog drift after reading but before batch rejects before migration DDL and receipt", async (t) => {
  const f = await fixture(t);
  const runner = f.runner();
  await runner.applyNext("0006");
  const baseBatch = f.db.batch;
  f.db.batch = async (statements) => {
    await f.db.prepare("CREATE TABLE late_unreviewed_drift(x TEXT)").run();
    return baseBatch(statements);
  };
  await assert.rejects(runner.applyNext("0007"), /changed|catalog drift/);
  assert.equal(
    (await migrationCatalog(f.db)).some((row) => row.name === "course_catalog"),
    false,
  );
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    1,
  );
});

test("same fixed migration ID replays the original receipt after post-commit read failure instead of advancing", async (t) => {
  const f = await fixture(t);
  const runner = f.runner();
  const baseBatch = f.db.batch;
  const baseRead = f.closedFence.read;
  let failNextRead = false;
  f.closedFence.read = async () => {
    if (failNextRead) {
      failNextRead = false;
      throw Error("SYNTHETIC_POST_COMMIT_READ_FAILED");
    }
    return baseRead();
  };
  f.db.batch = async (statements) => {
    const result = await baseBatch(statements);
    if (
      (
        await f.db
          .prepare("SELECT count(*) n FROM workbench_migration_journal")
          .first()
      ).n === 1
    )
      failNextRead = true;
    return result;
  };
  await assert.rejects(runner.applyNext("0006"), /POST_COMMIT_READ_FAILED/);
  const replay = await f.runner().applyNext("0006");
  assert.equal(replay.migrationId, "0006");
  assert.equal((await f.runner().inspect()).next, "0007");
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    1,
  );
  await assert.rejects(f.runner().applyNext("0008"), /order mismatch/);
  await assert.rejects(f.runner().applyNext(), /fixed migration ID/);
});

test("formal migration entry requires reviewed ports and applies all seven with shared lease checks", async (t) => {
  await assert.rejects(migrateStage2Schema(), /independent approval/);
  const f = await fixture(t);
  const before = await protectedDigest(f.db);
  let checks = 0;
  const result = await migrateStage2Schema({
    db: f.db,
    resourceId,
    sourceRevision,
    approvalId,
    approvalRoot: f.approvalRoot,
    closedFence: f.closedFence,
    now: () => 100,
    assertLease: async () => {
      checks++;
    },
  });
  assert.equal(checks, 7);
  assert.deepEqual(
    result.receipts.map((row) => row.migrationId),
    ["0006", "0007", "0008", "0009", "0010", "0011", "0012"],
  );
  assert.equal(await protectedDigest(f.db), before);
});

for (const failedStep of reviewedMigrationSteps()) {
  test(`first install: failure after ${failedStep.id} resumes exact SQL hashes without duplicate CREATE or private-row changes`, async (t) => {
    const f = await fixture(t, "SQLite", false, true);
    const before = await protectedDigest(f.db);
    const one = await fixture(t, "SQLite", false, true);
    for (const step of reviewedMigrationSteps())
      await one.runner().applyNext(step.id);
    let failed = false;
    f.afterBatch(async () => {
      const row = await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first();
      if (!failed && row.n === Number(failedStep.id) - 5) {
        failed = true;
        f.failRead();
      }
    });
    const runner = f.runner();
    for (const step of reviewedMigrationSteps()) {
      if (step.id === failedStep.id) {
        await assert.rejects(
          runner.applyNext(step.id),
          /POST_COMMIT_READ_FAILED/,
        );
        break;
      }
      await runner.applyNext(step.id);
    }
    assert.equal(failed, true);
    if (failedStep.id >= "0011") {
      f.firstInstall.prepare = () => {
        throw Error("COMPLETED_RETRY_MUST_NOT_PREPARE_FIRST_INSTALL");
      };
    }
    const retry = f.runner();
    for (const step of reviewedMigrationSteps()) await retry.applyNext(step.id);
    assert.equal((await retry.inspect()).fenceState, "closed");
    assert.equal(
      migrationSchemaHash(await migrationCatalog(f.db)),
      migrationSchemaHash(await migrationCatalog(one.db)),
    );
    assert.equal(await protectedDigest(f.db), before);
    const receipts = (
      await f.db
        .prepare(
          "SELECT * FROM workbench_migration_journal ORDER BY migration_id",
        )
        .all()
    ).results;
    assert.equal(receipts.length, 7);
    assert.deepEqual(
      receipts.map((row) => row.sql_hash),
      reviewedMigrationSteps().map((row) => row.sha256),
    );
    assert.deepEqual(
      receipts.map((row) => JSON.parse(row.receipt).fenceState),
      [
        "first-install",
        "first-install",
        "first-install",
        "first-install",
        "first-install",
        "closed",
        "closed",
      ],
    );
    assert.equal(
      (
        await f.db
          .prepare("SELECT receipt_state FROM release_maintenance")
          .first()
      ).receipt_state,
      "confirmed",
    );
    // Normal persisted admission independently validates the action-bound request hash.
    f.firstInstall.bind();
    await retry.applyNext("0011");
    await f.firstInstall.verifyPersisted();
  });
}

test("first install refuses existing fence tables including wrong same-name structure and incomplete initialized state", async (t) => {
  for (const sql of [
    "CREATE TABLE release_maintenance(wrong TEXT)",
    "CREATE TABLE release_maintenance_operations(wrong TEXT)",
    "CREATE TABLE release_backup_evidence(wrong TEXT)",
  ]) {
    const f = await fixture(t, "SQLite", false, true);
    await f.db.prepare(sql).run();
    await assert.rejects(
      f.runner().applyNext("0006"),
      /existing fence|catalog drift|schema object drift/,
    );
    assert.equal(
      (await migrationCatalog(f.db)).some(
        (row) => row.name === "workbench_migration_journal",
      ),
      false,
    );
  }
  const f = await fixture(t, "SQLite", false, true);
  for (const step of reviewedMigrationSteps())
    await f.runner().applyNext(step.id);
  await f.db
    .prepare("UPDATE release_maintenance SET receipt_state='unknown'")
    .run();
  await assert.rejects(f.runner().applyNext("0011"), /UNAVAILABLE/);
});

test("first install rejects action approval changes and an installed binding instead of granting a general fence bypass", async (t) => {
  const f = await fixture(t, "SQLite", false, true);
  const prepared = await f.firstInstall.prepare(f.anchor().firstInstall);
  assert.equal(prepared.batch, undefined);
  f.changeAction({ expiresAt: 100 });
  await assert.rejects(f.runner().applyNext("0006"), /admission action/);
  assert.equal(
    (await migrationCatalog(f.db)).some(
      (row) => row.name === "workbench_migration_journal",
    ),
    false,
  );
  const g = await fixture(t, "SQLite", false, true);
  g.firstInstall.bind();
  await assert.rejects(
    g.firstInstall.prepare(g.anchor().firstInstall),
    /UNAVAILABLE/,
  );
});

test("D1 first-install closes at0011 before0012 and replays under its persistent fence", async (t) => {
  const f = await fixture(t, "D1", false, true);
  const before = await protectedDigest(f.db);
  for (const step of reviewedMigrationSteps().filter(
    (step) => step.id <= "0011",
  ))
    await f.runner().applyNext(step.id);
  assert.equal((await f.runner().inspect()).fenceState, "closed");
  assert.equal((await f.runner().inspect()).next, "0012");
  const receipt = await f.runner().applyNext("0012");
  assert.equal(receipt.fenceState, "closed");
  assert.deepEqual(await f.runner().applyNext("0012"), receipt);
  assert.equal((await f.runner().inspect()).complete, true);
  assert.equal(await protectedDigest(f.db), before);
  f.firstInstall.bind();
  await f.firstInstall.verifyPersisted();
});

test("first-install 0011 tail predicate rolls back DDL and ledger when initialization CAS is silently ignored", async (t) => {
  const f = await fixture(t, "SQLite", false, true);
  for (const step of reviewedMigrationSteps().filter(
    (step) => step.id < "0011",
  ))
    await f.runner().applyNext(step.id);
  const before = migrationSchemaHash(await migrationCatalog(f.db));
  f.beforeBatch((rows) => {
    const index = rows.findIndex((row) =>
      row.query.includes("INSERT INTO release_maintenance_operations"),
    );
    if (index < 0) return rows;
    return [
      ...rows.slice(0, index),
      f.db.prepare(
        "CREATE TRIGGER synthetic_ignore_init BEFORE INSERT ON release_maintenance BEGIN SELECT RAISE(IGNORE); END",
      ),
      ...rows.slice(index),
    ];
  });
  await assert.rejects(
    f.runner().applyNext("0011"),
    /migration-closed|malformed JSON/,
  );
  assert.equal(migrationSchemaHash(await migrationCatalog(f.db)), before);
  assert.equal((await f.runner().inspect()).next, "0011");
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    5,
  );
});
