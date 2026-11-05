import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { verifyLegacyUploadContract } from "../scripts/verify-legacy-upload-contract.mjs";
const oldSha = "ec11424af44cd02cdb99e3dfb4fefccb82c4ab2f";
test("recovery pins the prior version-upload implementation and matching image inputs", () => {
  const current = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  assert.equal(verifyLegacyUploadContract(oldSha, current), true);
  assert.throws(() => verifyLegacyUploadContract("f".repeat(40), current));
  const run = (command, args, options) =>
    args[0] === "show"
      ? Buffer.from("tampered")
      : execFileSync(command, args, options);
  assert.throws(() => verifyLegacyUploadContract(oldSha, current, { run }));
});
