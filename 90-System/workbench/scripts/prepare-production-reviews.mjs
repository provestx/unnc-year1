// Offline packaging only. Supplied evidence is not independently audited here;
// no authority, approval, database connection, credentials or transport is made.
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  migrationDigest,
  migrationSchemaHash,
  reviewedMigrationSteps,
} from "./production-migration-ledger.mjs";
import { assertMigratedProductionSchemaHash } from "./production-schema-preparation.mjs";

const app = fileURLToPath(new URL("..", import.meta.url));
const repository = path.resolve(app, "../..");
const sha = /^[a-f0-9]{64}$/,
  commit = /^[a-f0-9]{40}$/;
const locator = /^[a-z0-9_.:-]{1,120}$/i;
const kinds = [
  "schema",
  "nativeIdentity",
  "privateResources",
  "backgroundRecovery",
  "completeBackupRestore",
  "permissionAudit",
  "sourceValidation",
];
const methods = {
  completeBackupRestore: ["d1-export-restore"],
  permissionAudit: ["review", "waiver"],
};
const fail = () => {
  throw new Error(
    "Production review preparation refused: missing, expired or mismatched inputs; no approval granted",
  );
};
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const same = (a, b) => migrationDigest(a) === migrationDigest(b);
const checked = (condition) => {
  if (!condition) fail();
};
const prepared = new WeakMap();
const snapshot = (value) =>
  JSON.stringify({
    sourceRevision: value.sourceRevision,
    records: value.records.map(({ key, bytes, size, sha256 }) => ({
      key,
      size,
      sha256,
      actual: hash(bytes),
    })),
  });
let apiPromise;

// Reuse the candidate's private schemas without editing application exports or
// fabricating a database to mint opaque production authorities.
export function loadProductionPreparationApi() {
  return (apiPromise ??= (async () => {
    const extra = {
      "cloud/production-authority.ts": "reviewSchema",
      "cloud/production-admission.ts": "actionSchema",
      "cloud/production-bootstrap.ts": "deploymentSchema",
      "cloud/model-request-proof.ts": "modelApprovalSchema",
      "cloud/intake/budget.ts": "policySchema",
    };
    const { build } = createRequire(
      createRequire(import.meta.url).resolve("wrangler/package.json"),
    )("esbuild");
    const { outputFiles } = await build({
      stdin: {
        contents:
          Object.entries(extra)
            .map(([name, symbol]) => `export {${symbol}} from "./${name}";`)
            .join("") +
          'export {releaseInitializeSchema,releaseTransitionSchema} from "./lib/access/release-maintenance.ts";export {releaseCanonicalJson,releaseDigest} from "./cloud/access/release-maintenance.ts";export {requestHash,bytesHash} from "./lib/intake/primitives.ts";export {productionResourceIds,productionResourceNames} from "./cloud/production-resource-bindings.ts";export {D1BudgetStateStore,parsePlatformBudgetState,APPROVED_PLATFORM_AI_LIMITS} from "./cloud/intake/budget.ts";' +
          'export {createProductionReviewReaders} from "./cloud/production-bootstrap.ts";export {productionSchemaHash} from "./cloud/production-assembly.ts";export {productionOpenBudgetCheck,executeReviewedProductionOpen} from "./cloud/production-open.ts";',
        resolveDir: app,
        loader: "ts",
      },
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
      logLevel: "silent",
      // Account crypto is unreachable from these pure exports. Leave its
      // optional package external; never substitute cryptography or execute it.
      plugins: [
        {
          name: "offline-review-schemas",
          setup(b) {
            b.onResolve({ filter: /^@noble\/hashes\// }, ({ path: name }) => ({
              path: name,
              external: true,
              sideEffects: false,
            }));
            b.onLoad({ filter: /\.ts$/ }, ({ path: name }) => {
              const symbol = extra[path.relative(app, name)];
              if (symbol)
                return {
                  contents:
                    readFileSync(name, "utf8") + `\nexport {${symbol}};`,
                  loader: "ts",
                };
            });
          },
        },
      ],
    });
    checked(!/^import\b[^;]*@noble\/hashes/m.test(outputFiles[0].text));
    return import(
      "data:text/javascript;base64," +
        Buffer.from(outputFiles[0].contents).toString("base64")
    );
  })());
}

export function assertProductionPreparationCandidate(sourceRevision) {
  checked(commit.test(sourceRevision ?? ""));
  const git = (args) =>
    execFileSync("git", args, {
      cwd: repository,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_NO_LAZY_FETCH: "1",
      },
    }).trim();
  try {
    checked(
      git(["rev-parse", "--verify", sourceRevision + "^{commit}"]) ===
        sourceRevision,
    );
    for (const name of ["cloud", "lib"])
      checked(
        git(["rev-parse", sourceRevision + ":90-System/workbench/" + name]) ===
          git(["rev-parse", "HEAD:90-System/workbench/" + name]),
      );
    git([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--exit-code",
      "HEAD",
      "--",
      "90-System/workbench/cloud",
      "90-System/workbench/lib",
    ]);
    checked(
      !git([
        "ls-files",
        "--others",
        "--",
        "90-System/workbench/cloud",
        "90-System/workbench/lib",
      ]),
    );
  } catch {
    fail();
  }
}

export async function assertPreparationOutputParent(parent) {
  let current = await fs.realpath(parent);
  const uid = process.getuid();
  const rootUid = (await fs.lstat(path.parse(current).root)).uid;
  for (;;) {
    const stat = await fs.lstat(current);
    checked(
      stat.isDirectory() &&
        !stat.isSymbolicLink() &&
        (stat.uid === rootUid || stat.uid === uid) &&
        (!(stat.mode & 0o022) || (stat.mode & 0o1000) !== 0),
    );
    const next = path.dirname(current);
    if (next === current) return;
    current = next;
  }
}

function json(value) {
  return JSON.stringify(value, (_key, item) => {
    checked(
      item !== undefined &&
        typeof item !== "function" &&
        typeof item !== "symbol" &&
        (typeof item !== "number" || Number.isFinite(item)),
    );
    if (item && typeof item === "object")
      checked(
        Array.isArray(item) || Object.getPrototypeOf(item) === Object.prototype,
      );
    return item;
  });
}
function exact(value, required, optional = []) {
  checked(value && typeof value === "object" && !Array.isArray(value));
  checked(
    required.every((key) => Object.hasOwn(value, key)) &&
      Object.keys(value).every((key) =>
        [...required, ...optional].includes(key),
      ),
  );
}

export async function prepareProductionReviews(input, { now = Date.now } = {}) {
  checked(typeof now === "function");
  const time = now();
  checked(Number.isSafeInteger(time) && time >= 0);
  input = JSON.parse(json(input));
  exact(
    input,
    ["sourceRevision", "deployment", "assembly", "evidence", "admission"],
    ["model", "modelEvidence", "migration"],
  );
  assertProductionPreparationCandidate(input.sourceRevision);
  const api = await loadProductionPreparationApi();
  const { sourceRevision } = input;
  const records = [];
  const add = (key, value) => {
    checked(!records.some((record) => record.key === "release-reviews/" + key));
    const bytes = Buffer.from(api.releaseCanonicalJson(value) + "\n");
    checked(bytes.length > 0 && bytes.length <= 256000);
    records.push({
      key: "release-reviews/" + key,
      bytes,
      size: bytes.length,
      sha256: hash(bytes),
    });
  };
  const deployment = api.deploymentSchema.parse(input.deployment);
  checked(deployment.sourceRevision === sourceRevision && !deployment.owner);
  const assemblyBase = api.reviewSchema
    .omit({ evidence: true })
    .parse(input.assembly);
  checked(
    assemblyBase.sourceRevision === sourceRevision &&
      assemblyBase.approvalId === deployment.assemblyApprovalId &&
      locator.test(assemblyBase.approvalId) &&
      assemblyBase.expiresAt > time,
  );
  checked(
    same(assemblyBase.resourceIds, api.productionResourceIds) &&
      assemblyBase.backgroundKind === "durable_outbox",
  );
  const hasModel = !!deployment.model;
  checked(hasModel === (assemblyBase.modelDispatch !== "disabled"));
  exact(input.evidence, [...kinds, ...(hasModel ? ["modelExecution"] : [])]);
  const evidence = {};
  for (const kind of Object.keys(input.evidence)) {
    const payload = input.evidence[kind];
    if (kind === "modelExecution")
      checked(
        payload &&
          typeof payload === "object" &&
          !Array.isArray(payload) &&
          Object.keys(payload).length > 0,
      );
    if (kind !== "modelExecution")
      checked(
        payload &&
          (methods[kind] ?? ["verified"]).includes(payload.method) &&
          typeof payload.summary === "string" &&
          payload.summary.trim().length > 0 &&
          payload.summary.length <= 48000,
      );
    const digest = await api.releaseDigest(api.releaseCanonicalJson(payload));
    const binding = {
      approvalId: assemblyBase.approvalId,
      sourceRevision,
      manifestHash: assemblyBase.manifestHash,
    };
    if (kind === "modelExecution") {
      checked(digest === assemblyBase.modelDispatch.evidenceDigest);
      Object.assign(binding, {
        bindingDigest: assemblyBase.modelDispatch.bindingDigest,
        budgetDigest: assemblyBase.modelDispatch.budgetDigest,
      });
    } else evidence[kind] = digest;
    add(`evidence/${kind}/${digest}.json`, { binding, evidence: payload });
  }
  const assembly = api.reviewSchema.parse({ ...assemblyBase, evidence });
  add(`assembly/${assembly.approvalId}.json`, assembly);
  const assemblyDigest = await api.releaseDigest(
    api.releaseCanonicalJson(assembly),
  );
  checked(
    Array.isArray(input.admission) &&
      input.admission.length > 0 &&
      input.admission.length <= 40,
  );
  const operations = new Set();
  const admissions = [];
  for (const entry of input.admission) {
    exact(entry, ["approval", "input"]);
    const approval = api.actionSchema
      .omit({ assemblyDigest: true, inputDigest: true })
      .parse(entry.approval);
    const operation = (
      approval.action === "initialize"
        ? api.releaseInitializeSchema
        : api.releaseTransitionSchema
    ).parse(entry.input);
    checked(!operations.has(operation.operationId));
    operations.add(operation.operationId);
    checked(
      locator.test(approval.approvalId) &&
        approval.sourceRevision === sourceRevision &&
        approval.resourceId === assembly.resourceIds.database &&
        approval.expiresAt > time &&
        approval.expiresAt <= assembly.expiresAt &&
        operation.manifestHash === assembly.manifestHash,
    );
    if (approval.action === "initialize")
      checked(
        operation.state === "closed" &&
          operation.revision === assembly.initialClosedRevision,
      );
    const record = api.actionSchema.parse({
      ...approval,
      ...(approval.action === "open" && deployment.model
        ? {
            checks: [
              ...approval.checks,
              await api.productionOpenBudgetCheck(
                api.policySchema.parse(deployment.model.policy),
              ),
            ],
          }
        : {}),
      assemblyDigest,
      inputDigest: await api.releaseDigest(
        api.releaseCanonicalJson({ action: approval.action, input: operation }),
      ),
    });
    add(`admission/${record.approvalId}.json`, record);
    add(`admission-operations/${operation.operationId}.json`, record);
    admissions.push({ approval: record, input: operation });
  }
  if (deployment.bootstrap)
    checked(
      admissions.some(
        (entry) =>
          entry.approval.approvalId === deployment.bootstrap.approvalId &&
          entry.approval.action === "initialize" &&
          same(entry.input, deployment.bootstrap.input),
      ),
    );
  const open = admissions.filter((entry) => entry.approval.action === "open");
  checked(
    deployment.open
      ? open.length === 1 &&
          open[0].approval.approvalId === deployment.open.approvalId &&
          same(open[0].input, deployment.open.input) &&
          open[0].input.expectedRevision === assembly.initialClosedRevision &&
          open[0].input.revision !== assembly.initialClosedRevision
      : open.length === 0,
  );
  if (hasModel) {
    checked(input.model && input.modelEvidence);
    exact(input.modelEvidence, ["input_bound", "settlement"]);
    const modelBase = api.modelApprovalSchema
      .omit({ evidenceDigest: true, templates: true })
      .parse(input.model);
    checked(
      modelBase.approvalId === deployment.model.approvalId &&
        modelBase.sourceRevision === sourceRevision,
    );
    const facts = modelBase.evidence;
    checked(
      Date.parse(facts.checkedAt) <= time &&
        time < Date.parse(facts.expiresAt) &&
        new Set(facts.purposes).size === facts.purposes.length,
    );
    const templates = deployment.model.templates;
    checked(
      new Set(templates.map((t) => t.id)).size === 2 &&
        new Set(templates.map((t) => t.purpose)).size === 2 &&
        templates.every(
          (t) => t.text.length <= 32000 && facts.purposes.includes(t.purpose),
        ),
    );
    const policy = api.policySchema.parse(deployment.model.policy);
    const limits = Object.fromEntries(
      Object.entries(api.APPROVED_PLATFORM_AI_LIMITS).filter(
        ([key]) => key !== "timeZone",
      ),
    );
    checked(
      policy.model === "deepseek-flash" &&
        Object.entries(limits).every(([key, value]) => policy[key] === value) &&
        Date.parse(policy.expiresAt) > time,
    );
    checked(
      policy.perCallCostMicros <= policy.maxTotalCostMicros &&
        (policy.intakeIds.length || policy.resourceScopes?.length) &&
        new Set(policy.intakeIds).size === policy.intakeIds.length &&
        (!policy.resourceScopes ||
          new Set(policy.resourceScopes.map((r) => r.kind + ":" + r.id))
            .size === policy.resourceScopes.length),
    );
    const outputs = deployment.model.outputTokens ?? {
      intake: 2048,
      learning: 2048,
    };
    checked(
      Object.values(outputs).every(
        (n) => n <= facts.maxOutputTokens && n <= policy.maxOutputTokens,
      ),
    );
    const record = api.modelApprovalSchema.parse({
      ...modelBase,
      evidenceDigest: await api.requestHash(facts),
      templates: await Promise.all(
        templates.map(async ({ id, purpose, text }) => ({
          id,
          purpose,
          sha256: await api.bytesHash(new TextEncoder().encode(text)),
        })),
      ),
    });
    for (const [kind, expected] of [
      ["input_bound", facts.bound.evidenceSha256],
      ["settlement", facts.settlement.evidenceSha256],
    ]) {
      const payload = input.modelEvidence[kind];
      checked(
        payload &&
          typeof payload === "object" &&
          !Array.isArray(payload) &&
          Object.keys(payload).length > 0,
      );
      checked(
        (await api.releaseDigest(api.releaseCanonicalJson(payload))) ===
          expected,
      );
      add(`evidence/${kind}/${expected}.json`, {
        binding: {
          approvalId: record.approvalId,
          sourceRevision,
          evidenceDigest: record.evidenceDigest,
        },
        evidence: payload,
      });
    }
    add(`model/${record.approvalId}.json`, record);
  } else checked(!input.model && !input.modelEvidence);
  if (input.migration) {
    const m = input.migration,
      epoch = m.closedEpoch;
    checked(
      m.schemaVersion === "unnc-reviewed-migrations-v1" &&
        typeof m.approvalId === "string" &&
        locator.test(m.approvalId ?? "") &&
        (!deployment.migrationApprovalId ||
          deployment.migrationApprovalId === m.approvalId) &&
        m.sourceRevision === sourceRevision &&
        m.resourceId === assembly.resourceIds.database &&
        m.assemblyApprovalId === assembly.approvalId &&
        m.baselineMigration === "0005" &&
        sha.test(m.initialSchemaHash ?? "") &&
        Array.isArray(m.initialCatalog) &&
        migrationSchemaHash(m.initialCatalog) === m.initialSchemaHash &&
        Number.isSafeInteger(m.expiresAt) &&
        m.expiresAt > time &&
        m.expiresAt <= assembly.expiresAt,
    );
    checked(
      same(
        m.migrations,
        reviewedMigrationSteps().map(({ id, sha256 }) => ({ id, sha256 })),
      ) &&
        epoch?.state === "closed" &&
        epoch.resourceId === m.resourceId &&
        epoch.revision === assembly.initialClosedRevision &&
        epoch.manifestHash === assembly.manifestHash &&
        epoch.deploymentRevision === assembly.deploymentRevision,
    );
    checked(
      m.firstInstall &&
        m.firstInstall.deploymentRevision === assembly.deploymentRevision &&
        admissions.some(
          (entry) =>
            entry.approval.approvalId === m.firstInstall.approvalId &&
            entry.approval.action === "initialize" &&
            same(entry.input, m.firstInstall.input),
        ),
    );
    await assertMigratedProductionSchemaHash({
      migration: m,
      schemaHash: assembly.schemaHash,
      productionSchemaHash: api.productionSchemaHash,
    });
    add(`migration/${m.approvalId}.json`, m);
    deployment.migrationApprovalId = m.approvalId;
  } else checked(!deployment.migrationApprovalId);
  add(`deployments/${sourceRevision}.json`, deployment);
  const finished = now();
  checked(
    Number.isSafeInteger(finished) &&
      finished >= time &&
      finished < assembly.expiresAt &&
      admissions.every((entry) => finished < entry.approval.expiresAt) &&
      (!input.migration || finished < input.migration.expiresAt) &&
      (!hasModel ||
        (finished < Date.parse(input.model.evidence.expiresAt) &&
          finished < Date.parse(deployment.model.policy.expiresAt))),
  );
  const result = { sourceRevision, records };
  prepared.set(result, {
    snapshot: snapshot(result),
    now,
    startedAt: time,
    expiresAt: Math.min(
      assembly.expiresAt,
      ...admissions.map((entry) => entry.approval.expiresAt),
      ...(input.migration ? [input.migration.expiresAt] : []),
      ...(hasModel
        ? [
            Date.parse(input.model.evidence.expiresAt),
            Date.parse(deployment.model.policy.expiresAt),
          ]
        : []),
    ),
  });
  return result;
}

export async function writeProductionReviews(preparation, outputDirectory) {
  const saved = prepared.get(preparation);
  checked(
    saved &&
      saved.snapshot === snapshot(preparation) &&
      path.isAbsolute(outputDirectory),
  );
  const sourceRevision = preparation.sourceRevision;
  const records = preparation.records.map((record) => ({
    ...record,
    bytes: Buffer.from(record.bytes),
  }));
  const time = saved.now();
  checked(
    Number.isSafeInteger(time) &&
      time >= saved.startedAt &&
      time < saved.expiresAt,
  );
  const parent = await fs.realpath(path.dirname(outputDirectory));
  const target = path.join(parent, path.basename(outputDirectory));
  checked(target === path.resolve(outputDirectory));
  checked(target !== repository && !target.startsWith(repository + path.sep));
  await assertPreparationOutputParent(parent);
  await fs.mkdir(target, { mode: 0o700 });
  const stat = await fs.lstat(target);
  checked(
    stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      (stat.mode & 0o077) === 0 &&
      stat.uid === process.getuid(),
  );
  const summary = [];
  for (const record of records) {
    checked(
      /^release-reviews\/(?:deployments|assembly|admission|admission-operations|model|migration|evidence\/[a-z_]+)\/[a-z0-9_.:-]+\.json$/i.test(
        record.key,
      ) &&
        Buffer.isBuffer(record.bytes) &&
        record.size === record.bytes.length &&
        hash(record.bytes) === record.sha256,
    );
    const name = path.join(target, record.key);
    await fs.mkdir(path.dirname(name), { recursive: true, mode: 0o700 });
    await fs.writeFile(name, record.bytes, { flag: "wx", mode: 0o600 });
    summary.push({ key: record.key, size: record.size, sha256: record.sha256 });
  }
  const finished = saved.now();
  checked(
    Number.isSafeInteger(finished) &&
      finished >= time &&
      finished < saved.expiresAt,
  );
  return {
    sourceRevision,
    records: summary,
    outputDirectory: target,
    executionPerformed: false,
    userApprovalVerified: false,
    platformAuditVerified: false,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    checked(process.argv.length === 4);
    const input = JSON.parse(await fs.readFile(process.argv[2], "utf8"));
    console.log(
      JSON.stringify(
        await writeProductionReviews(
          await prepareProductionReviews(input),
          process.argv[3],
        ),
        null,
        2,
      ),
    );
  } catch {
    console.error("Production review preparation refused; no approval granted");
    process.exitCode = 1;
  }
}
