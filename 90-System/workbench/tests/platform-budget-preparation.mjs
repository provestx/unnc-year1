// Synthetic local preparation only. SQL executes only in local in-memory SQLite.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import {
  preparePlatformBudgetSql,
  writePlatformBudget,
} from "../scripts/prepare-platform-budget.mjs";
import { loadProductionPreparationApi } from "../scripts/prepare-production-reviews.mjs";

const now = () => Date.parse("2026-10-15T08:00:00Z");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const intake = "11111111-1111-4111-8111-111111111111";
const learning = "22222222-2222-4222-8222-222222222222";
const sourceRevision = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: import.meta.dirname,
  encoding: "utf8",
  env: { PATH: process.env.PATH, GIT_NO_LAZY_FETCH: "1" },
}).trim();
function fixture() {
  const deployment = {
    schemaVersion: "unnc-production-bootstrap-v1",
    sourceRevision,
    assemblyApprovalId: "synthetic-assembly",
    model: {
      approvalId: "synthetic-model",
      policy: {
        approvalId: "platform-ai-budget",
        currency: "CNY",
        model: "deepseek-flash",
        intakeIds: [intake],
        resourceScopes: [{ kind: "learning_session", id: learning }],
        expiresAt: "2026-10-15T10:00:00Z",
        maxCalls: 20,
        maxTotalCostMicros: 100_000_000,
        maxDailyCostMicros: 10_000_000,
        maxAcceptanceCostMicros: 20_000_000,
        perCallCostMicros: 100_000,
        maxInputBytes: 10000,
        maxOutputTokens: 128,
      },
      templates: ["intake_draft", "private_learning_grade"].map((purpose) => ({
        id: "synthetic-" + purpose,
        purpose,
        text: "SYNTHETIC ONLY: " + purpose,
      })),
    },
  };
  const preparation = {
    schemaVersion: "unnc-platform-budget-preparation-v1",
    sourceRevision: deployment.sourceRevision,
    deploymentSha256: "",
    target: {
      accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
      databaseId: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
    },
    action: "initialize-if-missing",
    expiresAt: "2026-10-15T09:00:00Z",
  };
  return { deployment, preparation };
}
function input(f = fixture()) {
  const deploymentBytes = Buffer.from(JSON.stringify(f.deployment));
  return {
    deploymentBytes,
    preparation: {
      ...f.preparation,
      deploymentSha256: digest(deploymentBytes),
    },
    now,
  };
}
const rejects = (value) =>
  assert.rejects(
    preparePlatformBudgetSql(value),
    /Platform budget preparation unavailable/,
  );

test("prepares one missing-only CAS insert with the actual monetary policy hash", async () => {
  const f = fixture();
  const result = await preparePlatformBudgetSql(input(f));
  const api = await loadProductionPreparationApi();
  const monetary = { ...f.deployment.model.policy };
  delete monetary.intakeIds;
  delete monetary.resourceScopes;
  assert.equal(result.policyHash, await api.requestHash(monetary));
  assert.notEqual(
    result.policyHash,
    await api.requestHash(f.deployment.model.policy),
  );
  assert.deepEqual(result.state, {
    schemaVersion: "platform-ai-budget-v2",
    policyHash: result.policyHash,
    revision: 0,
    reservations: [],
  });
  const values = [
    ...result.sql.matchAll(/CAST\(X'([a-f0-9]+)' AS TEXT\)/g),
  ].map(([, hex]) => Buffer.from(hex, "hex").toString("utf8"));
  assert.equal(values[0], "stage2-budget:platform-ai-budget");
  assert.deepEqual(JSON.parse(values[1]), result.state);
  assert.match(result.sql, /^INSERT INTO workbench_snapshot\(id,payload\)/);
  assert.match(result.sql, /ON CONFLICT\(id\) DO NOTHING\n;$/);
  assert.equal(result.sql.split(";").length, 2);
  assert.doesNotMatch(
    result.sql,
    /UPDATE|REPLACE|DELETE|ai_daily_usage|CREATE/,
  );
  assert.deepEqual(await api.parsePlatformBudgetState(values[1]), result.state);
  assert.equal(
    result.summary.deploymentSha256,
    input(f).preparation.deploymentSha256,
  );
  assert.equal(result.summary.sqlSha256, digest(result.sql));
  assert.equal(result.summary.executionPerformed, false);
  assert.equal(result.summary.existingConsumption, "unknown");
  assert.equal(result.summary.userApprovalGranted, false);
  assert.equal(result.summary.platformAuditVerified, false);
  assert.ok(Object.isFrozen(result.summary.target));
  assert.ok(Object.isFrozen(result.state.reservations));
});

test("generated missing-only SQL reads back its first insert and cannot reset nonzero historical consumption on replay", async (t) => {
  const result = await preparePlatformBudgetSql(input()),
    api = await loadProductionPreparationApi(),
    db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY, payload TEXT NOT NULL)",
  );
  const read = () =>
    db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .get(result.poolKey)?.payload;
  assert.equal(read(), undefined);
  db.exec(result.sql);
  const inserted = read();
  assert.deepEqual(await api.parsePlatformBudgetState(inserted), result.state);
  assert.equal(db.prepare("SELECT changes() n").get().n, 1);
  db.exec(result.sql);
  assert.equal(db.prepare("SELECT changes() n").get().n, 0);
  assert.equal(read(), inserted);

  const request = {
    attemptId: "33333333-3333-4333-8333-333333333333",
    intakeId: intake,
    budgetStage: "standard",
    model: "deepseek-flash",
    inputBytes: 256,
    maxOutputTokens: 128,
  };
  const { build } = createRequire(
    createRequire(import.meta.url).resolve("wrangler/package.json"),
  )("esbuild");
  const { outputFiles } = await build({
    stdin: {
      contents: 'export {FiniteBudgetGuard} from "./cloud/intake/budget.ts";',
      resolveDir: path.resolve(import.meta.dirname, ".."),
      loader: "ts",
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const { FiniteBudgetGuard } = await import(
    "data:text/javascript;base64," +
      Buffer.from(outputFiles[0].contents).toString("base64")
  );
  let runtimeState;
  const guard = new FiniteBudgetGuard({
    policy: fixture().deployment.model.policy,
    now: () => new Date(now()),
    store: {
      read: async () => null,
      compareAndSwap: async (id, previous, next) => {
        assert.equal(id, "platform-ai-budget");
        assert.equal(previous, null);
        runtimeState = await api.parsePlatformBudgetState(next);
        return true;
      },
    },
  });
  assert.equal((await guard.approveRequest(request)).approved, true);
  assert.equal(runtimeState.policyHash, result.policyHash);
  assert.equal(runtimeState.schemaVersion, result.state.schemaVersion);
  const historical = JSON.stringify({
    ...runtimeState,
    revision: 7,
    reservations: [
      {
        ...runtimeState.reservations[0],
        chargedCostMicros: 50_000,
        reservedAt: "2026-10-15T07:59:00Z",
        dispatchedAt: "2026-10-15T07:59:10Z",
        settledAt: "2026-10-15T07:59:20Z",
        state: "consumed",
        resultHash: "a".repeat(64),
      },
    ],
  });
  const prior = await api.parsePlatformBudgetState(historical);
  assert.equal(prior.reservations[0].chargedCostMicros, 50_000);
  db.prepare("UPDATE workbench_snapshot SET payload=? WHERE id=?").run(
    historical,
    result.poolKey,
  );
  for (let replay = 0; replay < 2; replay++) {
    db.exec(result.sql);
    assert.equal(db.prepare("SELECT changes() n").get().n, 0);
    assert.equal(read(), historical);
    assert.deepEqual(await api.parsePlatformBudgetState(read()), prior);
  }
  assert.equal(
    db.prepare("SELECT count(*) n FROM workbench_snapshot").get().n,
    1,
  );
});

test("scope changes share money; actual monetary changes produce a new hash", async () => {
  const f = fixture();
  const initial = await preparePlatformBudgetSql(input(f));
  f.deployment.model.policy.intakeIds = [crypto.randomUUID()];
  delete f.deployment.model.policy.resourceScopes;
  const scoped = await preparePlatformBudgetSql(input(f));
  assert.equal(scoped.policyHash, initial.policyHash);
  f.deployment.model.policy.maxCalls--;
  const changed = await preparePlatformBudgetSql(input(f));
  assert.notEqual(changed.policyHash, initial.policyHash);
});

test("refuses a matching deployment and metadata with a fabricated candidate SHA", async () => {
  const f = fixture();
  f.deployment.sourceRevision = "b".repeat(40);
  f.preparation.sourceRevision = f.deployment.sourceRevision;
  await rejects(input(f));
});

test("requires actual bounded bytes and explicit, matching preparation metadata", async (t) => {
  for (const value of [
    undefined,
    null,
    "{}",
    Buffer.alloc(0),
    Buffer.alloc(256001),
  ])
    await t.test("bytes " + String(value?.length), () =>
      rejects({ ...input(), deploymentBytes: value }),
    );
  for (const [field, value] of [
    ["schemaVersion", "other"],
    ["sourceRevision", "b".repeat(40)],
    ["deploymentSha256", "b".repeat(64)],
    ["action", "overwrite"],
    ["expiresAt", "2026-10-15T08:00:00Z"],
    ["expiresAt", "2026-10-15T11:00:00Z"],
    ["expiresAt", "not a date"],
    ["approved", true],
  ])
    await t.test(field + " " + value, () => {
      const request = input();
      request.preparation[field] = value;
      return rejects(request);
    });
  for (const field of Object.keys(input().preparation))
    await t.test("missing " + field, () => {
      const request = input();
      delete request.preparation[field];
      return rejects(request);
    });
  for (const field of ["accountId", "databaseId"])
    await t.test("wrong target " + field, () => {
      const request = input();
      request.preparation.target[field] =
        field === "accountId" ? "c".repeat(32) : crypto.randomUUID();
      return rejects(request);
    });
  for (const value of [() => NaN, () => -1, () => 1.5, 0])
    await t.test("invalid clock " + String(value), () =>
      rejects({ ...input(), now: value }),
    );
});

test("refuses absent or malformed deployment and unsupported budget policies", async (t) => {
  const mutations = [
    (d) => (d.sourceRevision = "b".repeat(40)),
    (d) => delete d.model,
    (d) => delete d.model.policy,
    (d) => (d.model.policy.currency = "XTS"),
    (d) => (d.model.policy.model = "other-model"),
    (d) => (d.model.policy.approvalId = "another-pool"),
    (d) => d.model.policy.maxTotalCostMicros++,
    (d) => d.model.policy.maxDailyCostMicros--,
    (d) => d.model.policy.maxAcceptanceCostMicros++,
    (d) => (d.model.policy.perCallCostMicros = 101_000_000),
    (d) => (d.model.policy.expiresAt = "2026-10-15T07:59:00Z"),
    (d) => (d.model.policy.expiresAt = "2026-10-15T08:00:00Z"),
    (d) => (d.model.policy.maxCalls = 0),
    (d) => (d.model.policy.unknown = true),
    (d) => d.model.policy.intakeIds.push(intake),
    (d) =>
      d.model.policy.resourceScopes.push({
        kind: "learning_session",
        id: learning,
      }),
    (d) => {
      d.model.policy.intakeIds = [];
      delete d.model.policy.resourceScopes;
    },
    (d) => (d.model.policy.reservations = [{ state: "consumed" }]),
  ];
  for (const [index, mutate] of mutations.entries())
    await t.test("policy rejection " + index, () => {
      const f = fixture();
      mutate(f.deployment);
      return rejects(input(f));
    });
  for (const bytes of [
    Buffer.from("{"),
    Buffer.from([0xff]),
    Buffer.from("null"),
  ]) {
    const request = input();
    request.deploymentBytes = bytes;
    request.preparation.deploymentSha256 = digest(bytes);
    await rejects(request);
  }
});

test("snapshots caller bytes and metadata before asynchronous work", async () => {
  const request = input();
  const expected = request.preparation.deploymentSha256;
  const pending = preparePlatformBudgetSql(request);
  request.deploymentBytes.fill(0);
  request.preparation.sourceRevision = "b".repeat(40);
  request.preparation.target.databaseId = crypto.randomUUID();
  const result = await pending;
  assert.equal(result.summary.deploymentSha256, expected);
  assert.equal(result.summary.sourceRevision, sourceRevision);
  assert.equal(
    result.summary.target.databaseId,
    fixture().preparation.target.databaseId,
  );
});

test("refuses expiry or a clock rollback during asynchronous preparation", async () => {
  for (const end of [
    now() - 1,
    Date.parse(fixture().preparation.expiresAt),
    NaN,
  ]) {
    let calls = 0;
    await rejects({ ...input(), now: () => (calls++ === 0 ? now() : end) });
  }
});

test("writes only a new private local directory and refuses forged outputs or overwrite", async (t) => {
  const temp = await fs.mkdtemp(
    path.join(os.tmpdir(), "unnc-budget-preparation-"),
  );
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const result = await preparePlatformBudgetSql(input());
  const directory = path.join(temp, "budget");
  const written = await writePlatformBudget(result, directory, { now });
  assert.equal(written.outputDirectory, directory);
  assert.equal((await fs.stat(directory)).mode & 0o777, 0o700);
  assert.deepEqual(
    written.files.sort(),
    [
      "platform-budget-state.json",
      "platform-budget-summary.json",
      "platform-budget.sql",
    ].sort(),
  );
  for (const name of written.files)
    assert.equal(
      (await fs.stat(path.join(directory, name))).mode & 0o777,
      0o600,
    );
  assert.equal(
    await fs.readFile(path.join(directory, "platform-budget.sql"), "utf8"),
    result.sql,
  );
  assert.deepEqual(
    JSON.parse(
      await fs.readFile(
        path.join(directory, "platform-budget-state.json"),
        "utf8",
      ),
    ),
    result.state,
  );
  assert.deepEqual(
    JSON.parse(
      await fs.readFile(
        path.join(directory, "platform-budget-summary.json"),
        "utf8",
      ),
    ),
    result.summary,
  );
  await assert.rejects(
    writePlatformBudget(result, directory, { now }),
    /EEXIST/,
  );
  assert.equal(
    await fs.readFile(path.join(directory, "platform-budget.sql"), "utf8"),
    result.sql,
  );
  await assert.rejects(
    writePlatformBudget({ ...result }, path.join(temp, "forged"), { now }),
    /preparation unavailable/,
  );
  await assert.rejects(
    writePlatformBudget(result, "relative-budget", { now }),
    /preparation unavailable/,
  );
  await assert.rejects(
    writePlatformBudget(result, path.join(temp, "expired"), {
      now: () => Date.parse(result.summary.expiresAt),
    }),
    /preparation unavailable/,
  );
  assert.deepEqual((await fs.readdir(temp)).sort(), ["budget"]);
});

test("refuses repository outputs, existing files, symbolic paths and replaceable parents", async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "unnc-budget-paths-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const result = await preparePlatformBudgetSql(input());
  const repositoryOutput = path.resolve(
    import.meta.dirname,
    "../.budget-test-output",
  );
  await assert.rejects(
    writePlatformBudget(result, repositoryOutput, { now }),
    /preparation unavailable/,
  );
  await assert.rejects(fs.stat(repositoryOutput), /ENOENT/);
  const sentinel = path.join(temp, "sentinel");
  await fs.writeFile(sentinel, "keep existing state");
  await assert.rejects(
    writePlatformBudget(result, sentinel, { now }),
    /EEXIST/,
  );
  assert.equal(await fs.readFile(sentinel, "utf8"), "keep existing state");
  const real = path.join(temp, "real");
  await fs.mkdir(real);
  const link = path.join(temp, "link");
  await fs.symlink(real, link);
  await assert.rejects(writePlatformBudget(result, link, { now }), /EEXIST/);
  await assert.rejects(
    writePlatformBudget(result, path.join(link, "budget"), { now }),
    /preparation unavailable/,
  );
  assert.deepEqual(await fs.readdir(real), []);
  const unsafe = path.join(temp, "unsafe");
  await fs.mkdir(unsafe);
  await fs.chmod(unsafe, 0o777);
  await assert.rejects(
    writePlatformBudget(result, path.join(unsafe, "budget"), { now }),
    /preparation unavailable/,
  );
  assert.deepEqual(await fs.readdir(unsafe), []);
});

test("writer does not report success if its preparation expires or the clock rolls back", async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "unnc-budget-expiry-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const result = await preparePlatformBudgetSql(input());
  const ends = [Date.parse(result.summary.expiresAt), now() - 1, NaN];
  for (const [index, end] of ends.entries()) {
    let calls = 0;
    const directory = path.join(temp, String(index));
    await assert.rejects(
      writePlatformBudget(result, directory, {
        now: () => (calls++ === 0 ? now() : end),
      }),
      /preparation unavailable/,
    );
    // Failed local exports remain private and cannot be silently overwritten.
    assert.equal((await fs.stat(directory)).mode & 0o777, 0o700);
    await assert.rejects(
      writePlatformBudget(result, directory, { now }),
      /EEXIST/,
    );
  }
});

test("CLI prepares local files and rejects missing arguments without executing SQL", async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "unnc-budget-cli-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const f = fixture();
  f.deployment.model.policy.expiresAt = new Date(
    Date.now() + 3_600_000,
  ).toISOString();
  f.preparation.expiresAt = new Date(Date.now() + 1_800_000).toISOString();
  const request = input(f);
  const deployment = path.join(temp, "deployment.json");
  const preparation = path.join(temp, "preparation.json");
  const output = path.join(temp, "output");
  await fs.writeFile(deployment, request.deploymentBytes);
  await fs.writeFile(preparation, JSON.stringify(request.preparation));
  const run = (args) =>
    spawnSync(
      process.execPath,
      [
        path.resolve(
          import.meta.dirname,
          "../scripts/prepare-platform-budget.mjs",
        ),
        ...args,
      ],
      {
        cwd: import.meta.dirname,
        env: { PATH: process.env.PATH },
        encoding: "utf8",
      },
    );
  const accepted = run([deployment, preparation, output]);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(JSON.parse(accepted.stdout).outputDirectory, output);
  assert.match(
    await fs.readFile(path.join(output, "platform-budget.sql"), "utf8"),
    /ON CONFLICT\(id\) DO NOTHING/,
  );
  const before = await fs.readFile(path.join(output, "platform-budget.sql"));
  const duplicate = run([deployment, preparation, output]);
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /no SQL executed or approval granted/);
  assert.deepEqual(
    await fs.readFile(path.join(output, "platform-budget.sql")),
    before,
  );
  const missing = run([deployment, preparation]);
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, "");
});
