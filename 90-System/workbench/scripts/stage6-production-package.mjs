import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// Ordered review registration only: no migration runner, database port,
// resource discovery, credentials, network request or deployment command.
const app = fileURLToPath(new URL("..", import.meta.url));
const templatePath = "docs/templates/stage6-production-config.review.json";
const baselinePath = "cloud/migrations/0005-password-reset.sql";
const baselineHash =
  "843daf2edae4548b49b590249054d3e0e52e9c44b90a06ad0f6e644484fcbd24";
export const ORDERED_REVIEW_MIGRATIONS = Object.freeze(
  [
    [
      "0006",
      "0006-stage2-identity-audit.sql",
      "9f54fa30684ac85c875339d17feed579d5fa4f47c87218c71d9b2010c41e8a1e",
    ],
    [
      "0007",
      "0007-stage2-materials.sql",
      "f084c22380cc708ea61d71937c6acf114bb7d6829705e810f2353248dadefec5",
    ],
    [
      "0008",
      "0008-stage2-intake-sharing.sql",
      "a264a29cf15d22dd3c85713e627a1d8d215951a1702a3a10c3505ab4d260f58c",
    ],
    [
      "0009",
      "0009-private-learning.sql",
      "71be3a308dae3d55fa571ce62abb8153f409152ff0e4e877b69802cdd6165caf",
    ],
    [
      "0010",
      "0010-owner-material-lifecycle.sql",
      "a8d220618677069bfdf2eb780e9b0016c0d931198652fe7bc5ecb8c65cd4f6a5",
    ],
    [
      "0011",
      "0011-release-maintenance.sql",
      "5ac052c2c8b9252260a1d281e5574e5cf48c9b6d7664f1eddbfa6be45608de34",
    ],
    [
      "0012",
      "0012-ai-daily-usage.sql",
      "a1617c0ecdc66f6702bc8281163756607aba205075ad7846df17f38e5f2892dc",
    ],
  ].map(([id, relative, sha256], index) =>
    Object.freeze({
      id,
      path: "cloud/migrations/" + relative,
      sha256,
      dependsOn: index === 0 ? "0005" : String(5 + index).padStart(4, "0"),
    }),
  ),
);

export const REVIEW_INPUT_PATHS = Object.freeze([
  "scripts/stage6-production-package.mjs",
  "scripts/migrate-cloud.mjs",
  "scripts/publish-cloud.mjs",
  "cloud/worker.ts",
  "cloud/stage2-runtime.ts",
  "cloud/release/production-metadata.ts",
  "cloud/access/release-maintenance.ts",
  "lib/access/release-maintenance.ts",
  baselinePath,
  ...ORDERED_REVIEW_MIGRATIONS.map((item) => item.path),
  templatePath,
]);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const exactKeys = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join("\n") === [...keys].sort().join("\n");

function closedTemplate(bytes) {
  let value;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("Invalid closed review template");
  }
  if (
    !exactKeys(value, [
      "schemaVersion",
      "kind",
      "deploymentEnabled",
      "productionExecution",
      "admission",
      "modelDispatch",
      "resources",
      "evidence",
    ]) ||
    value.schemaVersion !== "unnc-production-config-review-v1" ||
    value.kind !== "review-template" ||
    value.deploymentEnabled !== false ||
    value.productionExecution !== false ||
    value.admission !== "closed" ||
    value.modelDispatch !== "disabled" ||
    !exactKeys(value.resources, [
      "existingD1Reference",
      "privateOriginalR2Reference",
      "privateCleanR2Reference",
      "parseQueueReference",
    ]) ||
    !exactKeys(value.evidence, [
      "productionSchemaReview",
      "nativeIdentityReview",
      "completeBackupAndIndependentRestore",
      "productionMaintenanceBootstrap",
      "queueOutboxAndRecovery",
      "resourceAndBindingActionApproval",
      "finalSourceValidation",
    ]) ||
    Object.values(value.resources).some((item) => item !== null) ||
    Object.values(value.evidence).some((item) => item !== null)
  )
    throw new Error(
      "Review template cannot grant production admission or supply resources",
    );
  return value;
}

// Pure review constructor used for fault cases. The supplied bytes cannot grant
// execution: every successful result still retains the closed boundaries.
export function reviewPackageFromBytes(sourceRevision, inputs) {
  if (!/^[a-f0-9]{40}$/.test(sourceRevision ?? ""))
    throw new Error("Exact source SHA required");
  if (
    !exactKeys(inputs, REVIEW_INPUT_PATHS) ||
    Object.values(inputs).some((value) => !Buffer.isBuffer(value))
  )
    throw new Error("Exact allowlisted review input bytes required");
  if (digest(inputs[baselinePath]) !== baselineHash)
    throw new Error("Reviewed baseline migration drift");
  const migrations = ORDERED_REVIEW_MIGRATIONS.map((item) => {
    if (digest(inputs[item.path]) !== item.sha256)
      throw new Error("Reviewed migration drift: " + item.id);
    return {
      ...item,
      registration: "reviewed-ledger",
      registeredWithProductionMigrator: true,
      executable: false,
    };
  });
  const configuration = closedTemplate(inputs[templatePath]);
  return {
    schemaVersion: "unnc-stage6-production-package-v1",
    sourceRevision,
    sourceFilesVerified: false,
    mode: "offline-review",
    releaseReady: false,
    productionExecution: false,
    deploymentEnabled: false,
    liveModelDispatch: false,
    admission: "closed",
    productionObserved: false,
    metadataInspectorConnected: false,
    executableByCurrentMigrator: false,
    baseline: {
      id: "0005",
      path: baselinePath,
      sha256: baselineHash,
      productionAppliedVerified: false,
    },
    migrations,
    configuration,
    inputDigests: REVIEW_INPUT_PATHS.map((path) => ({
      path,
      sha256: digest(inputs[path]),
    })),
    orderedReviewSteps: [
      "Verify exact production DB and reviewed metadata schema/identity evidence through the separate projection inspector",
      "Review production write fence and closed bootstrap before registering or applying any proposal",
      "Capture complete protected backup and independently restore it while the production write fence remains closed",
      "Approve exact resource bindings, owner enrollment and migration actions against this source and SQL hashes",
      "Register and validate the six proposals in order against verified 0005; each interruption leaves admission closed",
      "Wire actual runtime, private storage, durable queue outbox/recovery and maintenance before final fixed-source validation",
      "Review final deployment and rollback evidence before opening admission; model dispatch remains independently disabled",
    ],
    blockers: [
      "Production schema and exact native identities have not been observed or approved by this package",
      "No production maintenance bootstrap/write fence or full backup/independent restore is installed by this package",
      "Formal 0006–0011 registration requires independently reviewed DB/root/fence ports before the migration ledger can execute",
      "Actual production runtime, private R2 and durable parse queue/outbox recovery are not assembled by this template",
      "Resource/configuration, enrollment and SQL execution require their specific action approvals",
      "Final assembled-source CI/browser and production rollback evidence are outstanding",
      "Live model dispatch additionally requires full-request cost proof, CNY settlement, shared pool and per-request permits",
    ],
  };
}

export function stage6ProductionPackage(sourceRevision) {
  if (!/^[a-f0-9]{40}$/.test(sourceRevision ?? ""))
    throw new Error("Exact source SHA required");
  let objectType;
  try {
    objectType = execFileSync("git", ["cat-file", "-t", sourceRevision], {
      cwd: app,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    throw new Error("Exact reviewed commit object is unavailable");
  }
  if (objectType !== "commit")
    throw new Error("Source SHA must identify a commit object");
  const inputs = Object.fromEntries(
    REVIEW_INPUT_PATHS.map((relative) => {
      const current = fs.readFileSync(
        new URL("../" + relative, import.meta.url),
      );
      let fixed;
      try {
        fixed = execFileSync(
          "git",
          ["show", sourceRevision + ":90-System/workbench/" + relative],
          { cwd: app, stdio: ["ignore", "pipe", "ignore"] },
        );
      } catch {
        throw new Error("Review source is unavailable for an allowlisted file");
      }
      if (!current.equals(fixed))
        throw new Error("Review source does not match the exact requested SHA");
      return [relative, current];
    }),
  );
  return stage6VerifiedReview(sourceRevision, inputs);
}

function stage6VerifiedReview(sourceRevision, inputs) {
  return {
    ...reviewPackageFromBytes(sourceRevision, inputs),
    sourceFilesVerified: true,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    if (process.argv.length !== 4 || process.argv[2] !== "--source")
      throw new Error(
        "Usage: node scripts/stage6-production-package.mjs --source <exact SHA>",
      );
    process.stdout.write(
      JSON.stringify(stage6ProductionPackage(process.argv[3]), null, 2) + "\n",
    );
    process.exitCode = 75;
  } catch (error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 2;
  }
}

// Separate successor registration: never reinterpret a v1 approval with 0013.
export const PERSONAL_REVIEW_MIGRATION = Object.freeze({
  id: "0013",
  path: "cloud/migrations/0013-personal-materials.sql",
  sha256: "7e75a1d5f537162ea3b59883b54f06979e4597025cfdb72f44b708937f0b18bb",
  dependsOn: "0012",
  kind: "personal-materials-rebuild-v1",
  runner: "scripts/personal-migration-ledger.mjs",
});
export const PERSONAL_REVIEW_INPUT_PATHS = Object.freeze([
  ...new Set([
    ...REVIEW_INPUT_PATHS,
    PERSONAL_REVIEW_MIGRATION.path,
    "scripts/personal-migration-ledger.mjs",
    "scripts/personal-release-provider.mjs",
    "scripts/personal-release-orchestration.mjs",
    "scripts/personal-release-publication.mjs",
    "scripts/personal-release-targets.mjs",
    "scripts/personal-release-preflight.mjs",
    "scripts/personal-release-runtime.mjs",
    "scripts/personal-release-workflow.mjs",
    "scripts/release-1-1.mjs",
    "cloud/production-backup-guard.ts",
    "cloud/production-legacy-assets-providers.ts",
    "cloud/production-aggregate-providers.ts",
    "lib/release/personal-migration-contract.mjs",
    "cloud/access/release-maintenance.ts",
    "scripts/personal-materials-transform.mjs",
    "scripts/personal-schema-profiles.json",
    "scripts/production-migration-ledger.mjs",
    "scripts/reviewed-migration-execution.mjs",
    "cloud/release/personal-release-verification.ts",
    "cloud/production-backup-projection.ts",
    "cloud/production-backup-aggregate.ts",
    "cloud/production-backup-adapters.ts",
    "cloud/production-authority.ts",
    "tests/personal-release-migrations.mjs",
    "tests/fixtures/personal-release.mjs",
    "tests/personal-json-transport.mjs",
    "tests/personal-release-entry.mjs",
    "tests/personal-workflow-wiring.mjs",
    "tests/personal-capability-boundary.mjs",
    "tests/minimal-aggregate-native-providers.mjs",
    "tests/minimal-personal-release.mjs",
    "tests/fixtures/minimal-personal-release.mjs",
    "tests/stage9-production-backup-projection.mjs",
    "tests/stage6-production-metadata.mjs",
  ]),
]);
