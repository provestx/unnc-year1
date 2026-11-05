import test from "node:test";
import assert from "node:assert/strict";
import { verifyLocalRangeIntegration } from "../scripts/range-local-integration-evidence.mjs";
const sha = "a".repeat(40);
const output =
  "ok 1 - D1: 100 MB mixed PDF range goes from multipart upload through reviewed recognition and archive\n# tests 1\n# pass 1\n# fail 0\n# skipped 0\n";
function fixture() {
  return {
    sourceSha: sha,
    env: {
      PATH: "/bin",
      CLOUDFLARE_API_TOKEN: "SYNTHETIC",
      GRADER_API_KEY: "SYNTHETIC",
    },
    git: (_cmd, args) => (args[0] === "rev-parse" ? sha : ""),
    run: (_cmd, _args, options) => {
      assert.equal(options.env.CLOUDFLARE_API_TOKEN, undefined);
      assert.equal(options.env.GRADER_API_KEY, undefined);
      return { status: 0, stdout: output };
    },
  };
}
test("only the actual selected passing isolated test produces local evidence", async () => {
  const proof = await verifyLocalRangeIntegration(fixture());
  assert.equal(proof.sourceSha, sha);
  assert.equal(proof.syntheticModel, true);
  assert.equal(proof.localBrowser, true);
});
test("unexecuted, skipped, failed and changed-source tests cannot authorize", async () => {
  for (const body of [
    "",
    output.replace("# skipped 0", "# skipped 1"),
    output.replace("# pass 1", "# pass 0"),
  ]) {
    const x = fixture();
    x.run = () => ({ status: 0, stdout: body });
    await assert.rejects(verifyLocalRangeIntegration(x));
  }
  const dirty = fixture();
  dirty.git = () => "different";
  await assert.rejects(verifyLocalRangeIntegration(dirty), /checkout changed/);
});
