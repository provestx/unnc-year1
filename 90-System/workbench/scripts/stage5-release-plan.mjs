import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stage3SchemaPlan } from "./stage3-schema-plan.mjs";

// Review metadata only. No database handle, credential discovery, migration
// registration, remote access or execution path is available from this module.
export function stage5ReleasePlan(sourceRevision) {
  if (!/^[a-f0-9]{40}$/.test(sourceRevision ?? ""))
    throw new Error("An exact reviewed source SHA is required");
  const app = fileURLToPath(new URL("..", import.meta.url));
  const assertSource = (relative) => {
    const bytes = fs.readFileSync(new URL("../" + relative, import.meta.url));
    const fixed = execFileSync(
      "git",
      ["show", sourceRevision + ":90-System/workbench/" + relative],
      { cwd: app, stdio: ["ignore", "pipe", "ignore"] },
    );
    if (!bytes.equals(fixed))
      throw new Error("Review source does not match the requested SHA");
    return bytes;
  };
  assertSource("scripts/stage5-release-plan.mjs");
  assertSource("scripts/stage3-schema-plan.mjs");
  const names = [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
  ];
  const proposals = names.map((name) => {
    assertSource("cloud/migrations/stage3-drafts/" + name);
    const plan = stage3SchemaPlan(name);
    return {
      name,
      sha256: plan.sha256,
      statements: plan.statements.length,
      registered: false,
    };
  });
  const identitySql = assertSource(
    "cloud/migrations/stage2-drafts/0006-stage2-identity-audit.sql",
  );
  return {
    version: "unnc-release-review-v1",
    sourceRevision,
    mode: "dry_run_metadata",
    productionExecution: false,
    requiredIdentityProposal: {
      name: "0006-stage2-identity-audit.sql",
      sha256: createHash("sha256").update(identitySql).digest("hex"),
      registered: false,
    },
    proposals,
    prerequisites: [
      "Exact isolated synthetic database and independently bound offline authority",
      "Existing account/material/intake schemas verified before the ordered proposals",
      "Unique owner and exact stable-ID/name/alias invariants",
      "Actual backup byte digest, complete schema/row coverage and independent restore rehearsal",
      "Closed confirmed maintenance revision and matching reviewed deployment/manifest",
    ],
    execution: [
      "Dry run checks without mutation",
      "Commit exact owner enrollment revocation and verify authority loss",
      "Use separate offline authority to CAS names/profiles/binding restoration",
      "Keep maintenance closed on interruption, conflict or uncertain evidence",
    ],
    manualProductionSteps: [
      "Verify real stable identities and production schema without reading credentials or private body",
      "Review existing-resource backup provider, maintenance admission and deployment/configuration changes",
      "Approve production execution and controlled operational probes separately",
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.stdout.write(
    JSON.stringify(stage5ReleasePlan(process.argv[2]), null, 2) + "\n",
  );
