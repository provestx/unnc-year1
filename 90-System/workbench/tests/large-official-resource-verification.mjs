import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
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

test("fresh runner uses a short-lived pull-only token in memory and verifies exactly three remote digests", async () => {
  const {
    issueTemporaryRegistryRead,
    verifyLargeRegistryImagesWithTemporaryRead,
  } = await import("../scripts/verify-large-registry-images.mjs");
  let commands = 0,
    heads = 0,
    configPath;
  const runWrangler = async (args) => {
    commands++;
    assert.deepEqual(args.slice(0, 8), [
      "containers",
      "registries",
      "credentials",
      "registry.cloudflare.com",
      "--pull",
      "--expiration-minutes",
      "5",
      "--json",
    ]);
    assert.equal(args[8], "--config");
    assert.ok(args[9].endsWith("wrangler.json"));
    configPath = args[9];
    assert.equal(fs.existsSync(configPath), true);
    return {
      stdout: JSON.stringify({
        account_id: accountId,
        registry_host: "registry.cloudflare.com",
        username: "synthetic",
        password: "synthetic-secret",
      }),
    };
  };
  const issue = () => issueTemporaryRegistryRead({ runWrangler });
  const request = async (url, options) => {
    heads++;
    assert.equal(options.method, "HEAD");
    assert.equal(options.redirect, "error");
    assert.ok(options.headers.Authorization.startsWith("Basic "));
    return new Response(null, {
      status: 200,
      headers: { "docker-content-digest": url.slice(url.lastIndexOf("/") + 1) },
    });
  };
  assert.equal(
    await verifyLargeRegistryImagesWithTemporaryRead(images, {
      issue,
      request,
    }),
    true,
  );
  assert.equal(commands, 1);
  assert.equal(heads, 3);
  assert.equal(fs.existsSync(configPath), false);
  await assert.rejects(
    verifyLargeRegistryImagesWithTemporaryRead(images, {
      issue: () =>
        issueTemporaryRegistryRead({
          runWrangler: async () => {
            throw Error("sensitive server response");
          },
        }),
      request,
    }),
    /authentication unavailable/,
  );
  assert.equal(heads, 3);
  await assert.rejects(
    issueTemporaryRegistryRead({
      runWrangler: async () => {
        throw Object.assign(new Error("synthetic-secret"), { httpStatus: 403 });
      },
    }),
    (error) =>
      error.message === "Temporary registry authentication rejected" &&
      !String(error).includes("synthetic-secret"),
  );
  await assert.rejects(
    verifyLargeRegistryImagesWithTemporaryRead(images, {
      issue,
      request: async () =>
        new Response(null, {
          status: 200,
          headers: { "docker-content-digest": "sha256:" + "b".repeat(64) },
        }),
    }),
    /digest mismatch/,
  );
});
