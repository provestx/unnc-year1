import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  serializeRetainedLargeWorker,
  serializeLargeWorkerCandidate,
} from "../scripts/serialize-large-worker-candidate.mjs";

const id = "11111111-1111-4111-8111-111111111111",
  sha = "a".repeat(40);
const active = () => ({
  id,
  version: {
    resources: {
      bindings: [
        { name: "ASSETS", type: "assets" },
        { name: "DB", type: "d1" },
        { name: "MATERIAL_ORIGINALS", type: "r2_bucket" },
        { name: "MATERIAL_CLEAN", type: "r2_bucket" },
        {
          name: "PRIVATE_SECRET",
          type: "secret_text",
          text: "SYNTHETIC_SECRET_DO_NOT_COPY",
        },
        {
          name: "STAGE2_MAINTENANCE_ENABLED",
          type: "plain_text",
          text: "true",
        },
      ],
    },
  },
});

test("existing retained serializer creates an offline candidate with all bindings and additive DO migrations", async (t) => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "large-worker-multipart-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "server"));
  fs.mkdirSync(path.join(root, "client/_next/static"), { recursive: true });
  fs.writeFileSync(path.join(root, "server/index.js"), "export default {};");
  for (const [name, value] of Object.entries({
    "_next/static/app.js": "export default 1",
    "favicon.svg": "<svg/>",
    "pdf.worker.min.mjs": "export default 1",
    "pdfjs-LICENSE.txt": "license",
  }))
    fs.writeFileSync(path.join(root, "client", name), value);
  const configPath = path.join(root, "server/wrangler.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      main: "index.js",
      compatibility_date: "2026-05-15",
      assets: { directory: "../client" },
    }),
  );
  const originalConfig = fs.readFileSync(configPath, "utf8");
  const run = async (args) => {
    const form = new FormData();
    form.set(
      "metadata",
      JSON.stringify({
        main_module: "index.js",
        keep_assets: true,
        assets: { config: { run_worker_first: true } },
      }),
    );
    form.set(
      "index.js",
      new Blob(["export default {}"], {
        type: "application/javascript+module",
      }),
      "index.js",
    );
    const response = new Response(form),
      bytes = Buffer.from(await response.arrayBuffer());
    const boundary = response.headers
      .get("Content-Type")
      .match(/boundary=(.+)/)[1];
    // Wrangler's outfile parser expects the multipart body to start at the boundary.
    assert.ok(bytes.toString("latin1", 0, 100).startsWith(`--${boundary}\r\n`));
    fs.writeFileSync(args[args.indexOf("--outfile") + 1], bytes);
  };
  const candidate = await serializeRetainedLargeWorker({
    active: active(),
    sha,
    configPath,
    run,
    latestVersionId: id,
    observedMigrationTag: "v1",
  });
  assert.equal(
    fs.readFileSync(configPath, "utf8"),
    originalConfig,
    "serialization must not change the verified build",
  );
  assert.deepEqual(fs.readdirSync(path.join(root, "server")), [
    "index.js",
    "wrangler.json",
  ]);
  assert.equal(candidate.deployable, false);
  const form = await new Response(candidate.bytes, {
    headers: { "Content-Type": candidate.contentType },
  }).formData();
  const metadata = JSON.parse(form.get("metadata"));
  assert.deepEqual(metadata.migrations, {
    old_tag: "v1",
    new_tag: "v4-large-image",
    steps: [
      { new_sqlite_classes: ["LargePdfContainer"] },
      { new_sqlite_classes: ["LargeOfficeContainer"] },
      { new_sqlite_classes: ["LargeImageContainer"] },
    ],
  });
  for (const name of [
    "ASSETS",
    "DB",
    "MATERIAL_ORIGINALS",
    "MATERIAL_CLEAN",
    "PRIVATE_SECRET",
    "STAGE2_MAINTENANCE_ENABLED",
  ])
    assert.deepEqual(
      metadata.bindings.find((row) => row.name === name),
      { name, type: "inherit" },
    );
  assert.equal(
    metadata.bindings.filter((row) => row.type === "durable_object_namespace")
      .length,
    3,
  );
  assert.doesNotMatch(JSON.stringify(metadata), /SYNTHETIC_SECRET_DO_NOT_COPY/);
  assert.equal(await form.get("index.js").text(), "export default {}");
});

test("refuses stale versions, unknown migration state, active switches and binding collisions", async () => {
  const baseline = {
    active: active(),
    latestVersionId: id,
    observedMigrationTag: "v1",
  };
  for (const change of [
    { latestVersionId: "22222222-2222-4222-8222-222222222222" },
    { observedMigrationTag: null },
    { observedMigrationTag: "v4-large-image" },
    {
      active: {
        id,
        version: {
          resources: {
            bindings: [
              ...active().version.resources.bindings,
              {
                name: "LARGE_UPLOADS_ENABLED",
                type: "plain_text",
                text: "true",
              },
            ],
          },
        },
      },
    },
    {
      active: {
        id,
        version: {
          resources: {
            bindings: [
              ...active().version.resources.bindings,
              {
                name: "OTHER",
                type: "durable_object_namespace",
                class_name: "LargePdfContainer",
              },
            ],
          },
        },
      },
    },
  ])
    await assert.rejects(
      serializeLargeWorkerCandidate({ ...baseline, ...change }),
    );
});
