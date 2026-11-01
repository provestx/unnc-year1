import { test } from "node:test";
import assert from "node:assert/strict";
import { emailVerificationSchemaPlan } from "../scripts/email-verification-schema-plan.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

test("0016 remains an offline, hash-pinned proposal with backup admission closed", () => {
  const plan = emailVerificationSchemaPlan();
  assert.equal(plan.dependsOn, "0015");
  assert.equal(plan.productionRegistered, false);
  assert.equal(plan.localBackupProfile, "email-0016-v1");
  assert.equal(plan.backupProfileReady, false);
  assert.throws(
    () => emailVerificationSchemaPlan(() => plan.sql + " -- drift"),
    /hash drift/,
  );
});

test("0016 fixed forward statements are parsed without registering an executor", () => {
  const plan = emailVerificationSchemaPlan();
  const parsed = stage3SchemaPlan("0016-email-verification.sql", plan.sql);
  assert.equal(parsed.sha256, plan.sha256);
  assert.equal(
    parsed.statements.filter((s) => /^CREATE TABLE/.test(s)).length,
    4,
  );
  assert.ok(parsed.statements.every((s) => /^CREATE (TABLE|TRIGGER)/.test(s)));
});
