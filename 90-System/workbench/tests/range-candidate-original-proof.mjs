import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { stage2Api } from "./fixtures/stage2-api.mjs";

test("candidate original proof requires the complete exact byte stream", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {candidateOriginalProof} from "./cloud/access/candidate-original-proof.ts";',
  });
  const bytes = Uint8Array.from([1, 2, 3, 4]),
    digest = createHash("sha256").update(bytes).digest("hex");
  let stored = 0;
  const run = (data, sha = digest) =>
    api.candidateOriginalProof(
      new Response(data, { headers: { "Content-Length": "4" } }),
      { byteLength: 4, sha256: sha },
      async () => {
        stored++;
      },
    );
  await assert.rejects(run(bytes, "a".repeat(64)).arrayBuffer());
  await assert.rejects(run(bytes.subarray(0, 3)).arrayBuffer());
  assert.equal(stored, 0);
  assert.deepEqual(new Uint8Array(await run(bytes).arrayBuffer()), bytes);
  assert.equal(stored, 1);
});
