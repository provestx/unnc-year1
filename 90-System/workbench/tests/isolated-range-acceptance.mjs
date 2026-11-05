import test from "node:test";
import assert from "node:assert/strict";
import { runIsolatedRangeAcceptance } from "../scripts/run-isolated-range-acceptance.mjs";
const sha = "a".repeat(40),
  id = "11111111-1111-4111-8111-111111111111";
function fixture() {
  const env = { EXPECTED_RELEASE_SHA: sha, RANGE_EXPECTED_CLOSED_VERSION: id };
  const git = (_command, args) => (args[0] === "rev-parse" ? `${sha}\n` : "");
  const probe = async () => ({
    sourceSha: sha,
    activeVersionId: id,
    bundleSha256: "b".repeat(64),
    pdf: true,
    office: true,
    image: true,
    remote: true,
  });
  return { env, git, probe };
}
test("isolated receipt binds clean source but labels Worker identity as unverified", async () => {
  const result = await runIsolatedRangeAcceptance(fixture());
  assert.equal(result.sourceSha, sha);
  assert.equal(result.activeVersionIdVerified, false);
  assert.equal(result.fullUploadVerified, false);
});
test("dirty or changing checkout and false browser results fail closed", async () => {
  const dirty = fixture();
  dirty.git = () => "changed";
  await assert.rejects(runIsolatedRangeAcceptance(dirty));
  const bad = fixture();
  bad.probe = async () => ({
    sourceSha: sha,
    activeVersionId: id,
    bundleSha256: "b".repeat(64),
    pdf: true,
    office: true,
    image: true,
    remote: false,
  });
  await assert.rejects(runIsolatedRangeAcceptance(bad), /result unconfirmed/);
  const changed = fixture();
  let count = 0;
  changed.git = (_c, args) =>
    args[0] === "rev-parse" ? `${++count === 1 ? sha : "c".repeat(40)}\n` : "";
  await assert.rejects(runIsolatedRangeAcceptance(changed), /Checkout changed/);
});
