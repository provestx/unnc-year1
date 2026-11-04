import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import proxy from "../cloud/large-health-local-proxy.mjs";
import { largeHealthProbeConfig } from "../scripts/large-health-probe-config.mjs";
import {
  createLoopbackHealthProbe,
  verifyPrivateContainerReadiness,
} from "../scripts/large-container-application-candidate.mjs";
import { runLargePrivateHealth } from "../scripts/run-large-private-health.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-private-health-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  entryPoints: [path.join(app, "cloud/large-private-health.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: path.join(temp, "health.mjs"),
});
const { probeLargePrivateHealth } = await import(
  pathToFileURL(path.join(temp, "health.mjs"))
);
test("private health invokes exactly the existing named parser namespace", async () => {
  for (const [kind, binding, name] of [
    ["pdf", "LARGE_PDF_CONTAINER", "large-pdf-parser-v1"],
    ["office", "LARGE_OFFICE_CONTAINER", "large-office-parser-v1"],
    ["image", "LARGE_IMAGE_CONTAINER", "large-image-parser-v1"],
  ]) {
    const calls = [];
    const env = {
      [binding]: {
        idFromName(value) {
          calls.push(value);
          return "id";
        },
        get(id) {
          assert.equal(id, "id");
          return {
            fetch: async (request) => {
              assert.equal(request.method, "GET");
              assert.equal(new URL(request.url).pathname, "/ready");
              return new Response("ready");
            },
          };
        },
      },
    };
    const response = await probeLargePrivateHealth(
      new Request(`https://private.invalid/ready/${kind}`),
      env,
    );
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "ready");
    assert.deepEqual(calls, [name]);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
});
test("private health refuses public-style unsupported requests and non-closed switches", async () => {
  let invoked = false;
  const env = {
    LARGE_PDF_CONTAINER: {
      idFromName() {
        invoked = true;
        return "id";
      },
      get() {
        throw Error("not expected");
      },
    },
  };
  assert.equal(
    (
      await probeLargePrivateHealth(
        new Request("https://private.invalid/ready/pdf", { method: "POST" }),
        env,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await probeLargePrivateHealth(
        new Request("https://private.invalid/ready/pdf?x=1"),
        env,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await probeLargePrivateHealth(
        new Request("https://private.invalid/ready/pdf"),
        { ...env, LARGE_UPLOADS_ENABLED: "true" },
      )
    ).status,
    503,
  );
  assert.equal(
    (
      await probeLargePrivateHealth(
        new Request("https://private.invalid/ready/pdf"),
        { ...env, LARGE_UPLOADS_ENABLED: "unexpected" },
      )
    ).status,
    503,
  );
  assert.equal(
    (
      await probeLargePrivateHealth(
        new Request("https://private.invalid/ready/office"),
        env,
      )
    ).status,
    503,
  );
  assert.equal(invoked, false);
});
test("loopback transport forwards only fixed paths to the named private service", async () => {
  const config = largeHealthProbeConfig();
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.services, [
    {
      binding: "LARGE_HEALTH",
      service: "unncstudy-workbench",
      entrypoint: "LargeParserHealth",
      remote: true,
    },
  ]);
  const env = {
    LARGE_HEALTH: {
      fetch: async (request) => {
        assert.match(
          new URL(request.url).pathname,
          /^\/ready\/(pdf|office|image)$/,
        );
        return new Response("ready");
      },
    },
  };
  const probe = createLoopbackHealthProbe({
    port: 1234,
    request: async (url, init) => {
      assert.equal(new URL(url).hostname, "127.0.0.1");
      assert.equal(init.redirect, "error");
      return proxy.fetch(new Request(url, init), env);
    },
  });
  assert.equal(
    (await verifyPrivateContainerReadiness({ probe }))
      .allPrivateContainersReady,
    true,
  );
  assert.equal(
    (await proxy.fetch(new Request("http://127.0.0.1:1234/other"), env)).status,
    404,
  );
  assert.throws(() => createLoopbackHealthProbe({ port: 0 }));
});
test("the loopback runner closes its proxy on success and failure", async () => {
  let stops = 0;
  const start = async () => ({
    port: 1234,
    stop: async () => {
      stops++;
    },
  });
  const request = async () => new Response("ready");
  assert.equal(
    (await runLargePrivateHealth({ start, request })).allPrivateContainersReady,
    true,
  );
  await assert.rejects(
    runLargePrivateHealth({
      start,
      request: async () => new Response("unavailable", { status: 503 }),
    }),
  );
  assert.equal(stops, 2);
});
