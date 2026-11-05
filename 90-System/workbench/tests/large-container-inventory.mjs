import test from "node:test";
import assert from "node:assert/strict";
import {
  assertLargeContainerInventoryAvailable,
  verifyEmptyLargeApplicationInventory,
} from "../scripts/large-container-inventory.mjs";
const specs = ["pdf", "office", "image"].map((kind, i) => ({
  request: {
    name: `unnc-${kind}`,
    durable_objects: { namespace_id: String(i + 1).repeat(32) },
  },
}));
test("inventory examines every page and rejects a later namespace collision", async () => {
  const calls = [];
  const request = async (url) => {
    calls.push(url);
    return Response.json({
      success: true,
      result:
        calls.length === 1
          ? [{ name: "unrelated" }]
          : [
              {
                name: "other",
                durable_objects: { namespace_id: "2".repeat(32) },
              },
            ],
      result_info: calls.length === 1 ? { next_page_token: "next" } : {},
    });
  };
  await assert.rejects(
    assertLargeContainerInventoryAvailable(specs, {
      request,
      token: "fixture",
    }),
    /already exists/,
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[1].searchParams.get("page_token"), "next");
});
test("recovery requires every inventory page to be empty", async () => {
  let calls = 0;
  const request = async () =>
    Response.json({
      success: true,
      result: ++calls === 1 ? [] : [{ name: "unrelated" }],
      result_info: calls === 1 ? { next_page_token: "next" } : {},
    });
  await assert.rejects(
    verifyEmptyLargeApplicationInventory({ token: "fixture", request }),
  );
  assert.equal(calls, 2);
  assert.equal(
    await verifyEmptyLargeApplicationInventory({
      token: "fixture",
      request: async () =>
        Response.json({ success: true, result: [], result_info: {} }),
    }),
    true,
  );
});
test("inventory accepts complete absence and rejects missing pagination evidence or token cycles", async () => {
  await assertLargeContainerInventoryAvailable(specs, {
    token: "fixture",
    request: async () =>
      Response.json({ success: true, result: [], result_info: {} }),
  });
  await assert.rejects(
    assertLargeContainerInventoryAvailable(specs, {
      token: "fixture",
      request: async () => Response.json({ success: true, result: [] }),
    }),
  );
  await assert.rejects(
    assertLargeContainerInventoryAvailable(specs, {
      token: "fixture",
      request: async () =>
        Response.json({
          success: true,
          result: [],
          result_info: { next_page_token: "same" },
        }),
    }),
    /pagination/,
  );
});
