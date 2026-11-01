import { test } from "node:test";
import assert from "node:assert/strict";
import { emailVerificationSchemaPlan } from "../scripts/email-verification-schema-plan.mjs";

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
