import test from "node:test";
import assert from "node:assert/strict";
import { connectOwnerBrowserPage } from "../scripts/range-owner-browser-connect.mjs";
import { productionOrigin } from "../scripts/release-backup.mjs";
test("connects only one existing workbench page through a local debugging endpoint", async () => {
  const page = { url: () => productionOrigin + "/" };
  let target;
  const found = await connectOwnerBrowserPage({
    endpoint: "http://127.0.0.1:9222",
    connect: async (value) => {
      target = value;
      return {
        contexts: () => [
          { pages: () => [page, { url: () => "https://example.invalid/" }] },
        ],
      };
    },
  });
  assert.equal(found, page);
  assert.equal(target, "http://127.0.0.1:9222");
});
test("rejects remote endpoints, credentials in URLs and ambiguous pages", async () => {
  for (const endpoint of [
    "https://example.invalid:9222",
    "http://example.invalid:9222",
    "http://user:pass@localhost:9222",
    "http://localhost:9222/path",
    "http://localhost",
  ]) {
    await assert.rejects(
      connectOwnerBrowserPage({
        endpoint,
        connect: async () => {
          throw Error("must not connect");
        },
      }),
      /local browser endpoint/,
    );
  }
  await assert.rejects(
    connectOwnerBrowserPage({
      endpoint: "http://localhost:9222",
      connect: async () => ({ contexts: () => [{ pages: () => [] }] }),
    }),
    /Exactly one/,
  );
});
