// Approved additive migration only. Never exports private records or reads secrets.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import {
  identity as fileIdentity,
  reviewedGitBlob,
} from "./reviewed-release-file-ports.mjs";
import { ORDERED_REVIEW_MIGRATIONS } from "./stage6-production-package.mjs";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import {
  createReviewedMigrationRunner,
  migrationDataSnapshot,
  assertMigrationDataPreserved,
  migrationDigest,
  reviewedMigrationSteps,
} from "./production-migration-ledger.mjs";
export const migrationWranglerPath = createRequire(import.meta.url).resolve(
  "wrangler/bin/wrangler.js",
);

// Pure selector validation; this grants no DB, lease, approval or execution port.
export function validateRestoreMigrationTarget(input) {
  return validateMigrationTarget(input);
}
export function validateMigrationTarget(input, production = false) {
  const { resourceId, configuration } = input ?? {};
  const restoreId = production
    ? "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6"
    : "c8f74c6b-2225-4904-bb61-95cefe8f5e21";
  const database = configuration?.d1_databases?.[0];
  if (
    resourceId !== restoreId ||
    Object.keys(input).sort().join(",") !== "configuration,resourceId" ||
    configuration?.account_id !== "b47e61f0f5f8d4c78c85f941a07ffa50" ||
    Object.keys(configuration).sort().join(",") !== "account_id,d1_databases" ||
    !Array.isArray(configuration.d1_databases) ||
    configuration.d1_databases.length !== 1 ||
    database?.database_id !== restoreId ||
    database.database_name !==
      (production
        ? "unncstudy-personal"
        : "unncstudy-restore-verification-20261013") ||
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(database.binding ?? "") ||
    Object.keys(database).sort().join(",") !==
      "binding,database_id,database_name"
  )
    throw new Error(
      "Restore migration requires explicit recovery-only DB/config targets",
    );
  return Object.freeze({
    resourceId,
    accountId: configuration.account_id,
    databaseName: database.database_name,
    binding: database.binding,
  });
}

export function migrationCommand(batch) {
  return batch
    .map(({ sql, params = [] }) => {
      let index = 0;
      const command = sql.replace(
        /'(?:''|[^'])*'|"(?:\"\"|[^"])*"|\x60(?:\x60\x60|[^\x60])*\x60|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|(\?\d*|[@:$]\w+)|(['"\x60\[]|\/\*)/g,
        (token, parameter, broken) => {
          if (broken || (parameter && parameter !== "?")) restoreClosed();
          if (!parameter) return token;
          const value = params[index++];
          if (value === null) return "NULL";
          if (typeof value === "string")
            return (
              "CAST(X'" + Buffer.from(value).toString("hex") + "' AS TEXT)"
            );
          if (typeof value === "number" && Number.isFinite(value))
            return String(value);
          restoreClosed();
        },
      );
      if (index !== params.length || Buffer.byteLength(command) > 100000)
        restoreClosed();
      return command.replace(/;\s*$/, "") + "\n;";
    })
    .join("\n");
}
// Only fixed provider/SQLite codes are retained. Never return the command,
// raw stderr, SQL, row values, URL, token or provider message.
function safeMigrationDiagnostic(error, phase = "wrangler") {
  const text = [error?.stderr, error?.stdout]
    .map((value) =>
      Buffer.isBuffer(value)
        ? value.toString("utf8")
        : typeof value === "string"
          ? value
          : "",
    )
    .join("\n");
  const provider =
    text.match(/(?:\"code\"\s*:\s*|\bcode\s*[:=]\s*)(7[5-9]\d{2})\b/i)?.[1] ??
    (Array.isArray(error?.serviceCodes)
      ? error.serviceCodes
          .map(String)
          .find((value) => /^7[5-9]\d{2}$/.test(value))
      : undefined);
  const sqlite =
    text.match(
      /\b(SQLITE_(?:ERROR|CONSTRAINT(?:_(?:FOREIGNKEY|UNIQUE|PRIMARYKEY|NOTNULL|CHECK))?|BUSY|LOCKED|TOOBIG|RANGE|AUTH|IOERR|CORRUPT|FULL|READONLY|INTERRUPT|MISMATCH))\b/,
    )?.[1] ?? (text.includes("D1_ERROR") ? "D1_ERROR" : undefined);
  const status = [
    "ETIMEDOUT",
    "ENOENT",
    "E2BIG",
    "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
  ].includes(error?.code)
    ? error.code
    : undefined;
  const exit =
    Number.isInteger(error?.code) && error.code >= 0 && error.code <= 255
      ? error.code
      : undefined;
  return {
    phase,
    ...(provider ? { providerCode: provider } : {}),
    ...(sqlite ? { sqliteCode: sqlite } : {}),
    ...(status ? { processCode: status } : {}),
    ...(exit !== undefined ? { exitCode: exit } : {}),
    ...(Number.isInteger(error?.httpStatus) &&
    error.httpStatus >= 400 &&
    error.httpStatus <= 599
      ? { httpStatus: error.httpStatus }
      : {}),
  };
}
function migrationDiagnosticError(diagnostic) {
  const error = new Error(
    "D1 migration unavailable; safe diagnostic: " + JSON.stringify(diagnostic),
  );
  error.migrationDiagnostic = diagnostic;
  return error;
}
// Wrangler owns authentication; each command gets a private, fixed target config.
export function createWranglerMigrationRequest({
  target,
  production = false,
  execute = promisify(execFile),
  diagnostics = false,
} = {}) {
  const selected = validateMigrationTarget(target, production);
  const configuration = JSON.stringify(target.configuration);
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${selected.accountId}/d1/database/${selected.resourceId}`;
  return async (url, options = {}) => {
    if (
      !(
        (url === endpoint && options.method === "GET") ||
        (url === endpoint + "/query" && options.method === "POST")
      ) ||
      options.redirect !== "error" ||
      !(options.signal instanceof AbortSignal) ||
      options.signal.aborted
    )
      restoreClosed();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-migration-"));
    try {
      const config = path.join(directory, "wrangler.json");
      fs.writeFileSync(config, configuration, {
        mode: 0o600,
      });
      const args =
        options.method === "GET"
          ? ["info"]
          : [
              "execute",
              "--remote",
              "--command",
              migrationCommand(JSON.parse(options.body).batch),
            ];
      const { stdout } = await execute(
        process.execPath,
        [
          migrationWranglerPath,
          "d1",
          args[0],
          selected.databaseName,
          ...args.slice(1),
          "--config",
          config,
          "--json",
          "--env-file",
          "/dev/null",
        ],
        {
          encoding: "buffer",
          maxBuffer: 16 * 1024 * 1024,
          timeout: 30000,
          signal: options.signal,
        },
      );
      const result = JSON.parse(stdout.toString());
      return {
        ok: true,
        json: async () => ({
          success: true,
          result,
        }),
      };
    } catch (error) {
      if (diagnostics)
        throw migrationDiagnosticError(
          safeMigrationDiagnostic(
            error,
            options.method === "POST" ? "wrangler-query" : "wrangler-info",
          ),
        );
      restoreClosed();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

// Explicit server-owned authenticated HTTP port only. No token/file/env lookup.
// This is framing for an injected port, not a public SQL route or SQL approval.
// Keep the complete prepared batch in one JSON body: never argv or import chunks.
export function createReviewedD1JsonRequest({
  target,
  production = false,
  send,
  maxBodyBytes = 16 * 1024 * 1024,
  diagnostics = false,
} = {}) {
  const selected = validateMigrationTarget(target, production);
  if (
    typeof send !== "function" ||
    !Number.isSafeInteger(maxBodyBytes) ||
    maxBodyBytes < 1 ||
    maxBodyBytes > 16 * 1024 * 1024
  )
    restoreClosed();
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${selected.accountId}/d1/database/${selected.resourceId}`;
  return async (url, options = {}) => {
    if (
      options.redirect !== "error" ||
      !(options.signal instanceof AbortSignal) ||
      options.signal.aborted ||
      Object.keys(options).some(
        (key) =>
          !["method", "redirect", "signal", "headers", "body"].includes(key),
      )
    )
      restoreClosed();
    const identity =
      url === endpoint &&
      options.method === "GET" &&
      options.body === undefined;
    if (!identity) {
      if (
        url !== endpoint + "/query" ||
        options.method !== "POST" ||
        typeof options.body !== "string" ||
        Buffer.byteLength(options.body) > maxBodyBytes
      )
        restoreClosed();
      let body;
      try {
        body = JSON.parse(options.body);
      } catch {
        restoreClosed();
      }
      if (
        !body ||
        Object.keys(body).join(",") !== "batch" ||
        !Array.isArray(body.batch) ||
        body.batch.length < 1 ||
        body.batch.length > 1000
      )
        restoreClosed();
      for (const item of body.batch) {
        if (
          !item ||
          Object.keys(item).sort().join(",") !== "params,sql" ||
          typeof item.sql !== "string" ||
          !item.sql ||
          Buffer.byteLength(item.sql) > 100000 ||
          !Array.isArray(item.params) ||
          item.params.length > 100 ||
          item.params.some(
            (v) =>
              !(
                v === null ||
                (typeof v === "string" && Buffer.byteLength(v) <= 2000000) ||
                (typeof v === "number" && Number.isFinite(v))
              ),
          )
        )
          restoreClosed();
      }
    }
    // One delivery only. Bound both delivery and body decoding by the signal,
    // even when a port ignores abort. Failure cannot establish non-commit.
    const signal = options.signal;
    const init = {
      method: options.method,
      redirect: "error",
      signal,
      headers: { "Content-Type": "application/json" },
      ...(identity ? {} : { body: options.body }),
    };
    let onAbort;
    try {
      const value = await new Promise((resolve, reject) => {
        onAbort = () => reject(new Error());
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) return onAbort();
        Promise.resolve()
          .then(() => {
            if (signal.aborted) throw new Error();
            return send(url, init);
          })
          .then(async (response) => {
            if (response?.ok !== true || typeof response.json !== "function")
              throw new Error();
            const decoded = await response.json();
            if (decoded?.success !== true) throw new Error();
            return decoded;
          })
          .then(resolve, reject);
      });
      return { ok: true, json: async () => value };
    } catch (cause) {
      // Only allowlisted codes may survive; delivery remains unknown.
      const error = diagnostics
        ? migrationDiagnosticError(safeMigrationDiagnostic(cause, "d1-json"))
        : new Error(
            "Reviewed D1 JSON delivery outcome unknown; migration closed",
          );
      error.code = "UNNC_D1_JSON_OUTCOME_UNKNOWN";
      throw error;
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  };
}

// Local exported SQL only; target selection is not a remote identity receipt.
export async function compareRestoredSqlSnapshots({ target, files } = {}) {
  const selected = validateRestoreMigrationTarget(target);
  if (!Array.isArray(files) || ![2, 3].includes(files.length))
    throw new Error("Source and restored SQL snapshots required");
  const snapshots = [];
  for (const file of files) {
    const handle = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
    );
    const sql = new DatabaseSync(":memory:");
    try {
      const stat = fs.fstatSync(handle);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.mode & 0o077 ||
        stat.size > 16 * 1024 * 1024
      )
        throw new Error("Private complete SQL export required");
      const bytes = fs.readFileSync(handle);
      if (
        bytes.length !== stat.size ||
        migrationDigest(fileIdentity(stat)) !==
          migrationDigest(fileIdentity(fs.fstatSync(handle)))
      )
        throw new Error("SQL export changed during read");
      sql.exec(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (sql.prepare("PRAGMA foreign_key_check").all().length)
        throw new Error("Restored SQL foreign keys differ");
      const prepare = (query, params = []) => ({
        bind: (...values) => prepare(query, values),
        all: async () => ({
          success: true,
          results: sql.prepare(query).all(...params),
        }),
      });
      const db = {
        prepare,
        // Synchronous reads of a private, immutable in-memory import only.
        batch: (statements) =>
          Promise.all(statements.map((item) => item.all())),
      };
      const snapshot = await migrationDataSnapshot(db);
      if (snapshots.length)
        assertMigrationDataPreserved(snapshots[0].snapshot, snapshot);
      snapshots.push({
        sqlSha256: createHash("sha256").update(bytes).digest("hex"),
        snapshot,
      });
    } finally {
      sql.close();
      fs.closeSync(handle);
    }
  }
  return { declaredTarget: selected, snapshots };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [action, config, ...files] = process.argv.slice(2);
    if (action !== "compare-restored-sql")
      throw new Error("Comparison command required");
    const configuration = JSON.parse(fs.readFileSync(config, "utf8"));
    const target = {
      resourceId: configuration?.d1_databases?.[0]?.database_id,
      configuration,
    };
    console.log(
      JSON.stringify(await compareRestoredSqlSnapshots({ target, files })),
    );
  } catch {
    console.error(
      "Restored SQL comparison unavailable or mismatched; migration closed",
    );
    process.exitCode = 1;
  }
}

const restoreDatabases = new WeakMap(),
  restoreStatements = new WeakMap();
const restoreClosed = () => {
  throw new Error("Native recovery target unavailable; migration closed");
};
// Trusted server HTTP transport only, not caller JSON or an identity callback.
// No transport, credential fallback or production default is installed here.
export async function createRestoreMigrationDatabase({ target, request } = {}) {
  return createReviewedMigrationDatabase({ target, request });
}
export async function createReviewedMigrationDatabase({
  target,
  request,
  production = false,
  diagnostics = false,
} = {}) {
  const selected = validateMigrationTarget(target, production);
  if (typeof request !== "function") restoreClosed();
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${selected.accountId}/d1/database/${selected.resourceId}`;
  const send = async (route, body) => {
    const response = await request(endpoint + route, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response?.ok || typeof response.json !== "function") restoreClosed();
    const value = await response.json();
    if (value?.success !== true) restoreClosed();
    return value.result;
  };
  const native = await send("");
  if (
    native?.uuid !== selected.resourceId ||
    native.name !== selected.databaseName
  )
    restoreClosed();
  let database;
  const query = async (statements) => {
    const batch = statements.map((statement) => {
      const saved = restoreStatements.get(statement);
      if (!saved || saved.database !== database) restoreClosed();
      return { sql: saved.sql, params: saved.params };
    });
    const result = await send("/query", { batch });
    if (
      !Array.isArray(result) ||
      result.length !== batch.length ||
      result.some((row) => row?.success !== true || !Array.isArray(row.results))
    ) {
      if (diagnostics) {
        const failedIndex =
          Array.isArray(result) && result.length === batch.length
            ? result.findIndex((row) => row?.success !== true)
            : -1;
        const failed = failedIndex >= 0 ? result[failedIndex] : undefined;
        const safe = safeMigrationDiagnostic(
          { stderr: typeof failed?.error === "string" ? failed.error : "" },
          "d1-batch-result",
        );
        throw migrationDiagnosticError({
          ...safe,
          ...(failedIndex >= 0 && failedIndex < batch.length
            ? { statementIndex: failedIndex }
            : {}),
        });
      }
      restoreClosed();
    }
    return result;
  };
  const prepare = (sql, params = []) => {
    if (
      typeof sql !== "string" ||
      !sql ||
      !params.every(
        (item) =>
          item === null ||
          typeof item === "string" ||
          (typeof item === "number" && Number.isFinite(item)),
      )
    )
      restoreClosed();
    const statement = Object.freeze({
      bind: (...values) => prepare(sql, values),
      all: async () => (await query([statement]))[0],
      run: async () => (await query([statement]))[0],
      first: async (column) => {
        const row = (await query([statement]))[0].results[0] ?? null;
        return row && column ? row[column] : row;
      },
    });
    restoreStatements.set(statement, {
      database,
      sql,
      params: Object.freeze([...params]),
    });
    return statement;
  };
  // The reviewed maintenance owner installs guards on this same DB identity.
  // Statement ownership remains private; copying/replacing the facade grants none.
  database = { prepare, batch: query };
  restoreDatabases.set(database, { selected, prepare, batch: query });
  return database;
}

export function createRestoreGitApprovalRoot({
  target,
  gitReview,
  sourceRevision,
  approvalId,
  now = Date.now,
}) {
  const selected = validateRestoreMigrationTarget(target);
  const { root, revision, path, sha256 } = structuredClone(gitReview ?? {});
  if (
    !/^[a-f0-9]{40}$/.test(sourceRevision ?? "") ||
    !/^[A-Za-z0-9:._-]{1,200}$/.test(approvalId ?? "") ||
    typeof now !== "function"
  )
    restoreClosed();
  return {
    async read(id) {
      const anchor = JSON.parse(
        (await reviewedGitBlob(root, revision, path, sha256)).toString("utf8"),
      );
      const time = now();
      if (
        id !== approvalId ||
        anchor.approvalId !== id ||
        anchor.sourceRevision !== sourceRevision ||
        anchor.resourceId !== selected.resourceId ||
        anchor.databaseName !== selected.databaseName ||
        anchor.action !== "restore-migrations-0006-0012" ||
        !Number.isSafeInteger(anchor.approvedAt) ||
        !Number.isSafeInteger(anchor.expiresAt) ||
        !Number.isSafeInteger(time) ||
        anchor.approvedAt > time ||
        anchor.expiresAt <= time ||
        anchor.expiresAt <= anchor.approvedAt ||
        anchor.expiresAt - anchor.approvedAt > 7200000
      )
        restoreClosed();
      return anchor;
    },
  };
}
// Recovery replaces the lease contract, retaining independent review and the
// existing atomic first-install/closed-fence runner. Production remains below.
export async function migrateRestoredStage2Schema({
  target,
  gitReview,
  ...reviewed
} = {}) {
  const selected = validateRestoreMigrationTarget(target);
  const bound = restoreDatabases.get(reviewed.db);
  const check = () => {
    if (
      !bound ||
      migrationDigest(bound.selected) !== migrationDigest(selected) ||
      reviewed.resourceId !== selected.resourceId ||
      reviewed.db.prepare !== bound.prepare ||
      reviewed.db.batch !== bound.batch
    )
      restoreClosed();
  };
  check();
  if (gitReview !== undefined) {
    const { root } = gitReview ?? {};
    reviewed.approvalRoot = createRestoreGitApprovalRoot({
      target,
      gitReview,
      ...reviewed,
    });
    await reviewed.approvalRoot.read(reviewed.approvalId);
    const sql = new Map();
    for (const item of ORDERED_REVIEW_MIGRATIONS)
      sql.set(
        item.path,
        (
          await reviewedGitBlob(
            root,
            reviewed.sourceRevision,
            "90-System/workbench/" + item.path,
            item.sha256,
          )
        ).toString("utf8"),
      );
    reviewed.readReviewedSql = (item) => sql.get(item.path);
  }
  const runner = createReviewedMigrationRunner(reviewed);
  await runner.inspect();
  const anchor = await reviewed.approvalRoot.read(reviewed.approvalId);
  const before = anchor?.initialDataSnapshot;
  assertMigrationDataPreserved(
    before,
    await migrationDataSnapshot(reviewed.db),
  );
  const receipts = [];
  for (const step of reviewedMigrationSteps(reviewed.readReviewedSql)) {
    check();
    receipts.push(await runner.applyNext(step.id));
    assertMigrationDataPreserved(
      before,
      await migrationDataSnapshot(reviewed.db),
    );
  }
  check();
  const preservation = await migrationDataSnapshot(reviewed.db);
  assertMigrationDataPreserved(before, preservation);
  return {
    receipts,
    schema: await runner.inspect(),
    preservation,
  };
}

// Only independently reviewed DB/root/fence ports can execute the formal 0006–0011 steps.
export async function migrateStage2Schema({
  assertLease = () => lease("assert", process.env.UNNC_LEASE_OWNER),
  verifyPreservation,
  ...reviewed
} = {}) {
  const runner = createReviewedMigrationRunner(reviewed);
  await runner.inspect();
  const receipts = [];
  for (const step of reviewedMigrationSteps()) {
    await assertLease();
    if (verifyPreservation) await verifyPreservation();
    receipts.push(await runner.applyNext(step.id));
    if (verifyPreservation) await verifyPreservation();
  }
  return { receipts, schema: await runner.inspect() };
}

const migrationFile = new URL(
  "../cloud/migrations/0001-task-sync-and-practice-archives.sql",
  import.meta.url,
);
const approvedHash =
  "89e04694ef674363e3df0549660af64e2da071968a33730c0a80b8a9ab8e619a";
const expected = [
  "task_cache",
  "task_versions",
  "task_operations",
  "task_sync_state",
  "practice_archives",
  "study_writer_lease",
];
const indexes = [
  "task_operations_queue",
  "task_operations_entity",
  "task_operations_active",
];
export async function migrateTaskSchema({
  query = d1,
  assertLease = () => lease("assert", process.env.UNNC_LEASE_OWNER),
  sql = fs.readFileSync(migrationFile, "utf8"),
} = {}) {
  if (createHash("sha256").update(sql).digest("hex") !== approvedHash)
    throw new Error("迁移内容与已评审版本不一致，停止");
  await assertLease();
  const before = (
    await query(
      "SELECT name,type FROM sqlite_master WHERE type IN ('table','index')",
    )
  ).results;
  const protectedTables = [
    "cloud_sessions",
    "cloud_reviews",
    "practice_archives",
    "task_cache",
    "task_versions",
    "task_operations",
    "task_sync_state",
  ].filter((t) => before.some((r) => r.type === "table" && r.name === t));
  const counts = async () =>
    Object.fromEntries(
      await Promise.all(
        protectedTables.map(async (t) => [
          t,
          (await query(`SELECT count(*) n FROM ${t}`)).results[0].n,
        ]),
      ),
    );
  const oldCounts = await counts();
  for (const statement of sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)) {
    await assertLease();
    await query(statement);
  }
  const after = (
    await query(
      "SELECT name,type FROM sqlite_master WHERE type IN ('table','index')",
    )
  ).results;
  if (
    expected.some(
      (t) => !after.some((r) => r.type === "table" && r.name === t),
    ) ||
    indexes.some((t) => !after.some((r) => r.type === "index" && r.name === t))
  )
    throw new Error("迁移回读缺少表或索引，停止部署");
  const columns = (await query("PRAGMA table_info(practice_archives)")).results;
  if (
    !["session_id", "archived_at", "restored_at", "version", "op_id"].every(
      (name) => {
        const c = columns.find((c) => c.name === name);
        return (
          c?.type === "TEXT" &&
          (name === "session_id"
            ? c.pk === 1
            : name === "restored_at" || c.notnull === 1)
        );
      },
    )
  )
    throw new Error("既有回收站表结构不兼容，停止部署，不擅自修改");
  const newCounts = await counts();
  if (protectedTables.some((t) => newCounts[t] < oldCounts[t]))
    throw new Error("原有记录数量减少，停止部署并核对");
  return {
    migration: "0001",
    sha256: approvedHash,
    createdTables: expected.filter(
      (t) => !before.some((r) => r.type === "table" && r.name === t),
    ),
    createdIndexes: indexes.filter(
      (t) => !before.some((r) => r.type === "index" && r.name === t),
    ),
    countsBefore: oldCounts,
    countsAfter: newCounts,
  };
}

const accountMigrations = [
  {
    id: "0002",
    file: new URL(
      "../cloud/migrations/0002-isolated-account-preview.sql",
      import.meta.url,
    ),
    sha256: "28e347362b087d5f14fc4f742942b94ebb0c23a735fbe04b6e3583007f807487",
  },
  {
    id: "0003",
    file: new URL(
      "../cloud/migrations/0003-owner-task-content.sql",
      import.meta.url,
    ),
    sha256: "71e42449e4e1d793f31b313bbf0e644fc4f686281b1370e9732205da87fc9cff",
  },
  {
    id: "0004",
    file: new URL(
      "../cloud/migrations/0004-student-email.sql",
      import.meta.url,
    ),
    sha256: "930e73bb8f57990e7500e03da66b1fe1421ac4ff88ae50301a429e816d99fde0",
  },
];
// name, declared type, NOT NULL, primary-key position, default (when present).
const accountColumns = {
  auth_users: [
    ["id", "TEXT", 0, 1],
    ["username", "TEXT", 1, 0],
    ["password_hash", "TEXT", 1, 0],
    ["role", "TEXT", 1, 0, "'user'"],
    ["created_at", "INTEGER", 1, 0],
  ],
  auth_sessions: [
    ["token_hash", "TEXT", 0, 1],
    ["user_id", "TEXT", 0, 0],
    ["role", "TEXT", 1, 0],
    ["created_at", "INTEGER", 1, 0],
    ["last_seen_at", "INTEGER", 1, 0],
    ["expires_at", "INTEGER", 1, 0],
  ],
  auth_rate_limits: [
    ["id", "TEXT", 0, 1],
    ["window_start", "INTEGER", 1, 0],
    ["attempts", "INTEGER", 1, 0],
  ],
  auth_form_tokens: [
    ["token_hash", "TEXT", 0, 1],
    ["expires_at", "INTEGER", 1, 0],
  ],
  auth_revoked_legacy: [
    ["token_hash", "TEXT", 0, 1],
    ["expires_at", "INTEGER", 1, 0],
  ],
  user_workbench_snapshots: [
    ["user_id", "TEXT", 0, 1],
    ["payload", "TEXT", 1, 0],
  ],
  user_files: [
    ["user_id", "TEXT", 1, 1],
    ["path", "TEXT", 1, 2],
    ["content_base64", "TEXT", 1, 0],
    ["content_type", "TEXT", 1, 0],
  ],
  account_task_content: [
    ["owner_id", "TEXT", 1, 1],
    ["task_key", "TEXT", 1, 2],
    ["read_at", "TEXT", 1, 0],
    ["edited_at", "TEXT", 0, 0],
    ["payload", "TEXT", 1, 0],
  ],
};
const legacyTables = [
  "workbench_snapshot",
  "cloud_sessions",
  "cloud_reviews",
  "login_attempts",
  "cloud_sync",
  "task_checks",
  "recall_followups",
  "task_cache",
  "task_versions",
  "task_operations",
  "task_sync_state",
  "practice_archives",
  "study_writer_lease",
];
const foreignKeys = {
  auth_sessions: "user_id",
  user_workbench_snapshots: "user_id",
  user_files: "user_id",
};
const catalogSql =
  "SELECT name,type,sql,tbl_name FROM sqlite_master WHERE type IN ('table','index','view')";
// Ignore formatting outside string literals, while retaining every CHECK, FK,
// collation and key clause. CREATE IF NOT EXISTS alone cannot validate old tables.
function canonicalDdl(sql) {
  return (
    (sql || "")
      .match(/'(?:''|[^'])*'|[^']+/g)
      ?.map((part) =>
        part.startsWith("'")
          ? part
          : part
              .replace(/\bIF\s+NOT\s+EXISTS\s+/gi, "")
              .replace(/\s+/g, "")
              .toLowerCase(),
      )
      .join("")
      .replace(/;$/, "") || ""
  );
}
export async function migrateAccountSchema({
  query = d1,
  assertLease = () => lease("assert", process.env.UNNC_LEASE_OWNER),
  sql = Object.fromEntries(
    accountMigrations.map((m) => [m.id, fs.readFileSync(m.file, "utf8")]),
  ),
} = {}) {
  if (
    !sql ||
    typeof sql !== "object" ||
    Object.keys(sql).length !== accountMigrations.length ||
    accountMigrations.some(
      (m) =>
        typeof sql[m.id] !== "string" ||
        createHash("sha256").update(sql[m.id]).digest("hex") !== m.sha256,
    )
  )
    throw new Error("账号迁移内容与已评审版本不一致，停止");
  const migrationStatements = Object.fromEntries(
    accountMigrations.map((m) => [
      m.id,
      sql[m.id]
        .replace(/^--.*$/gm, "")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean),
    ]),
  );
  const statements = [
      ...migrationStatements["0002"],
      ...migrationStatements["0003"],
    ],
    emailStatement = "ALTER TABLE auth_users ADD COLUMN student_email TEXT";
  if (
    migrationStatements["0004"].length !== 1 ||
    migrationStatements["0004"][0] !== emailStatement
  )
    throw new Error("账号迁移包含未经评审的语句，停止");
  const definitions = new Map(
    statements.map((statement) => {
      const match = statement.match(
        /^CREATE (TABLE|INDEX) IF NOT EXISTS ([a-z_]+)\b/i,
      );
      if (!match) throw new Error("账号迁移包含未经评审的语句，停止");
      return [match[2], { type: match[1].toLowerCase(), sql: statement }];
    }),
  );
  const upgradedUsersDdl = canonicalDdl(
    definitions
      .get("auth_users")
      .sql.replace(/\)\s*$/, ", student_email TEXT)"),
  );
  const checkedQuery = async (statement) => {
    await assertLease();
    const result = await query(statement);
    if (result?.success === false || !Array.isArray(result?.results))
      throw new Error("账号迁移回读失败，停止部署");
    return result.results;
  };
  const fail = (name) => {
    throw new Error(
      "既有账号表或索引结构不兼容：" + name + "，停止部署，不擅自修改",
    );
  };
  async function validate(catalog, requireAll, requireEmail = false) {
    for (const [name, definition] of definitions) {
      const item = catalog.find((row) => row.name === name);
      if (!item) {
        if (requireAll)
          throw new Error("账号迁移回读缺少表或索引：" + name + "，停止部署");
        continue;
      }
      const ddl = canonicalDdl(item.sql),
        upgradedUsers = name === "auth_users" && ddl === upgradedUsersDdl,
        expectedDdl =
          name === "auth_users" && (requireEmail || upgradedUsers)
            ? upgradedUsersDdl
            : canonicalDdl(definition.sql);
      if (item.type !== definition.type || ddl !== expectedDdl) fail(name);
      if (definition.type === "table") {
        const columns = await checkedQuery("PRAGMA table_info(" + name + ")"),
          expectedColumns = upgradedUsers
            ? [...accountColumns[name], ["student_email", "TEXT", 0, 0]]
            : accountColumns[name];
        if (
          !expectedColumns ||
          columns.length !== expectedColumns.length ||
          expectedColumns.some(
            ([column, type, notnull, pk, defaultValue = null], i) => {
              const c = columns[i];
              return (
                c.name !== column ||
                c.type !== type ||
                c.notnull !== notnull ||
                c.pk !== pk ||
                c.dflt_value !== defaultValue
              );
            },
          )
        )
          fail(name);
        if (foreignKeys[name]) {
          const refs = await checkedQuery(
            "PRAGMA foreign_key_list(" + name + ")",
          );
          if (
            refs.length !== 1 ||
            refs[0].from !== foreignKeys[name] ||
            refs[0].table !== "auth_users" ||
            refs[0].to !== "id" ||
            refs[0].on_delete !== "CASCADE" ||
            refs[0].on_update !== "NO ACTION"
          )
            fail(name);
        }
        if (name === "auth_users") {
          const indexes = await checkedQuery("PRAGMA index_list(auth_users)");
          let uniqueUsername = false;
          for (const index of indexes.filter(
            (row) =>
              row.unique === 1 && row.partial === 0 && row.origin === "u",
          )) {
            if (!/^[a-zA-Z0-9_]+$/.test(index.name)) fail(name);
            const keys = (
              await checkedQuery("PRAGMA index_xinfo(" + index.name + ")")
            ).filter((row) => row.key === 1);
            if (
              keys.length === 1 &&
              keys[0].name === "username" &&
              keys[0].coll === "NOCASE"
            )
              uniqueUsername = true;
          }
          if (!uniqueUsername) fail(name);
        }
      } else {
        if (item.tbl_name !== "auth_sessions") fail(name);
        const indexes = await checkedQuery("PRAGMA index_list(auth_sessions)"),
          index = indexes.find((row) => row.name === name);
        const columns = await checkedQuery("PRAGMA index_info(" + name + ")");
        if (
          !index ||
          index.unique !== 0 ||
          index.partial !== 0 ||
          columns.length !== 2 ||
          columns[0].name !== "user_id" ||
          columns[1].name !== "expires_at"
        )
          fail(name);
      }
    }
  }
  const before = await checkedQuery(catalogSql);
  // Reject an incompatible existing object before any account DDL is issued.
  await validate(before, false);
  const protectedTables = [
    ...legacyTables,
    ...Object.keys(accountColumns),
  ].filter((name) =>
    before.some((row) => row.name === name && row.type === "table"),
  );
  const counts = async () => {
    const result = {};
    // Use the same single-table COUNT accepted by the task migration. Separate
    // requests also identify the failing table and assert the shared lease
    // before every read; a provider error must never become a zero count.
    for (const name of protectedTables) {
      let rows;
      try {
        rows = await checkedQuery(`SELECT count(*) n FROM ${name}`);
      } catch (error) {
        throw new Error("原有记录数量读取失败：" + name + "，停止部署", {
          cause: error,
        });
      }
      if (
        rows.length !== 1 ||
        !Number.isSafeInteger(rows[0]?.n) ||
        rows[0].n < 0
      )
        throw new Error("原有记录数量无法确认：" + name + "，停止部署");
      result[name] = rows[0].n;
    }
    return result;
  };
  const oldCounts = await counts();
  for (const statement of statements) await checkedQuery(statement);
  const beforeEmail = await checkedQuery(catalogSql);
  await validate(beforeEmail, true);
  const addEmail =
    canonicalDdl(beforeEmail.find((row) => row.name === "auth_users").sql) !==
    upgradedUsersDdl;
  if (addEmail) await checkedQuery(emailStatement);
  const after = await checkedQuery(catalogSql);
  await validate(after, true, true);
  const newCounts = await counts();
  const decreasedTables = protectedTables.filter(
    (name) => newCounts[name] < oldCounts[name],
  );
  if (decreasedTables.length)
    throw new Error(
      "原有记录数量减少：" + decreasedTables.join("、") + "，停止部署并核对",
    );
  return {
    migrations: accountMigrations.map(({ id, sha256 }) => ({ id, sha256 })),
    createdTables: [...definitions]
      .filter(
        ([name, definition]) =>
          definition.type === "table" &&
          !before.some((row) => row.name === name),
      )
      .map(([name]) => name),
    createdIndexes: [...definitions]
      .filter(
        ([name, definition]) =>
          definition.type === "index" &&
          !before.some((row) => row.name === name),
      )
      .map(([name]) => name),
    addedColumns: addEmail ? ["auth_users.student_email"] : [],
    countsBefore: oldCounts,
    countsAfter: newCounts,
  };
}

const resetMigrationFile = new URL(
  "../cloud/migrations/0005-password-reset.sql",
  import.meta.url,
);
const resetMigrationHash =
  "843daf2edae4548b49b590249054d3e0e52e9c44b90a06ad0f6e644484fcbd24";

// This migration adds a capability table and index only. Existing account
// credentials, sessions, roles, emails and learning rows are never rewritten.
export async function migratePasswordResetSchema({
  query = d1,
  assertLease = () => lease("assert", process.env.UNNC_LEASE_OWNER),
  sql = fs.readFileSync(resetMigrationFile, "utf8"),
} = {}) {
  if (
    typeof sql !== "string" ||
    createHash("sha256").update(sql).digest("hex") !== resetMigrationHash
  )
    throw new Error("重置迁移内容与已评审版本不一致，停止");
  const statements = sql
    .replace(/^--.*$/gm, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  const definitions = statements.map((statement) => {
    const match = statement.match(
      /^CREATE (TABLE|INDEX) IF NOT EXISTS (auth_password_reset_tokens(?:_user)?)\b/i,
    );
    if (!match) throw new Error("重置迁移包含未经评审的语句，停止");
    return { name: match[2], type: match[1].toLowerCase(), sql: statement };
  });
  if (definitions.length !== 2)
    throw new Error("重置迁移包含未经评审的语句，停止");
  const checkedQuery = async (statement) => {
    await assertLease();
    const result = await query(statement);
    if (result?.success === false || !Array.isArray(result?.results))
      throw new Error("重置迁移回读失败，停止部署");
    return result.results;
  };
  const fail = () => {
    throw new Error("既有重置表或索引结构不兼容，停止部署，不擅自修改");
  };
  async function validate(catalog, requireAll) {
    for (const definition of definitions) {
      const object = catalog.find((row) => row.name === definition.name);
      if (!object) {
        if (requireAll) fail();
        continue;
      }
      if (
        object.type !== definition.type ||
        canonicalDdl(object.sql) !== canonicalDdl(definition.sql)
      )
        fail();
      if (definition.type === "table") {
        const columns = await checkedQuery(
          "PRAGMA table_info(auth_password_reset_tokens)",
        );
        const expectedColumns = [
          ["token_hash", "TEXT", 0, 1],
          ["user_id", "TEXT", 1, 0],
          ["created_at", "INTEGER", 1, 0],
          ["expires_at", "INTEGER", 1, 0],
        ];
        if (
          columns.length !== expectedColumns.length ||
          expectedColumns.some(([name, type, notnull, pk], i) => {
            const column = columns[i];
            return (
              column.name !== name ||
              column.type !== type ||
              column.notnull !== notnull ||
              column.pk !== pk ||
              column.dflt_value !== null
            );
          })
        )
          fail();
        const refs = await checkedQuery(
          "PRAGMA foreign_key_list(auth_password_reset_tokens)",
        );
        if (
          refs.length !== 1 ||
          refs[0].from !== "user_id" ||
          refs[0].table !== "auth_users" ||
          refs[0].to !== "id" ||
          refs[0].on_delete !== "CASCADE" ||
          refs[0].on_update !== "NO ACTION"
        )
          fail();
      } else {
        if (object.tbl_name !== "auth_password_reset_tokens") fail();
        const indexes = await checkedQuery(
          "PRAGMA index_list(auth_password_reset_tokens)",
        );
        const index = indexes.find((row) => row.name === definition.name);
        const columns = await checkedQuery(
          "PRAGMA index_info(auth_password_reset_tokens_user)",
        );
        if (
          !index ||
          index.unique !== 0 ||
          index.partial !== 0 ||
          columns.length !== 2 ||
          columns[0].name !== "user_id" ||
          columns[1].name !== "expires_at"
        )
          fail();
      }
    }
  }
  const before = await checkedQuery(catalogSql);
  // Validate all existing objects before any CREATE, including name collisions.
  await validate(before, false);
  if (!before.some((row) => row.name === "auth_users" && row.type === "table"))
    throw new Error("须先完成账号迁移，停止重置迁移");
  const protectedTables = [
    ...legacyTables,
    ...Object.keys(accountColumns),
    "auth_password_reset_tokens",
  ].filter((name) =>
    before.some((row) => row.name === name && row.type === "table"),
  );
  const counts = async () => {
    const result = {};
    for (const name of protectedTables) {
      const rows = await checkedQuery(`SELECT count(*) n FROM ${name}`);
      if (
        rows.length !== 1 ||
        !Number.isSafeInteger(rows[0]?.n) ||
        rows[0].n < 0
      )
        throw new Error("原有记录数量无法确认，停止重置迁移");
      result[name] = rows[0].n;
    }
    return result;
  };
  const countsBefore = await counts();
  for (const definition of definitions)
    if (!before.some((row) => row.name === definition.name))
      await checkedQuery(definition.sql);
  await validate(await checkedQuery(catalogSql), true);
  const countsAfter = await counts();
  if (protectedTables.some((name) => countsAfter[name] < countsBefore[name]))
    throw new Error("原有记录数量减少，停止部署并核对");
  return {
    migration: "0005",
    sha256: resetMigrationHash,
    createdTables: definitions
      .filter(
        (d) => d.type === "table" && !before.some((r) => r.name === d.name),
      )
      .map((d) => d.name),
    createdIndexes: definitions
      .filter(
        (d) => d.type === "index" && !before.some((r) => r.name === d.name),
      )
      .map((d) => d.name),
    countsBefore,
    countsAfter,
  };
}
