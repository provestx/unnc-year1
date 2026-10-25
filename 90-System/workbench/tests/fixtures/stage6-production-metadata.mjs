// Only fixed repository DDL and explicitly synthetic rows in disposable local D1.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Miniflare, NoOpLog } from "miniflare";
import { stage2SchemaPlan } from "../../scripts/stage2-schema-plan.mjs";
import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";
import { reviewedMigrationJournalDefinitions } from "../../scripts/production-migration-ledger.mjs";
import {
  personalSchemaProfiles,
  reviewedPersonalTransform,
} from "../../scripts/personal-materials-transform.mjs";
export const FORMER = "11111111-1111-4111-8111-111111111111";
export const DESTINY = "22222222-2222-4222-8222-222222222222";
export const OTHER = "33333333-3333-4333-8333-333333333333";
export const SOURCE = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: path.resolve(import.meta.dirname, "../.."),
  encoding: "utf8",
}).trim();
export const PRIVATE = "SYNTHETIC_PRIVATE_SENTINEL_MUST_NOT_BE_READ";
export async function productionMetadataFixture(
  t,
  api,
  { prepared = false, profile } = {},
) {
  // An explicit profile uses the pinned, offline repository contract. Keep the
  // original legacy/prepared (through 0011) fixture defaults for existing tests.
  const fixedProfile =
    profile === undefined
      ? null
      : personalSchemaProfiles().metadata.find(
          (item) => item.profileId === profile,
        );
  if (profile !== undefined && (!fixedProfile || prepared))
    throw Error("Unknown or conflicting synthetic metadata profile");
  const phase = fixedProfile?.phase ?? (prepared ? "prepared" : "legacy");
  const hasProposals = phase !== "legacy";
  const mf = new Miniflare({
    modules: true,
    script:
      "export default {fetch(){return new Response('synthetic metadata')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: crypto.randomUUID() },
    d1Persist: false,
    outboundService: () => {
      throw Error("External calls forbidden");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const app = path.resolve(import.meta.dirname, "../..");
  const sources = [
    "schema.sql",
    "migrations/0002-isolated-account-preview.sql",
    "migrations/0003-owner-task-content.sql",
    "migrations/0004-student-email.sql",
    "migrations/0005-password-reset.sql",
  ].map((name) => fs.readFileSync(path.join(app, "cloud", name), "utf8"));
  const statements = sources.flatMap((sql) =>
    sql
      .replace(/--[^\n]*/g, "")
      .split(";")
      .map((query) => query.trim())
      .filter(Boolean),
  );
  if (hasProposals) {
    statements.push(
      ...stage2SchemaPlan().flatMap((step) =>
        step.sql
          .replace(/--[^\n]*/g, "")
          .split(";")
          .map((query) => query.trim())
          .filter(Boolean),
      ),
    );
    for (const name of [
      "0009-private-learning.sql",
      "0010-owner-material-lifecycle.sql",
      "0011-release-maintenance.sql",
    ])
      statements.push(...stage3SchemaPlan(name).statements);
  }
  if (phase === "daily" || phase === "personal")
    statements.push(...stage3SchemaPlan("0012-ai-daily-usage.sql").statements);
  if (phase === "personal")
    statements.push(...reviewedPersonalTransform().statements);
  if (fixedProfile?.journal)
    statements.push(
      ...reviewedMigrationJournalDefinitions().map((item) => item.sql),
    );
  await db.batch(statements.map((sql) => db.prepare(sql)));
  await db.batch([
    db
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,'ProVest',?,'user',1)",
      )
      .bind(FORMER, PRIVATE),
    db
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,'DestinyRR',?,'user',1)",
      )
      .bind(DESTINY, PRIVATE),
    db
      .prepare("INSERT INTO workbench_snapshot VALUES('personal',?)")
      .bind(PRIVATE),
    db
      .prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)")
      .bind(FORMER, JSON.stringify({ private: PRIVATE })),
    db
      .prepare(
        "INSERT INTO user_files VALUES(?,'synthetic-private',?,'text/plain')",
      )
      .bind(FORMER, PRIVATE),
    db
      .prepare("INSERT INTO auth_sessions VALUES(?,?,'user',1,1,9999999999999)")
      .bind("a".repeat(64), FORMER),
  ]);
  if (hasProposals)
    await db
      .prepare(
        "INSERT INTO platform_owner VALUES(1,?,'synthetic-reviewed-owner')",
      )
      .bind(FORMER)
      .run();
  const trace = [];
  const hooks = { beforeRead: null, transform: null };
  const readonlyDb = {
    prepare(sql) {
      if (!api.productionMetadataSqlWhitelist().includes(sql))
        throw Error("non-whitelist SQL attempted");
      let args = [];
      const statement = {
        bind(...values) {
          args = values;
          return statement;
        },
        async all() {
          trace.push({ sql, args: [...args] });
          if (hooks.beforeRead) await hooks.beforeRead(sql, args);
          const result = await db
            .prepare(sql)
            .bind(...args)
            .all();
          return hooks.transform ? hooks.transform(sql, result) : result;
        },
      };
      return statement;
    },
  };
  const binding = {
    sourceRevision: SOURCE,
    resourceRef: "synthetic:local-d1:metadata",
  };
  const port = api.createProductionMetadataReadPort(readonlyDb, binding);
  const schema = await api.readProductionSchemaMetadata(port);
  if (
    fixedProfile &&
    (schema.catalogHash !== fixedProfile.catalogHash ||
      schema.structureHash !== fixedProfile.structureHash ||
      schema.phase !== fixedProfile.phase ||
      api.productionMetadataCanonicalJson(schema.tables) !==
        api.productionMetadataCanonicalJson(fixedProfile.tables))
  )
    throw Error("Fixed repository metadata profile does not match local D1");
  // This fixture approves only its fixed repository DDL in an isolated DB;
  // production observations must never self-register a schema profile.
  const expected = {
    ...binding,
    identityEvidenceRef: "synthetic:manual-stable-id-review",
    expectedNativeIds: { formerProvestId: FORMER, destinyId: DESTINY },
    schemaRegistry: fixedProfile
      ? [fixedProfile]
      : [
          {
            profileId: prepared ? "synthetic-prepared" : "synthetic-legacy",
            phase: schema.phase,
            catalogHash: schema.catalogHash,
            structureHash: schema.structureHash,
            tables: schema.tables,
          },
        ],
  };
  trace.length = 0;
  const applicationDigest = async () => {
    const snapshots = await db.batch(
      schema.tables.map((name) => db.prepare(`SELECT * FROM "${name}"`)),
    );
    return api.productionMetadataHash(
      schema.tables.map((name, index) => ({
        name,
        rows: snapshots[index].results
          .map((row) => api.productionMetadataCanonicalJson(row))
          .sort(),
      })),
    );
  };
  return {
    db,
    port,
    binding,
    expected,
    schema,
    fixedProfile,
    trace,
    hooks,
    applicationDigest,
  };
}
