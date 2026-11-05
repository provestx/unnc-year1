import test from "node:test";
import assert from "node:assert/strict";
import { accountId } from "../scripts/release-backup.mjs";
import { verifyLargeApplicationNamesAvailable } from "../scripts/large-container-inventory.mjs";
import { verifyLargeRegistryImages } from "../scripts/verify-large-registry-images.mjs";
const images = Object.fromEntries(
  ["pdf", "office", "image"].map((kind) => [
    kind,
    `registry.cloudflare.com/${accountId}/unnc-${kind}@sha256:${"a".repeat(64)}`,
  ]),
);
test("official migration verifies each remote digest and rejects mismatches", async () => {
  let calls = 0;
  const run = async (_cmd, args) => {
    calls++;
    return {
      stdout: JSON.stringify({ Descriptor: { digest: args[3].split("@")[1] } }),
    };
  };
  assert.equal(await verifyLargeRegistryImages(images, { run }), true);
  assert.equal(calls, 3);
  await assert.rejects(
    verifyLargeRegistryImages(images, {
      run: async () => ({
        stdout: JSON.stringify({
          Descriptor: { digest: "sha256:" + "b".repeat(64) },
        }),
      }),
    }),
  );
});
test("container names require complete, unoccupied paginated provider inventory", async () => {
  let calls = 0;
  const request = async () =>
    Response.json({
      success: true,
      result: [],
      result_info: { next_page_token: ++calls === 1 ? "next" : "" },
    });
  assert.equal(
    await verifyLargeApplicationNamesAvailable({ token: "synthetic", request }),
    true,
  );
  assert.equal(calls, 2);
  await assert.rejects(
    verifyLargeApplicationNamesAvailable({
      token: "synthetic",
      request: async () =>
        Response.json({
          success: true,
          result: [{ name: "unnc-study-large-pdf" }],
          result_info: {},
        }),
    }),
  );
  await assert.rejects(
    verifyLargeApplicationNamesAvailable({
      token: "synthetic",
      request: async () => Response.json({ success: true, result: [] }),
    }),
  );
});
